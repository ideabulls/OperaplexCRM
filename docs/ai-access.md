# AI access (MCP) — Phase 1

OperaplexCRM can be connected to Claude or ChatGPT as a **read-only** MCP
server. The contract is "OperaplexCRM MCP tool specification v1.0" (frozen
2026-12-15). Code: `lib/ai/` (OAuth, MCP endpoint, 14 tools) and
`routes/ai.js` (Connected AI apps page).

## One-time setup

1. Supabase → SQL Editor → run `supabase/migrations/0006_ai_access.sql`.
   The last lines list five new `ai_` tables and the **AI Assistant** role.
2. Deploy (merge the PR). No new Vercel settings are needed.
   Optional: set `PUBLIC_BASE_URL=https://operaplex-crm.vercel.app` if the app
   is ever reached through more than one address.

## Who can connect

The Superadmin, or an Admin who also holds the **AI Assistant** role (User
Management → edit user → tick the role). They see **Connected AI apps** in the
sidebar.

## Connecting Claude

1. Claude → Settings → Connectors → **Add custom connector**.
2. Name: OperaplexCRM. URL: `https://operaplex-crm.vercel.app/mcp`.
3. Press Connect. A CRM page opens: sign in and press **Allow**.
   The Superadmin can tick "Also show full emails, phone numbers and social
   links"; otherwise those are masked for the AI.

## Addresses

| Path | What |
| --- | --- |
| `/mcp` | MCP endpoint (POST, JSON-RPC, bearer token) |
| `/.well-known/oauth-protected-resource` | where to sign in |
| `/.well-known/oauth-authorization-server` | OAuth server metadata |
| `/oauth/register` | dynamic client registration |
| `/oauth/authorize` | CRM sign-in and Allow page (PKCE S256 only) |
| `/oauth/token` | tokens: access 1 hour, refresh 30 days (rotated) |

## Safety

- Every tool runs in a `READ ONLY` database transaction with a 10 second limit.
- Limits: 60 calls a minute and 2,000 a day per connection, 120 a minute per
  user; 500 rows and 256 KB per answer.
- Every call is written to `ai_requests` (kept 365 days) and shown to the
  Superadmin on the Connected AI apps page.
- Disconnecting a connection, making its user Inactive, or removing the
  role stops it from the next call.
- Never returned: password hashes, sessions, tokens, the exports table, audit
  rows for users and roles.

## Tests

Every pull request runs the automated tests (GitHub Actions, "Tests"). They
use a throwaway database with made-up records and never touch Supabase. How
to run them locally, and the full list of what they check, is in
[tests/README.md](../tests/README.md).

Contract drift rule: `tests/snapshots/tools-v1.1.json` records every tool's
inputs and the field names and types of its answers. If a change makes that
snapshot fail, it changes the contract: raise the contract version (in the
specification and in `meta.contract`) in the same pull request and update
the snapshot with `npm run test:update-snapshots`. The CEO brief snapshot
(`tests/snapshots/ceo-brief-2026-12-15.json`) holds the 1.1 fields and must
not change; the contract 1.2 blocks are in
`tests/snapshots/ceo-brief-v1.2-2026-12-15.json`. Since contract 1.2 the
1.1 snapshot is checked on the 1.1 view (the 1.2 sentence of the ceo_brief
description and its five new blocks taken off), and
`tests/snapshots/tools-v1.2.json` covers the Phase 2 tools and the full
ceo_brief.

## Demo records (Phase 1.1 Section E, contract 1.1)

Migration `0007_demo.sql` adds `is_demo` to leads, deals, tasks and the
Database Pool, and tags the old Nexus sample records where both id and name
match: leads 1-5, their deals (1-5) and tasks (1-9), and pool 1-3. Lead 6
(Afroshine) and all users are untouched. Run `0007_demo_dryrun.sql` first: it
lists what would be tagged and changes nothing.

- A deal on a demo lead, and a task on a demo lead or deal, become demo when
  created. Tagging or untagging a lead does the same to its deals and tasks.
- AI tools: `list_pool_contacts`, `list_leads`, `list_deals`, `list_tasks`,
  `search`, `stalled_items` and `recent_activity` leave demo out unless
  `include_demo: true`. `ceo_brief`, `pipeline_summary`, `revenue_report` and
  `team_overview` never count demo and refuse `include_demo`. `get_*` tools
  still return a demo record by id. Every record carries `is_demo`.
- App: lists show a grey "Demo" chip and a "Hide demo records" switch (on by
  default, remembered per user in the browser) on All Leads, Deals, Pipeline,
  Tasks and Database Pool. Dashboard and Reports totals never count demo.
- `POST /api/demo/:type/:id {"isDemo": true|false}` (type lead, deal, task or
  pool), Superadmin only, shown as "Mark as demo" / "Not demo". The change is
  written to `audit_log`.

Rollback (Supabase SQL Editor), if ever needed, then revert the PR:

```sql
begin;
drop trigger if exists demo_follow_lead on leads_all;
drop trigger if exists demo_inherit on deals_all;
drop trigger if exists demo_inherit on todos_all;
drop function if exists demo_follow_lead();
drop function if exists demo_inherit();
-- the views select *, so re-create them without the column
drop view leads; drop view deals; drop view todos; drop view db_records;
alter table leads_all drop column is_demo;
alter table deals_all drop column is_demo;
alter table todos_all drop column is_demo;
alter table db_records_all drop column is_demo;
create view leads with (security_invoker = true) as select * from leads_all where deleted_at is null;
create view deals with (security_invoker = true) as select * from deals_all where deleted_at is null;
create view todos with (security_invoker = true) as select * from todos_all where deleted_at is null;
create view db_records with (security_invoker = true) as select * from db_records_all where deleted_at is null;
revoke all on leads, deals, todos, db_records from anon, authenticated;
-- dropping the views also dropped their soft-delete triggers: put them back
create trigger leads_soft_delete      instead of delete on leads      for each row execute function soft_delete_row('leads_all');
create trigger db_records_soft_delete instead of delete on db_records for each row execute function soft_delete_row('db_records_all');
create trigger deals_soft_delete      instead of delete on deals      for each row execute function soft_delete_row('deals_all');
create trigger todos_soft_delete      instead of delete on todos      for each row execute function soft_delete_row('todos_all');
commit;
```

## Privacy (Phase 1.1 Section D, contract 1.1)

One detector, `lib/ai/pii.js`, finds contact details in text (spec D2):

| Kind | Mask | Example |
|---|---|---|
| Email | first character, `***`, `@domain` | `ada.obi@kanu.ng` → `a***@kanu.ng` |
| 9 or more digits (optionally after `+` or `00`; spaces, dots, dashes, brackets allowed) | `*******` + last 3 digits | `+234 803 123 4567` → `*******567` |
| Links to linkedin.com, x.com, twitter.com, facebook.com, fb.com, instagram.com, tiktok.com, wa.me | `[social link hidden]` | `wa.me/2348031234567` → `[social link hidden]` |

Never masked: dates and times, money (after USD, NGN, EUR, GBP, INR, $, ₦, €, £, or written with thousands separators), and numbers shorter than 9 digits. A 9+ digit reference (bank account, ID) is masked on purpose; runs longer than 15 digits are masked too. Names in free text are not detected. Masking twice gives the same result as masking once.

- **Free text (D1):** for a connection without contact details, these fields are masked before they are shortened: pool and lead notes; lead action description and next action; response summary and counter action; deal event detail; deal and task titles (everywhere they appear, including the CEO brief's attention items); `last_next_action` in stalled_items; `entity_label` in recent_activity; `subtitle` in search (money values in deal subtitles are kept). `meta.masked_matches` counts the replacements in every answer (0 when contact details are allowed). The app itself always shows full text. **To give an internal assistant full text, the Superadmin switches on "contact details" for that connection in Connected AI apps.**
- **Logs (D3):** every string in a tool call's arguments is masked before it is saved in `ai_requests`, whatever the connection. AI-module error logs print only an error code and a masked message, never a request body. Tool error messages to masked connections are masked. The username rule for `ai_auth_events` is built with that table in section C.
- **Opt-out (D4):** pool contacts and leads carry `contact_flags` (`["email_opted_out"]` when they opted out, else `[]`) in list, get, search and stalled_items. Search subtitles add "opted out of email". The server instructions tell the AI never to propose emailing those contacts.

Migration `0008_privacy.sql` (no schema change) masks the arguments of log rows written before this release; run the read-only `0008_privacy_dryrun.sql` first. Both use temporary SQL copies of the detector that vanish after the session; a test keeps them identical to `pii.js`. The clean-up is one-way by design; the backup taken before it is the only copy of the old values.

## Audit (Phase 1.1 Section C, contract 1.1)

Migration `0009_audit.sql` (then `0009_audit_check.sql`, every line `ok`) adds:

- **Who made each change (C1).** `audit_log` gains `actor_user_id`, `actor_connection_id` and `actor_source` (`app`, `ai`, `system` or `sql`). The app passes the signed-in user to the audit trigger on every write (`lib/actor.js`, `db/index.js`); a change made in the SQL Editor is recorded as `sql` with no user. Rows written before 0009 keep a null actor. `roles` and `ai_connections` are now audited too (on `ai_connections`, only real changes: `last_used_at` is not). `recent_activity` returns `actor_source` beside `actor`.
- **Which records each AI answer showed (C2).** `ai_record_access` keeps one row per record per successful call: request id, connection, user, entity (`pool`, `lead`, `deal`, `task`, `user`) and id. Ids only, never field values. The Superadmin sees "AI views: N, last …" on a lead's detail and in a pool record's edit window, and can click a row of the AI request log to see the records it returned.
- **Sign-in and connection events (C3).** `ai_auth_events` records registration, sign-in, consent, token, reuse, protocol and disconnect events. It never holds a password, code or token: tokens become an 8-character fingerprint, IP addresses a keyed hash, and a typed username is kept only when it belongs to a real user. A rejected token is logged at most once a minute. The Superadmin sees them in **Connected AI apps → Security events**.
- **Retention.** The nightly backup workflow, after saving the backup, deletes rows older than 365 days from `ai_requests`, `ai_record_access` and `ai_auth_events` (`scripts/ai-log-retention.sql`). It is the only database write that workflow makes; it never touches CRM data or `audit_log`.

Superadmin-only API: `GET /api/ai/record-access?entity=lead&id=6`, `GET /api/ai/requests/:requestId`, `GET /api/ai/auth-events?event=&limit=` (newest first, at most 500).

Deferred to section B (as agreed): audit of `ai_trusted_redirects`, the `trusted_redirect_*` events and `login_locked`.

### Rollback

First revert the code (`git revert` of the merge commit; the old code does not use the new columns). Then, only if the tables must go, run in the SQL Editor (this deletes the record-access and security-event history; `audit_log` rows stay):

```sql
begin;
drop trigger if exists audit on roles;
drop trigger if exists audit on ai_connections;
drop trigger if exists audit_update on ai_connections;
create or replace function audit_row() returns trigger
language plpgsql set search_path = public as $$
declare
  b jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'password' end;
  a jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'password' end;
begin
  insert into audit_log (table_name, row_id, action, before, after)
  values (tg_table_name, coalesce(a->>'id', b->>'id', a->>'lead_id', b->>'lead_id', a->>'user_id', b->>'user_id'), lower(tg_op), b, a);
  return null;
end $$;
drop table if exists ai_record_access;
drop table if exists ai_auth_events;
drop index if exists audit_log_at_idx;
drop index if exists audit_log_actor_at_idx;
alter table audit_log drop column if exists actor_user_id,
                      drop column if exists actor_connection_id,
                      drop column if exists actor_source;
commit;
```

## OAuth hardening (Phase 1.1 Section B, contract 1.1)

Migration `0010_oauth_hardening.sql` (read-only preview `0010_oauth_hardening_dryrun.sql` first; afterwards `0010_oauth_hardening_check.sql`, every line `ok`) adds:

- **Trusted app addresses (B1).** An AI app can register or sign in only if every return address is in `ai_trusted_redirects` (exact match, https only, no wildcards). Claude's two callbacks are built in. Other addresses get 400 "This app's address is not approved. Ask the OperaplexCRM Superadmin to approve it." Registration is limited to 20 an hour per IP. Removing an address stops new sign-ins at once; existing connections keep refreshing until disconnected. The Allow page shows where the user returns to. Loopback addresses (Claude Code) are accepted only in tests.
  - **To let Imperium or ChatGPT connect:** Connected AI apps → Trusted app addresses → paste its exact callback address and a label → Add. Every add and remove is in `audit_log` and the Security events list.
- **Framing protection (B2).** Every response carries `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` (Express and `vercel.json` for static files). OAuth pages also send `Referrer-Policy: no-referrer`, `nosniff` and `no-store`.
- **Sign-in throttling (B3).** On the app login, the AI sign-in page and the change-password check: 5 wrong passwords in 15 minutes (since the last success) lock that username for 15 minutes; 20 failures from one IP in 15 minutes lock that IP. While locked, even the right password gets 429 "Too many sign-in attempts. Try again in N minutes." Unknown usernames get exactly the same answers. `auth_attempts` keeps a keyed hash of the username (never the typed text) for 30 days. A lock on the AI sign-in page is logged as `login_locked`. A successful sign-in gets a new session id. The Superadmin sees a **Locked** badge in User Management and can press **Unlock sign-in**.
  - **Locked out as Superadmin?** Wait 15 minutes, or run `delete from auth_attempts where success = false;` in the Supabase SQL Editor.

### Rollback

First revert the code (`git revert` of the merge commit). Then, only if the tables must go:

```sql
begin;
drop trigger if exists audit on ai_trusted_redirects;
drop table if exists ai_trusted_redirects;
drop table if exists auth_attempts;
alter table ai_clients drop column if exists trusted;
commit;
```

## Phase 2 tools (spec v1.0)

Phase 2 adds read-only tools in `lib/ai/tools-insight.js`. They follow the same rules as the Phase 1 tools: visibility, demo records left out, masking, record access and the request log. The contract is 1.2 since Phase 2 PR 4 (Phase 2A complete). 1.2 only adds: new tools, five new ceo_brief blocks, one more sentence in the ceo_brief description and one more server instruction line. Nothing from 1.1 was renamed, removed or changed in meaning.

| Tool | PR | What it answers |
|---|---|---|
| `whoami` | 1 | Who the connection is: user, roles, all records or own leads, contact details shown or masked, contract, today in Lagos, when the CRM last changed, limits |
| `data_quality_report` | 1 | Admin only. Missing email, phone or country; possible duplicates (same email ignoring capitals, or same last 9 phone digits; a converted contact and its lead are one person); leads with no owner; open leads with no action for 30 days or no next action; open deals worth 0. Each check gives a count, the base and up to 20 samples. `trust` is good (every problem under 10%), fair (under 25%) or poor, with one sentence |
| `trend_series` | 2 | One metric per week (Monday to Sunday) or month, Lagos days, oldest first, the current period marked `partial`. Metrics: new_pool (admin only), new_leads, leads_converted, leads_lost, deals_created, deals_won, deals_lost, cash_collected (per currency, from increases of `amount_paid` in `audit_log`), tasks_completed. Up to 26 weeks or 12 months, default 8 weeks. `owner_id` for one person (others than yourself: admin only) |
| `funnel_report` | 2 | Pool added, pool converted, leads created, leads with a new deal, deals won in a period (ceo_brief periods plus last_90_days), with the rate between each step (null when dividing by 0). Activity based, so a rate can pass 100%. `group_by` source, country or owner (admin only); pool steps go under the source Database Conversion and the person who added the contact; a lead with several owners counts under the lowest user id. Pool steps are null for non-admins |
| `receivables_ageing` | 3 | Balance = value minus amount paid for deals at Invoiced or Invoice Paid with a balance above 0. Totals per currency in 0-30, 31-60, 61-90 and over-90-day buckets, counted from the first move to Invoiced in `deal_events` (else the deal date), plus the 20 largest balances (largest of each currency first). Optional `currency` and `min_amount` |
| `upcoming_commitments` | 3 | Open tasks due from today to today plus `days` (1 to 30, default 7, both ends included), grouped by person and date; overdue and undated tasks only counted. Each open lead's latest next action listed as undated (up to 50, oldest action first). Admins see everyone unless `owner_id`; others see their own |
| `pipeline_forecast` | 6 | Open deals (not Lost or Invoice Paid) by expected close month, this month plus up to 5 more (default 3): open amount (value minus paid), weighted amount (times the stage win chance from `stage_probabilities`) and USD. Slipped deals (close date passed, up to 20 listed) and deals with no close date are reported apart |
| `targets_vs_actuals` | 6 | Admin only. For a month (default this one): revenue_usd (money collected, from `amount_paid` increases, in USD), new_leads, conversions against `monthly_targets`: target, actual, percent, pace expected by today, status reached / on_pace / behind / no_target / no_rate |
| `sales_scorecard` | 7 | Per person for a period: lead actions by type, leads touched, deals created, stage moves, wins, money collected per currency (credited to the audit actor), open overdue tasks, median days from lead creation to first action (leads they created). Admins see everyone plus `unattributed` and `team` (people + unattributed = team); others see themselves |

### CEO brief additions (PR 4, contract 1.2)

`ceo_brief` keeps every 1.1 field and adds, for the current period only:

- `headlines`: up to 5 sentences built by fixed rules in this order, each with `kind`, `text` and the record `ids` it is about: data quality not good (admin connections), quiet period (no new leads, deals, wins, losses, completed tasks or pool contacts), biggest change against the previous period (needs `compare`), the longest-owed invoice, the longest-idle hot lead, no new leads last week, overdue tasks. If none apply: "Quiet period: nothing needs attention."
- `trend`: last 8 weeks of new_leads, deals_won and cash_collected (per currency), from `trend_series`.
- `receivables`: deals owing, and per currency the outstanding total and the part over 90 days, from `receivables_ageing`.
- `upcoming`: tasks due in the next 7 days (count and up to 10 tasks) and the overdue count, from `upcoming_commitments`.
- `data_quality`: trust, trust_note and the top 3 problems from `data_quality_report`; null for connections that are not Admin or Superadmin. The brief does not log the report's sample ids as record access.

The server instructions gain: "When ceo_brief's data_quality.trust is not good, say so before giving any figures."

### CEO brief additions (PR 8, contract 1.2)

All three are added beside the old fields; no 1.1 field changes.

- `targets`: this month's `targets_vs_actuals` (target, actual, percent reached, expected by today, status per metric, and the note); null for connections that are not Admin or Superadmin.
- `forecast`: `pipeline_forecast` for this month and the next 2: weighted and open USD per month (null when a currency in that month has no rate, named in `missing_rates`), plus the counts of slipped deals and deals with no close date.
- `usd`: a USD equivalent of each currency total in `pipeline`, `cash` and `receivables`, using the rate of the month the period ends in, or the latest earlier month's rate (`rate_month` says which). A missing rate gives null and a note; a total that needs it is null too. A later month's rate is never used.

## Phase 2B data (PR 5, migration 0011)

Run `0011_planning.sql` in the Supabase SQL Editor after a backup and before
merging, then `0011_planning_check.sql` (every line should say ok). It adds:

| Addition | What it holds | Who keeps it | Where |
|---|---|---|---|
| `deals_all.expected_close_date` (date, optional) | When the deal should be paid | Whoever edits the deal | Deal form, "Expected Close Date"; changes are logged on the deal timeline as "Close date" |
| `stage_probabilities` | Win chance per stage: Quoted 20, Negotiated 50, Invoiced 90, Invoice Paid 100, Lost 0 (%) | Superadmin | Targets & rates page |
| `monthly_targets` | Month, metric (`revenue_usd`, `new_leads`, `conversions`), value | Superadmin | Targets & rates page |
| `fx_rates` | Month, currency, units of that currency per 1 USD (USD itself needs no row) | Superadmin, once a month | Targets & rates page |

All four are audited with the actor. API: `GET /api/planning` (anyone signed
in), `PUT /api/planning/targets`, `PUT /api/planning/fx-rates`,
`PUT /api/planning/stage-probabilities`, `DELETE /api/planning/targets/:id`,
`DELETE /api/planning/fx-rates/:id` (Superadmin only). `pipeline_forecast` and
`targets_vs_actuals` (PR 6) read them.

USD conversion rule (PR 6): an amount in a currency for a month is divided by
that month's `units_per_usd`; if that month has no rate, the latest earlier
month's rate is used and named in `rate_month`; with no rate at or before the
month the USD figure is null with a note. A later month's rate is never used.

Rollback (Supabase SQL Editor), if ever needed, then revert the PR:

```sql
begin;
drop table fx_rates, monthly_targets, stage_probabilities;
-- the view selects *, so re-create it without the column, with its soft-delete trigger
drop view deals;
alter table deals_all drop column expected_close_date;
create view deals with (security_invoker = true) as select * from deals_all where deleted_at is null;
revoke all on deals from anon, authenticated;
create trigger deals_soft_delete instead of delete on deals for each row execute function soft_delete_row('deals_all');
commit;
```

