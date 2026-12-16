-- OperaplexCRM: check after 0011_planning.sql. Changes nothing: the test rows
-- below are undone before the script ends. Every line should say "ok".

drop table if exists pg_temp.planning_check;
create temp table planning_check (item text, status text);

do $$
declare
  n_before bigint; n_after bigint; act text; bad_month boolean := false; bad_rate boolean := false;
  stages int; col int;
begin
  select count(*) into stages from stage_probabilities;
  select count(*) into col from information_schema.columns
    where table_schema = 'public' and table_name = 'deals' and column_name = 'expected_close_date';
  select count(*) into n_before from audit_log;
  begin
    insert into monthly_targets (month, metric, value) values ('2099-01-01', 'new_leads', 1);
    select action into act from audit_log where table_name = 'monthly_targets' order by id desc limit 1;
    raise exception 'undo the test row';
  exception when raise_exception then
    null;
  end;
  begin
    insert into monthly_targets (month, metric, value) values ('2099-01-15', 'new_leads', 1);
  exception when check_violation then
    bad_month := true;
  end;
  begin
    insert into fx_rates (month, currency, units_per_usd) values ('2099-01-01', 'NGN', 0);
  exception when check_violation then
    bad_rate := true;
  end;
  select count(*) into n_after from audit_log;
  insert into planning_check values
    ('five stage win chances', case when stages = 5 then 'ok' else 'FAILED' end),
    ('deals show expected_close_date', case when col = 1 then 'ok' else 'FAILED' end),
    ('target changes are audited', case when act = 'insert' then 'ok' else 'FAILED' end),
    ('a month must start on the 1st', case when bad_month then 'ok' else 'FAILED' end),
    ('a rate must be above 0', case when bad_rate then 'ok' else 'FAILED' end),
    ('the test change was undone', case when n_before = n_after then 'ok' else 'FAILED' end);
end $$;

select item, status from planning_check;
