-- OperaplexCRM: check after 0010_oauth_hardening.sql. Changes nothing: the
-- test row below is undone before the script ends. Every line should say "ok".

drop table if exists pg_temp.hardening_check;
create temp table hardening_check (item text, status text);

do $$
declare
  n_before bigint; n_after bigint; act text; refused boolean := false;
begin
  select count(*) into n_before from audit_log;
  begin
    insert into ai_trusted_redirects (redirect_uri, label) values ('https://check.example/cb', 'check');
    select action into act from audit_log where table_name = 'ai_trusted_redirects' order by id desc limit 1;
    raise exception 'undo the test row';
  exception when raise_exception then
    null;
  end;
  begin
    insert into ai_trusted_redirects (redirect_uri) values ('https://*.example/cb');
  exception when check_violation then
    refused := true;
  end;
  select count(*) into n_after from audit_log;
  insert into hardening_check values
    ('trusted address changes are audited', case when act = 'insert' then 'ok' else 'FAILED' end),
    ('wildcard addresses are refused', case when refused then 'ok' else 'FAILED' end),
    ('the test change was undone', case when n_before = n_after then 'ok' else 'FAILED' end);
end $$;

insert into hardening_check
select 'Claude addresses trusted', case when count(*) = 2 then 'ok' else 'CHECK' end
  from ai_trusted_redirects where removed_at is null and label = 'Claude';
insert into hardening_check
select 'apps with an active connection are trusted',
       case when count(*) = 0 then 'ok' else 'CHECK: ' || count(*) || ' untrusted app(s) still connected' end
  from ai_clients c where not c.trusted
   and exists (select 1 from ai_connections k where k.client_id = c.id and k.revoked_at is null);
insert into hardening_check
select 'auth_attempts table', case when to_regclass('public.auth_attempts') is not null then 'ok' else 'MISSING' end;
insert into hardening_check
select 'row level security on the new tables', case when count(*) = 2 then 'ok' else 'MISSING' end
  from pg_class where relname in ('ai_trusted_redirects', 'auth_attempts') and relrowsecurity;

select item, status from hardening_check;
