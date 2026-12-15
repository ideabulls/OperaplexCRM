-- OperaplexCRM test fixture. Made-up records only: no live CRM data, no real
-- people, no real emails or phone numbers (all addresses use .example /
-- .test domains). Every date is fixed around 15 December 2026 so the CEO
-- brief regression test always gets the same answer.
--
-- Loaded by tests/helpers/db.js after migrations 0001 to 0006. Users all have
-- the password "testpass".

begin;
set local time zone 'UTC';

-- ---- roles and users --------------------------------------------------------
insert into roles (name, description) values
  ('Superadmin', 'Full system access'),
  ('Admin', 'Administrative access'),
  ('CRM Executive', 'Manage own leads')
on conflict (name) do nothing;

insert into users (id, username, full_name, email, password, initials, is_active, created_at) overriding system value values
  (1, 'test_super',    'Tess Super',    'tess@users.test',  '$2a$08$GS.U.pBRAkXEsAD.J52rDesyW9.u2r7nyZR6PvoBmJiW8.WTa6RBO', 'TS', true,  '2026-01-01T09:00:00Z'),
  (2, 'test_admin_ai', 'Ada Okafor',    'ada@users.test',   '$2a$08$GS.U.pBRAkXEsAD.J52rDesyW9.u2r7nyZR6PvoBmJiW8.WTa6RBO', 'AO', true,  '2026-01-01T09:00:00Z'),
  (3, 'test_admin',    'Bola Ade',      'bola@users.test',  '$2a$08$GS.U.pBRAkXEsAD.J52rDesyW9.u2r7nyZR6PvoBmJiW8.WTa6RBO', 'BA', true,  '2026-01-01T09:00:00Z'),
  (4, 'test_sales',    'Chidi Eze',     'chidi@users.test', '$2a$08$GS.U.pBRAkXEsAD.J52rDesyW9.u2r7nyZR6PvoBmJiW8.WTa6RBO', 'CE', true,  '2026-01-01T09:00:00Z'),
  (5, 'test_inactive', 'Dayo Inactive', 'dayo@users.test',  '$2a$08$GS.U.pBRAkXEsAD.J52rDesyW9.u2r7nyZR6PvoBmJiW8.WTa6RBO', 'DI', false, '2026-01-01T09:00:00Z'),
  (6, 'test_noleads',  'Efe Nolead',    'efe@users.test',   '$2a$08$GS.U.pBRAkXEsAD.J52rDesyW9.u2r7nyZR6PvoBmJiW8.WTa6RBO', 'EN', true,  '2026-01-01T09:00:00Z');
select setval(pg_get_serial_sequence('users', 'id'), 100, true);

insert into user_roles (user_id, role_id)
select u, (select id from roles where name = r) from (values
  (1, 'Superadmin'),
  (2, 'Admin'), (2, 'AI Assistant'),
  (3, 'Admin'),
  (4, 'CRM Executive'),
  (5, 'CRM Executive'),
  (6, 'CRM Executive')) v(u, r);

-- ---- leads --------------------------------------------------------------------
insert into leads_all (id, name, email, phone, source, temp, status, product, notes, created_by, created_at, updated_at,
  linkedin_url, contact_person, designation, industry, tags, email_opt_out, consent_source, consent_date, country, deleted_at) overriding system value values
  (1, 'Kola Foods Ltd',   'buyer@kolafoods.example', '08031234567',    'Cold Call',           'Hot',  'Progressing',  'Solar Kits',   'Wants 20 kits before March.', 4, '2026-12-01T09:00:00Z', '2026-12-14T09:00:00Z', 'https://linkedin.example/kola', 'Kemi Bello', 'Buyer', 'Food', '{conference,food}', false, 'Lagos Expo 2026', '2026-11-20', 'Nigeria', null),
  (2, 'Lagos Agro Coop',  'desk@lagosagro.example',  '+2348012345678', 'Referral',            'Hot',  'Qualified',    'Water Pumps',  'Call +2348012345678 or write to desk@lagosagro.example.', 4, '2026-11-20T09:00:00Z', '2026-12-05T10:00:00Z', '', 'Tunde Ola', 'Chair', 'Agriculture', '{agro}', false, '', null, 'Nigeria', null),
  (3, 'Accra Traders',    'hello@accratraders.example', '+233201234567', 'Website',          'Warm', 'Contacted',    'Trade Finance', '', 1, '2026-12-10T09:00:00Z', '2026-12-10T09:00:00Z', '', 'Ama Mensah', 'Owner', 'Trade', '{}', false, '', null, 'Ghana', null),
  (4, 'Nairobi Clinics',  'admin@nairobiclinics.example', '+254711222333', 'Event',          'Cold', 'Quoted',       'Clinic Equipment', '', 3, '2026-10-15T09:00:00Z', '2026-12-10T09:00:00Z', '', 'Wanjiru K', 'Director', 'Health', '{health}', false, '', null, 'Kenya', null),
  (5, 'Delta Logistics',  'ops@deltalog.example',    '07035550000',    'Database Conversion', 'Warm', 'Converted',    'Fleet Tracking', '', 4, '2026-12-09T09:00:00Z', '2026-12-12T10:00:00Z', '', 'Ovie Edo', 'COO', 'Logistics', '{}', false, '', null, 'Nigeria', null),
  (6, 'Kano Textiles',    'sales@kanotex.example',   '08099990000',    'Cold Email',          'Cold', 'Lost',         'Fabric',       '', 2, '2026-12-11T09:00:00Z', '2026-12-13T10:00:00Z', '', 'Musa Bala', 'Manager', 'Textiles', '{}', false, '', null, 'Nigeria', null),
  (7, 'Abuja Pharma',     'info@abujapharma.example', '09011112222',   'Other',               'Hot',  'Disqualified', 'Cold Storage', '', 5, '2026-09-01T09:00:00Z', '2026-09-05T09:00:00Z', '', 'Ngozi A', 'CEO', 'Pharma', '{}', true, '', null, 'Nigeria', null),
  (8, 'Deleted Lead Co',  'gone@deletedlead.example', '08000000008',   'Other',               'Warm', 'Contacted',    'Solar Kits',   '', 4, '2026-11-28T09:00:00Z', '2026-12-02T09:00:00Z', '', '', '', '', '{}', false, '', null, 'Nigeria', '2026-12-02T09:00:00Z');
select setval(pg_get_serial_sequence('leads_all', 'id'), 100, true);

insert into lead_owners (lead_id, user_id) values (1, 4), (2, 4), (2, 2), (4, 3), (5, 4), (6, 2), (7, 5), (8, 4);

insert into lead_actions (id, lead_id, action_type, description, next_action, done_by, action_date, created_at) overriding system value values
  (1, 1, 'Call',    'Discussed kit sizes.',        'Send quote',  4, '2026-12-14T09:00:00Z', '2026-12-14T09:00:00Z'),
  (2, 2, 'Meeting', 'Site visit at the farm.',     'Price check', 2, '2026-12-05T10:00:00Z', '2026-12-05T10:00:00Z'),
  (3, 4, 'Email',   'Sent the brochure.',          '',            3, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z'),
  (4, 1, 'Email',   'First contact after the expo.', 'Call',      4, '2026-12-02T10:00:00Z', '2026-12-02T10:00:00Z'),
  (5, 7, 'Call',    'Not a fit for now.',          '',            5, '2026-09-05T10:00:00Z', '2026-09-05T10:00:00Z');
select setval(pg_get_serial_sequence('lead_actions', 'id'), 100, true);

insert into lead_responses (id, lead_id, summary, counter_action, response_date, created_at) overriding system value values
  (1, 1, 'Asked for a 10% discount.', 'Offer 5%', '2026-12-14T12:00:00Z', '2026-12-14T12:00:00Z'),
  (2, 2, 'Board meets on Friday.',    '',         '2026-12-06T12:00:00Z', '2026-12-06T12:00:00Z');
select setval(pg_get_serial_sequence('lead_responses', 'id'), 100, true);

-- ---- deals --------------------------------------------------------------------
insert into deals_all (id, lead_id, title, product, value, currency, stage, payment_status, amount_paid, deal_date, created_by, created_at, updated_at, deleted_at) overriding system value values
  (1, 1, 'Solar kit order',   'Solar Kits',       5000,    'USD', 'Quoted',       'Unpaid',         0,    '2026-12-03T10:00:00Z', 4, '2026-12-03T10:00:00Z', '2026-12-03T10:00:00Z', null),
  (2, 2, 'Irrigation pumps',  'Water Pumps',      2500000, 'NGN', 'Negotiated',   'Unpaid',         0,    '2026-11-10T10:00:00Z', 4, '2026-11-10T10:00:00Z', '2026-11-15T10:00:00Z', null),
  (3, 4, 'Clinic equipment',  'Clinic Equipment', 12000,   'EUR', 'Invoiced',     'Partially Paid', 4000, '2026-10-20T10:00:00Z', 3, '2026-10-20T10:00:00Z', '2026-12-12T10:00:00Z', null),
  (4, 5, 'Fleet tracking',    'Fleet Tracking',   8000,    'USD', 'Invoice Paid', 'Fully Paid',     8000, '2026-12-05T10:00:00Z', 4, '2026-12-05T10:00:00Z', '2026-12-11T10:00:00Z', null),
  (5, 6, 'Fabric supply',     'Fabric',           900000,  'NGN', 'Lost',         'Unpaid',         0,    '2026-12-06T10:00:00Z', 2, '2026-12-06T10:00:00Z', '2026-12-13T10:00:00Z', null),
  (6, 1, 'Solar maintenance', 'Solar Kits',       1500,    'USD', 'Invoice Paid', 'Fully Paid',     1500, '2026-12-07T10:00:00Z', 4, '2026-12-07T10:00:00Z', '2026-12-07T10:00:00Z', null),
  (7, 3, 'Trade finance',     'Trade Finance',    3000,    'USD', 'Quoted',       'Unpaid',         0,    '2026-12-12T10:00:00Z', 1, '2026-12-12T10:00:00Z', '2026-12-12T10:00:00Z', null),
  (8, 1, 'Deleted deal',      'Solar Kits',       999,     'USD', 'Quoted',       'Unpaid',         0,    '2026-12-01T10:00:00Z', 4, '2026-12-01T10:00:00Z', '2026-12-08T10:00:00Z', '2026-12-08T10:00:00Z');
select setval(pg_get_serial_sequence('deals_all', 'id'), 100, true);

-- Deal timeline, in the exact wording routes/deals.js writes.
insert into deal_events (id, deal_id, event_type, detail, done_by, created_at) overriding system value values
  (1,  1, 'Created', 'Deal created — Quoted · USD 5,000',                              4, '2026-12-03T10:00:00Z'),
  (2,  2, 'Created', 'Deal created — Quoted · NGN 2,500,000',                          4, '2026-11-10T10:00:00Z'),
  (3,  2, 'Stage',   'Stage changed: Quoted → Negotiated',                             2, '2026-11-15T10:00:00Z'),
  (4,  3, 'Created', 'Deal created — Quoted · EUR 12,000',                             3, '2026-10-20T10:00:00Z'),
  (5,  3, 'Stage',   'Stage changed: Quoted → Invoiced (invoice raised)',              3, '2026-12-10T10:00:00Z'),
  (6,  3, 'Payment', 'Payment updated: collected EUR 4,000 — Partially Paid (33%)',    3, '2026-12-12T10:00:00Z'),
  (7,  4, 'Created', 'Deal created — Invoiced · USD 8,000',                            4, '2026-12-05T10:00:00Z'),
  (8,  4, 'Stage',   'Stage changed: Invoiced → Invoice Paid',                         4, '2026-12-11T10:00:00Z'),
  (9,  4, 'Payment', 'Payment updated: collected USD 8,000 — Fully Paid (100%)',       4, '2026-12-11T10:05:00Z'),
  (10, 5, 'Created', 'Deal created — Quoted · NGN 900,000',                            2, '2026-12-06T10:00:00Z'),
  (11, 5, 'Stage',   'Stage changed: Quoted → Lost',                                   2, '2026-12-13T10:00:00Z'),
  (12, 6, 'Created', 'Deal created — Invoice Paid · USD 1,500',                        4, '2026-12-07T10:00:00Z'),
  (13, 7, 'Created', 'Deal created — Quoted · USD 3,000',                              1, '2026-12-12T10:00:00Z'),
  (14, 8, 'Created', 'Deal created — Quoted · USD 999',                                4, '2026-12-01T10:00:00Z'),
  (15, 3, 'Value',   'Value updated: EUR 12,000',                                      3, '2026-10-21T10:00:00Z');
select setval(pg_get_serial_sequence('deal_events', 'id'), 100, true);

-- ---- tasks --------------------------------------------------------------------
insert into todos_all (id, title, lead_id, deal_id, user_id, due_date, priority, done, created_by, created_at, completed_at, deleted_at) overriding system value values
  (1, 'Call Kola Foods',         1,    null, 4, '2026-12-10', 'High',   false, 4, '2026-12-02T09:00:00Z', null, null),
  (2, 'Send the solar quote',    null, 1,    4, '2026-12-17', 'Normal', false, 4, '2026-12-03T09:00:00Z', null, null),
  (3, 'Plan the Q1 review',      null, null, 2, null,         'Low',    false, 2, '2026-12-01T09:00:00Z', null, null),
  (4, 'Follow up Accra Traders', 3,    null, 3, '2026-12-12', 'Normal', true,  1, '2026-12-10T09:00:00Z', '2026-12-13T09:00:00Z', null),
  (5, 'Chase the clinic invoice', null, 3,   2, '2026-12-01', 'High',   false, 3, '2026-11-25T09:00:00Z', null, null),
  (6, 'Old task of Dayo',        7,    null, 5, '2026-11-30', 'Normal', false, 5, '2026-11-01T09:00:00Z', null, null),
  (7, 'Send the fleet contract', 5,    4,    4, '2026-12-04', 'Normal', true,  4, '2026-12-01T09:00:00Z', '2026-12-04T15:00:00Z', null),
  (8, 'Deleted task',            1,    null, 4, '2026-12-20', 'Low',    false, 4, '2026-12-01T09:00:00Z', null, '2026-12-03T09:00:00Z');
select setval(pg_get_serial_sequence('todos_all', 'id'), 100, true);

-- ---- Database Pool --------------------------------------------------------------
insert into db_records_all (id, name, email, phone, industry, contact_person, designation, notes, added_by, created_at,
  linkedin_url, x_url, facebook_url, converted_lead_id, tags, email_opt_out, consent_source, consent_date, country, deleted_at) overriding system value values
  (1,  'Ikeja Bakers',        'info@ikejabakers.example', '08021112222',      'Food',         'Bisi Ade',   'Owner',    'Met at the expo.', 4, '2026-12-10T09:00:00Z', 'https://linkedin.example/ikeja', '', '', null, '{conference,food}', false, 'Lagos Expo 2026', '2026-11-20', 'Nigeria', null),
  (2,  'Ghana Cocoa Board',   'cocoa@ghcocoa.example',    '+233 24 111 2222', 'Agriculture',  'Kofi Boat',  'Buyer',    '', 1, '2026-12-02T09:00:00Z', '', '', '', null, '{agro}', false, 'Accra Summit', '2026-11-10', 'Ghana', null),
  (3,  'Kenya Solar Hub',     'hub@kesolar.example',      '+254711000111',    'Energy',       'Achieng O',  'Engineer', '', 1, '2026-11-25T09:00:00Z', '', 'https://x.example/kesolar', '', null, '{solar}', false, '', null, 'Kenya', null),
  (4,  'Cairo Builders',      'build@cairob.example',     '+20 100 000 1111', 'Construction', 'Omar F',     'Director', '', 1, '2026-10-30T09:00:00Z', '', '', '', null, '{}', false, '', null, 'Egypt', null),
  (5,  'Mumbai Textiles',     'tex@mumbaitex.example',    '+91 98200 00000',  'Textiles',     'Ravi P',     'Exporter', '', 1, '2026-09-15T09:00:00Z', '', '', '', null, '{}', false, '', null, 'India', null),
  (6,  'Opted Out Ltd',       'no@optout.example',        '08033334444',      'Retail',       'Femi O',     'Owner',    '', 4, '2026-12-11T09:00:00Z', '', '', '', null, '{}', true,  '', null, 'Nigeria', null),
  (7,  'No Email Co',         '',                         '',                 'Retail',       '',           '',         '', 4, '2026-12-12T09:00:00Z', '', '', '', null, '{}', false, '', null, 'Nigeria', null),
  (8,  'Delta Logistics Pool', 'ops@deltalog.example',    '07035550000',      'Logistics',    'Ovie Edo',   'COO',      '', 4, '2026-11-01T09:00:00Z', '', '', 'https://facebook.example/delta', 5, '{}', false, '', null, 'Nigeria', null),
  (9,  'Abidjan Foods',       'contact@abjfoods.example', '+225 07 0000 0000', 'Food',        'Awa K',      'Manager',  '', 1, '2026-11-18T09:00:00Z', '', '', '', null, '{food}', false, '', null, 'Côte d''Ivoire', null),
  (10, 'Lagos Fintech',       'team@lagosfin.example',    '08100000000',      'Fintech',      'Ife N',      'CTO',      '', 4, '2026-12-14T09:00:00Z', '', '', '', null, '{fintech}', false, '', null, 'Nigeria', null),
  (11, 'Durban Ports',        'port@durban.example',      '+27 31 000 0000',  'Logistics',    'Sipho M',    'Planner',  '', 1, '2026-12-01T09:00:00Z', '', '', '', null, '{}', false, '', null, 'South Africa', null),
  (12, 'Deleted Pool Record', 'gone@deletedpool.example', '08000000012',      'Retail',       '',           '',         '', 4, '2026-11-02T09:00:00Z', '', '', '', null, '{}', false, '', null, 'Nigeria', '2026-12-03T09:00:00Z');
select setval(pg_get_serial_sequence('db_records_all', 'id'), 100, true);

-- ---- demo records (section E) ---------------------------------------------------
-- Tagged Demo, like the old Nexus samples. They fall inside the CEO brief's
-- periods on purpose: every total must stay exactly as if they did not exist.
insert into leads_all (id, name, email, phone, source, temp, status, product, notes, created_by, created_at, updated_at, country, is_demo) overriding system value values
  (9, 'Demo Sample Corp', 'cto@demosample.example', '08011110009', 'Other', 'Hot', 'Progressing', 'Solar Kits', 'Sample record.', 4, '2026-12-12T09:00:00Z', '2026-12-12T09:00:00Z', 'Nigeria', true);
insert into lead_owners (lead_id, user_id) values (9, 4);
insert into lead_actions (id, lead_id, action_type, description, next_action, done_by, action_date, created_at) overriding system value values
  (9, 9, 'Call', 'Sample call.', 'Sample follow-up', 4, '2026-12-14T11:00:00Z', '2026-12-14T11:00:00Z');
-- No is_demo given: the inheritance trigger must tag the deal and the task.
insert into deals_all (id, lead_id, title, product, value, currency, stage, payment_status, amount_paid, deal_date, created_by, created_at, updated_at) overriding system value values
  (9, 9, 'Demo solar deal', 'Solar Kits', 7777, 'USD', 'Negotiated', 'Unpaid', 0, '2026-11-01T10:00:00Z', 4, '2026-12-12T10:00:00Z', '2026-12-13T10:00:00Z');
insert into deal_events (id, deal_id, event_type, detail, done_by, created_at) overriding system value values
  (16, 9, 'Created', 'Deal created — Quoted · USD 7,777',          4, '2026-12-12T10:00:00Z'),
  (17, 9, 'Stage',   'Stage changed: Quoted → Invoice Paid',       4, '2026-12-13T10:00:00Z');
insert into todos_all (id, title, lead_id, deal_id, user_id, due_date, priority, done, created_by, created_at, completed_at) overriding system value values
  (9,  'Demo overdue task', 9, null, 4, '2026-11-20', 'High', false, 4, '2026-11-10T09:00:00Z', null),
  (10, 'Demo done task',    null, 9, 2, '2026-12-12', 'Low',  true,  2, '2026-12-10T09:00:00Z', '2026-12-13T09:00:00Z');
insert into db_records_all (id, name, email, phone, industry, added_by, created_at, tags, email_opt_out, country, is_demo) overriding system value values
  (13, 'Demo Pool Ltd', 'info@demopool.example', '08011110013', 'Solar', 1, '2026-12-13T09:00:00Z', '{solar}', true, 'Nigeria', true);

-- ---- audit log ------------------------------------------------------------------
-- The triggers logged the inserts above at the moment the fixture loaded. Replace
-- them with fixed history so period counts never depend on when tests run.
delete from audit_log;
insert into audit_log (table_name, row_id, action, before, after, at) values
  ('leads_all',      '5',  'update', '{"id": 5, "status": "Progressing"}', '{"id": 5, "status": "Converted"}', '2026-12-12T10:00:00Z'),
  ('leads_all',      '6',  'update', '{"id": 6, "status": "Contacted"}',   '{"id": 6, "status": "Lost"}',      '2026-12-13T10:00:00Z'),
  ('leads_all',      '8',  'update', '{"id": 8, "deleted_at": null}',      '{"id": 8, "deleted_at": "2026-12-02T09:00:00+00:00"}', '2026-12-02T09:00:00Z'),
  ('db_records_all', '8',  'update', '{"id": 8, "converted_lead_id": null}', '{"id": 8, "converted_lead_id": 5}', '2026-12-09T12:00:00Z'),
  ('leads_all',      '3',  'insert', null, '{"id": 3, "status": "Contacted"}', '2026-12-10T09:00:00Z'),
  ('deals_all',      '4',  'update', '{"id": 4, "lead_id": 5, "stage": "Invoiced"}', '{"id": 4, "lead_id": 5, "stage": "Invoice Paid"}', '2026-12-11T10:00:00Z'),
  ('todos_all',      '4',  'update', '{"id": 4, "user_id": 3, "done": false}', '{"id": 4, "user_id": 3, "done": true}', '2026-12-13T09:00:00Z'),
  ('leads_all',      '1',  'update', '{"id": 1, "temp": "Warm"}',          '{"id": 1, "temp": "Hot"}',         '2026-12-05T10:00:00Z'),
  ('leads_all',      '6',  'insert', null, '{"id": 6, "status": "Contacted"}', '2026-12-11T09:00:00Z'),
  ('db_records_all', '12', 'update', '{"id": 12, "deleted_at": null}',     '{"id": 12, "deleted_at": "2026-12-03T09:00:00+00:00"}', '2026-12-03T09:00:00Z'),
  -- demo: must never count
  ('leads_all',      '9',  'update', '{"id": 9, "status": "Qualified"}',   '{"id": 9, "status": "Lost"}',      '2026-12-14T10:00:00Z'),
  ('db_records_all', '13', 'update', '{"id": 13, "converted_lead_id": null}', '{"id": 13, "converted_lead_id": 9}', '2026-12-14T10:00:00Z');

commit;
