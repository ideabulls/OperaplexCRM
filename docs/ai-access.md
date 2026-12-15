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
(`tests/snapshots/ceo-brief-2026-12-15.json`) changes only when Phase 2
tuning of the brief is approved.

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
