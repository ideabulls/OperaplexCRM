-- OperaplexCRM Phase 1.1, section E: demo data handling.
-- Run once in the Supabase SQL Editor BEFORE the PR #2 code goes live, after
-- an on-demand backup and after checking 0007_demo_dryrun.sql.
--
-- Adds an is_demo flag to leads, deals, tasks and Database Pool records, keeps
-- it inherited by new deals and tasks, and tags the sample records left over
-- from the old Nexus CRM. A record is tagged only if BOTH its id and its name
-- (or its link to a sample lead) still match the 4 December 2026 copy. No other
-- value changes; every flag set here is written to audit_log by the existing
-- triggers.

begin;

-- 1. The flag ---------------------------------------------------------------
alter table leads_all      add column is_demo boolean not null default false;
alter table deals_all      add column is_demo boolean not null default false;
alter table todos_all      add column is_demo boolean not null default false;
alter table db_records_all add column is_demo boolean not null default false;

-- The views show only rows that aren't hidden; re-create them so they include
-- the new column (select * is fixed when a view is made).
create or replace view leads      with (security_invoker = true) as select * from leads_all      where deleted_at is null;
create or replace view deals      with (security_invoker = true) as select * from deals_all      where deleted_at is null;
create or replace view todos      with (security_invoker = true) as select * from todos_all      where deleted_at is null;
create or replace view db_records with (security_invoker = true) as select * from db_records_all where deleted_at is null;
revoke all on leads, deals, todos, db_records from anon, authenticated;

-- 2. Inheritance ------------------------------------------------------------
-- A new deal on a demo lead is demo. A new task linked to a demo lead or a demo
-- deal is demo.
create function demo_inherit() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_table_name = 'deals_all' then
    if exists (select 1 from leads_all where id = new.lead_id and is_demo) then new.is_demo := true; end if;
  elsif tg_table_name = 'todos_all' then
    if exists (select 1 from leads_all where id = new.lead_id and is_demo)
       or exists (select 1 from deals_all where id = new.deal_id and is_demo) then
      new.is_demo := true;
    end if;
  end if;
  return new;
end $$;

create trigger demo_inherit before insert on deals_all for each row execute function demo_inherit();
create trigger demo_inherit before insert on todos_all for each row execute function demo_inherit();

-- Changing a lead's flag changes its deals, and the tasks linked to the lead
-- or to those deals.
create function demo_follow_lead() returns trigger
language plpgsql set search_path = public as $$
begin
  update deals_all set is_demo = new.is_demo where lead_id = new.id and is_demo is distinct from new.is_demo;
  update todos_all set is_demo = new.is_demo
   where (lead_id = new.id or deal_id in (select id from deals_all where lead_id = new.id))
     and is_demo is distinct from new.is_demo;
  return null;
end $$;

create trigger demo_follow_lead after update of is_demo on leads_all
  for each row when (old.is_demo is distinct from new.is_demo) execute function demo_follow_lead();

revoke execute on function demo_inherit(), demo_follow_lead() from public, anon, authenticated;

-- 3. Tag the old Nexus sample records ------------------------------------------
update leads_all set is_demo = true
 where (id, name) in ((1, 'Acme Corporation'), (2, 'Brightwave Solutions'), (3, 'Nexon Retail Group'),
                      (4, 'PinnacleTech Ltd'), (5, 'Sunrise Media Co.'));
-- The lead trigger above has now also tagged those leads' deals (1-5) and
-- tasks (1-9), and any added to them since.
update db_records_all set is_demo = true
 where (id, name) in ((1, 'Horizon Logistics'), (2, 'Vertex Analytics'), (3, 'BluePeak Manufacturing'));

commit;

-- 4. Result: expected leads 5, deals 5, tasks 9, Database Pool 3.
select 'Leads' as list, count(*) filter (where is_demo) as tagged_demo, 5 as expected from leads_all
union all select 'Deals', count(*) filter (where is_demo), 5 from deals_all
union all select 'Tasks', count(*) filter (where is_demo), 9 from todos_all
union all select 'Database Pool', count(*) filter (where is_demo), 3 from db_records_all;
