-- OperaplexCRM: check after 0009_audit.sql. Changes nothing: the test update
-- below is undone before the script ends (nothing is kept, not even its audit
-- row). Every line of the result should say "ok".

drop table if exists pg_temp.audit_check;
create temp table audit_check (item text, status text);

do $$
declare
  src text; uid bigint; n_before bigint; n_after bigint;
begin
  select count(*) into n_before from audit_log;
  begin
    update roles set description = description where id = (select min(id) from roles);
    select actor_source, actor_user_id into src, uid from audit_log order by id desc limit 1;
    raise exception 'undo the test update';
  exception when raise_exception then
    null; -- the update and its audit row are rolled back here
  end;
  select count(*) into n_after from audit_log;
  insert into audit_check values
    ('a change made in the SQL Editor is recorded as source sql, with no user',
     case when src = 'sql' and uid is null then 'ok' else 'FAILED (' || coalesce(src, 'no row') || ')' end),
    ('the test change was undone', case when n_before = n_after then 'ok' else 'FAILED' end);
end $$;

insert into audit_check
select 'audit_log actor columns', case when count(*) = 3 then 'ok' else 'MISSING' end
  from information_schema.columns
 where table_name = 'audit_log' and column_name in ('actor_user_id', 'actor_connection_id', 'actor_source');
insert into audit_check
select 'old audit rows untouched (no actor filled in before 0009)',
       case when count(*) filter (where actor_source is not null and at < (select min(at) from audit_log where actor_source is not null)) = 0 then 'ok' else 'FAILED' end
  from audit_log;
insert into audit_check
select 'ai_record_access and ai_auth_events tables',
       case when to_regclass('public.ai_record_access') is not null and to_regclass('public.ai_auth_events') is not null then 'ok' else 'MISSING' end;
insert into audit_check
select 'row level security on the new tables',
       case when count(*) = 2 then 'ok' else 'MISSING' end
  from pg_class where relname in ('ai_record_access', 'ai_auth_events') and relrowsecurity;

select item, status from audit_check;
