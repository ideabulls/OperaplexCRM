-- OperaplexCRM: DRY RUN of 0007_demo.sql. Read-only: changes nothing.
-- Lists every record 0007_demo.sql would tag as demo. Expected: leads 1-5,
-- deals 1-5, tasks 1-9, Database Pool 1-3. Lead 6 (Afroshine) must NOT appear.

with demo_leads as (
  select id, name from leads_all
   where (id, name) in ((1, 'Acme Corporation'), (2, 'Brightwave Solutions'), (3, 'Nexon Retail Group'),
                        (4, 'PinnacleTech Ltd'), (5, 'Sunrise Media Co.'))
), demo_deals as (
  select id, title, lead_id from deals_all where lead_id in (select id from demo_leads)
), demo_tasks as (
  select id, title from todos_all
   where lead_id in (select id from demo_leads) or deal_id in (select id from demo_deals)
)
select 'Lead' as type, id, name as record from demo_leads
union all select 'Deal', id, coalesce(nullif(title, ''), '(no title) on lead ' || lead_id) from demo_deals
union all select 'Task', id, title from demo_tasks
union all select 'Database Pool', id, name from db_records_all
   where (id, name) in ((1, 'Horizon Logistics'), (2, 'Vertex Analytics'), (3, 'BluePeak Manufacturing'))
order by 1, 2;
