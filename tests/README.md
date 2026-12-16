# Tests

Automated tests for the AI access layer (MCP endpoint, OAuth sign-in, the 14
tools, the Connected AI apps API) and the country field. Phase 1.1, section A.

## Run them

You need Postgres 16 on your own machine. Tests never use `DATABASE_URL` and
refuse to start if `TEST_DATABASE_URL` points at Supabase or at any host other
than this machine.

```bash
export TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
npm test                      # everything, with the coverage gate
npm run test:unit             # only the tests that need no database
node tests/run.js tests/integration/oauth.test.js   # one file
```

`npm test` builds a template database (migrations 0001 to 0006, then
`tests/fixtures/seed.sql`), gives each test file its own copy, and deletes the
copies at the end. Coverage of `lib/ai/**` and `routes/ai.js` must stay at
85% of lines or more, or the run fails.

In CI (`.github/workflows/tests.yml`) the same command runs against a Postgres
service inside the job, on every pull request and every push to main. The
report is kept as a downloadable artifact for 30 days.

## Test data

`tests/fixtures/seed.sql` is written by hand: 6 users (password `testpass`),
8 leads, 8 deals, 15 deal events, 8 tasks, 12 pool contacts and 10 audit rows,
all made up, all dated around 15 December 2026. Emails use `.example` and
`.test` domains only. Never copy live data into it.

Tests run with `NODE_ENV=test` and `AI_TEST_TODAY=2026-12-15`, so "today" is
fixed and answers never change from day to day. Outside `NODE_ENV=test` that
setting is ignored (see `lib/ai/util.js` and `tests/unit/util.test.js`).

## Snapshots

| File | What it records | When it may change |
| --- | --- | --- |
| `snapshots/tools-v1.1.json` | tools/list, and each tool's output field names and types | only with a contract version bump |
| `snapshots/ceo-brief-2026-12-15.json` | ceo_brief 1.1 fields for the four periods | never (contract 1.2 only adds blocks) |
| `snapshots/ceo-brief-v1.2-2026-12-15.json` | the five contract 1.2 ceo_brief blocks for the four periods | when the brief's 1.2 blocks change on purpose |

Rewrite them on purpose with `npm run test:update-snapshots`, and explain why
in the pull request.

## Adding tests in later PRs

Put tests for a new section next to the existing ones (for example privacy
cases in `integration/privacy.test.js`). If a later PR adds a migration, it is
picked up automatically from `supabase/migrations`. If it needs more fixture
rows, add them to `seed.sql` and keep them made up.

## Where the 42 Phase 1 checks live

| # | Check | File |
| --- | --- | --- |
| 1 | Admin without AI Assistant is refused | integration/oauth.test.js |
| 2 | Admin with AI Assistant gets crm.read crm.team.read | integration/oauth.test.js |
| 3 | Non-admin is refused | integration/oauth.test.js |
| 4 | Superadmin can allow contact details (crm.contacts.read) | integration/oauth.test.js |
| 5 | Unmasked fields with contact details | integration/privacy.test.js |
| 6 | Masked fields without contact details | integration/privacy.test.js |
| 7 | Email search only with contact details | integration/privacy.test.js |
| 8 | list_leads status Won → INVALID_ARGUMENT | integration/tools/list_leads.test.js |
| 9 | list_leads owner_id with unowned → INVALID_ARGUMENT | integration/tools/list_leads.test.js |
| 10 | list_leads unknown field → UNKNOWN_FIELD | integration/tools/list_leads.test.js |
| 11 | list_leads limit 101 → INVALID_ARGUMENT | integration/tools/list_leads.test.js |
| 12 | list_leads created_from 2026-02-30 → INVALID_ARGUMENT | integration/tools/list_leads.test.js |
| 13 | list_leads created_to before created_from | integration/tools/list_leads.test.js |
| 14 | search query too short | integration/tools/search.test.js |
| 15 | search without query | integration/tools/search.test.js |
| 16 | get_lead missing id → NOT_FOUND | integration/tools/get_lead.test.js |
| 17 | get_deal id 0 → INVALID_ARGUMENT | integration/tools/get_deal.test.js |
| 18 | list_deals lowercase currency | integration/tools/list_deals.test.js |
| 19 | list_deals max_value below min_value | integration/tools/list_deals.test.js |
| 20 | list_tasks scope user without user_id | integration/tools/list_tasks.test.js |
| 21 | list_tasks user_id without scope user | integration/tools/list_tasks.test.js |
| 22 | recent_activity since more than 90 days ago | integration/tools/recent_activity.test.js |
| 23 | recent_activity since in the future | integration/tools/recent_activity.test.js |
| 24 | revenue_report without to | integration/tools/revenue_report.test.js |
| 25 | ceo_brief unknown period | integration/tools/ceo_brief.test.js |
| 26 | Cursor reused with other filters → INVALID_CURSOR | integration/tools/list_pool_contacts.test.js |
| 27 | Garbage cursor → INVALID_CURSOR | integration/tools/list_pool_contacts.test.js |
| 28 | Unknown tool → JSON-RPC −32602 | integration/mcp.test.js |
| 29 | Unknown method → JSON-RPC −32601 | integration/mcp.test.js |
| 30 | Paging returns every pool row once | integration/tools/list_pool_contacts.test.js |
| 31 | Deleted pool row hidden | integration/tools/get_pool_contact.test.js |
| 32 | Pipeline totals equal SQL | integration/tools/pipeline_summary.test.js |
| 33 | Refresh works | integration/oauth.test.js |
| 34 | Old refresh token refused after rotation | integration/oauth.test.js |
| 35 | Authorization code reuse refused | integration/oauth.test.js |
| 36 | Code reuse revokes the connection; 401 with resource_metadata | integration/oauth.test.js |
| 37 | Inactive user → FORBIDDEN | integration/permissions.test.js |
| 38 | Revoke through the app API | integration/connected-apps.test.js |
| 39 | Revoked connection → 401 | integration/connected-apps.test.js |
| 40 | Request log has ok and error rows | integration/audit.test.js, integration/connected-apps.test.js |
| 41 | Info endpoint | integration/connected-apps.test.js |
| 42 | 61st call in a minute → RATE_LIMITED, retry after 60 | integration/limits.test.js |

Non-admin row visibility (owned leads, deals on owned leads, own tasks only)
is in `integration/permissions.test.js`.

## Demo records (Phase 1.1 Section E)

| File | Checks |
|---|---|
| `integration/demo.test.js` | include_demo on the 7 list tools, totals tools refuse it, get_* return demo by id, cursor locks the mode, app `isDemo`, the Superadmin tag endpoint, lead-to-deal/task inheritance |
| `integration/demo-migration.test.js` | 0007 on made-up rows shaped like the live CRM (`fixtures/demo-legacy.sql`): exactly leads 1-5, deals 1-5, tasks 1-9, pool 1-3; dry run changes nothing; a renamed sample lead is not tagged |

The seed's demo rows (lead 9, deal 9, tasks 9-10, pool 13) fall inside the CEO
brief's periods, so the unchanged CEO brief snapshot proves totals leave demo out.

## Privacy (Phase 1.1 Section D)

| File | Checks |
|---|---|
| `unit/pii.test.js` | D2: the case table (`fixtures/pii-cases.json`, 54 cases), masking twice = once, match counts, `maskValue`, `logError` |
| `integration/privacy-freetext.test.js` | D1: every covered field masked and unmasked, `meta.masked_matches`, money kept, mask before cut |
| `integration/log-masking.test.js` | D3: arguments stored masked for both connection types, request log page, masked error messages, error logs without request body |
| `integration/optout.test.js` | D4: `contact_flags` in list, get, search and stalled_items; search subtitle; server instructions |
| `integration/privacy-migration.test.js` | 0008 on made-up Phase 1 log rows (`fixtures/privacy-legacy.sql`): SQL detector = JavaScript detector on every case, re-run changes nothing, dry run changes nothing |

## Audit (Phase 1.1 Section C)

| File | Checks |
|---|---|
| `integration/audit-actor.test.js` | C1: app changes record the user and source `app`; SQL changes record `sql`; no actor leaks to a later SQL change; bad source falls back to `sql`; contacts switch audited, `last_used_at` not; `roles` audited; code reuse revoke is `system`; `recent_activity` shows `actor_source` |
| `integration/record-access.test.js` | C2: get_lead with nested deals and tasks, lists record exactly their rows, connection and user stored, errors record nothing, Superadmin endpoints, 400 and 403 |
| `integration/auth-events.test.js` | C3: every event in a full connection, username kept only for real users, consent denied, client rejected, refresh and reuse, code reuse, token_rejected once a minute, initialize and tools/list, contacts switch and revoke, Superadmin list and filter, secret scan |
| `integration/audit-migration.test.js` | 0009 on a database at 0008: old rows untouched, check file all `ok`, API roles refused, fingerprint format, nightly retention script, documented rollback |
| `unit/actor.test.js` | actor values cleaned before they reach SQL; scoped to the request |

## OAuth hardening (Phase 1.1 Section B)

| File | Checks |
|---|---|
| `integration/trusted-redirects.test.js` | B1: Claude seed, trusted and untrusted registration, localhost outside test mode, 21st registration 429, Allow page host, Superadmin list/add/remove with audit and events, removal stops sign-in but not refresh, 403 for others |
| `integration/headers.test.js` | B2: framing headers on pages, API, OAuth, MCP and 404; OAuth extra headers; `vercel.json`; Chromium blocks the framed Allow page |
| `integration/throttle.test.js` | B3: 6th failure locked, lock ends after 15 minutes, success resets, unknown = real, IP rule, new session id, Locked badge and unlock, AI sign-in page with `login_locked`, change-password, no typed usernames stored |
| `integration/hardening-migration.test.js` | 0010 on a database at 0009: dry run, backfill of trusted apps, check file, constraints, documented rollback |

Registrations in tests come from random TEST-NET addresses (`tests/helpers/oauth.js`), and `tests/fixtures/trusted.sql` trusts the made-up test app's address in the test database only.

## Phase 2

| File | Checks |
|---|---|
| `integration/tools/whoami.test.js` | Masked and unmasked connections, Admin with AI Assistant, non-admin visibility, no arguments |
| `integration/tools/data_quality_report.test.js` | Hand counts on the fixture, trust level and sentence, scope, demo records never problems, duplicate rule (email and phone; converted contacts excluded), record access, non-admin refused, invalid inputs |
| `integration/tools/trend_series.test.js` | Week and month boundaries, partial current period, every metric against the fixture history, same series on any weekday, cash per currency (corrections and demo ignored), owner filter, non-admin visibility, invalid inputs |
| `integration/tools/funnel_report.test.js` | Hand counts and rates, groupings add up to the totals, 1-decimal rates, Database Conversion and owner rules, periods, demo records, non-admin visibility, invalid inputs |
| `integration/tools/receivables_ageing.test.js` | Fixture invoice, buckets add up to totals, partial payments, deal-date fallback, Lost/Quoted/overpaid excluded, largest-first order, currency and min_amount filters, demo, record access, non-admin visibility, invalid inputs |
| `integration/tools/upcoming_commitments.test.js` | Grouping by person and date, overdue and no-date counts, undated next actions, inclusive window, done tasks excluded, owner filter, demo, record access, non-admin visibility, invalid inputs |
| `integration/tools/ceo_brief_v12.test.js` | Headline rules, order, text and ids; repeatable; trend, receivables, upcoming and data_quality blocks; quiet period; demo and record access; non-admin view; server instruction line; contract 1.2 |
| `integration/tools/ceo_brief_v12b.test.js` | PR 8 blocks: targets (no_target; matches targets_vs_actuals), forecast (matches pipeline_forecast), usd equivalents and totals (null with a note when a rate is missing; never a later month's rate); non-admin view; demo deals excluded |
| `integration/planning.test.js` | Migration 0011 defaults, targets and exchange rates saved, updated and removed, win chances, audit with the actor, invalid inputs, Superadmin-only changes, deal expected close date (create, keep, change, clear, timeline, bad dates), the Targets & rates screen |
| `integration/tools/pipeline_forecast.test.js` | Undated deals, weighted figures by hand, USD from that month or the latest earlier rate, slipped deals, window, demo, editable win chances, missing rate gives null and a note, record access, non-admin visibility, invalid inputs |
| `integration/tools/targets_vs_actuals.test.js` | no_target with no percent, targets vs actuals, percent and pace, revenue in USD, missing rate (no_rate), past and future months, demo never counts, non-admin refused, invalid inputs |
| `integration/tools/sales_scorecard.test.js` | Fixture per person, credit to the author, median days to first action, money by audit actor and unattributed, people add up to the team and the team to a direct count, demo never counts, one person, non-admin view, invalid inputs |
| `integration/contract-snapshot-v1.2.test.js` | Phase 2 tools' schemas and output shapes (`snapshots/tools-v1.2.json`); the 1.1 snapshot keeps covering the 14 original tools |

