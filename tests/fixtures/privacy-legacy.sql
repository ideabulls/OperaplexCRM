-- Made-up AI request log rows shaped like Phase 1 logs (written before D3
-- masked arguments), for the 0008_privacy.sql test. No real contact details.
insert into ai_requests (request_id, tool, arguments, outcome, at) values
  ('req_legacy01', 'search',             '{"query": "ada@kanu.ng"}', 'ok', '2026-12-15T10:00:00Z'),
  ('req_legacy02', 'search',             '{"query": "+234 803 123 4567", "types": ["lead", "pool"]}', 'ok', '2026-12-15T10:01:00Z'),
  ('req_legacy03', 'list_pool_contacts', '{"industry": "Food", "limit": 20}', 'ok', '2026-12-15T10:02:00Z'),
  ('req_legacy04', 'list_leads',         '{"nope": {"deep": ["wa.me/2348031234567", 5, null, true]}}', 'UNKNOWN_FIELD', '2026-12-15T10:03:00Z'),
  ('req_legacy05', 'ceo_brief',          null, 'ok', '2026-12-15T10:04:00Z'),
  ('req_legacy06', 'revenue_report',     '{"from": "2026-01-01", "to": "2026-12-15"}', 'ok', '2026-12-15T10:05:00Z'),
  ('req_legacy07', 'search',             '{"query": "chi_di-eze@firm.co.uk 0803-123-4567 NGN 9,500,000"}', 'ok', '2026-12-15T10:06:00Z'),
  ('req_legacy08', 'search',             '{"query": "a***@kanu.ng"}', 'ok', '2026-12-15T10:07:00Z'),
  ('req_legacy09', 'get_lead',           '{"id": 1}', 'ok', '2026-12-15T10:08:00Z'),
  ('req_legacy10', 'search',             '"ada@kanu.ng"', 'INVALID_ARGUMENT', '2026-12-15T10:09:00Z');
