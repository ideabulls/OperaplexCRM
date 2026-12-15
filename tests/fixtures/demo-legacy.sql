-- Made-up rows shaped like the live CRM before migration 0007: the old Nexus
-- sample records keep their ids and names (leads 1-5, deals 1-5 on leads
-- 1,1,2,4,4, tasks 1-9, pool 1-3). Lead 6, deal 6, task 10 and pool 4 stand for
-- real records and must never be tagged. No real contact details.
insert into leads_all (id, name) overriding system value values
  (1, 'Acme Corporation'), (2, 'Brightwave Solutions'), (3, 'Nexon Retail Group'),
  (4, 'PinnacleTech Ltd'), (5, 'Sunrise Media Co.'), (6, 'Real Customer Ltd');
insert into deals_all (id, lead_id, title) overriding system value values
  (1, 1, 'd1'), (2, 1, 'd2'), (3, 2, 'd3'), (4, 4, 'd4'), (5, 4, 'd5'), (6, 6, 'real deal');
insert into todos_all (id, title, lead_id, deal_id, user_id) overriding system value values
  (1, 't1', 1, null, 1), (2, 't2', 2, null, 1), (3, 't3', 3, null, 1),
  (4, 't4', null, 1, 1), (5, 't5', null, 3, 1), (6, 't6', 5, null, 1),
  (7, 't7', 4, 4, 1), (8, 't8', null, 5, 1), (9, 't9', 1, 2, 1),
  (10, 'real task', 6, 6, 1);
insert into db_records_all (id, name) overriding system value values
  (1, 'Horizon Logistics'), (2, 'Vertex Analytics'), (3, 'BluePeak Manufacturing'),
  (4, 'Real Pool Contact');
