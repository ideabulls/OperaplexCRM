# Imperium Research

An append-only research history on every Database Pool record, lead and deal.
It shows as the **Imperium Research** column on Database Pool, All Leads,
My Leads and Deals, as a "🔬 N research" chip on Pipeline cards, and as an
**Imperium Research** button in the lead and deal detail windows.

- Anyone signed in can read the history and add an entry.
- Entries are never changed or removed. The database itself refuses UPDATE and
  DELETE on `research_notes` (trigger `append_only`), so the full history stays.
- Research follows the contact: a lead also shows the research of the pool
  record it was converted from, and a deal shows its lead's (and that pool
  record's). Those entries are marked "from Database Pool record" / "from Lead
  record". Nothing is copied.
- Every new entry is written to `audit_log` with the actor.

## Set-up (once)

1. Back up (GitHub Actions, "Nightly database backup", Run workflow).
2. Supabase SQL Editor: run `supabase/migrations/0012_research.sql`.
3. Run `supabase/migrations/0012_research_check.sql`: every row should say `ok = true`.
4. Merge the pull request.

Rollback (only if nothing worth keeping has been added):
`drop table research_notes; drop function research_notes_append_only();`

## API (for Imperium)

Sign in first (`POST /api/auth/login`) and send the session cookie, as in the
pool-insert guide. `type` is `pool`, `lead` or `deal`; `id` is that record's id
(`GET /api/dbrecords`, `/api/leads`, `/api/deals` list them; `POST /api/dbrecords`
returns the new id).

| Call | Body | Answer |
| --- | --- | --- |
| `POST /api/research/:type/:id` | `{ "content": "...", "title": "optional", "source": "Imperium" }` | `{ ok, id, createdAt }` |
| `POST /api/research/bulk` | `{ "entries": [ { "type", "id", "content", "title", "source" }, ... ] }` (max 200) | `{ ok, inserted, failed, results: [ { index, ok, id | error } ] }` |
| `GET /api/research/:type/:id` | | `{ record: { type, id, name }, entries: [ ... newest first ] }` |
| `GET /api/research/summary` | | `{ pool: { id: { count, latestAt, latestTitle, preview } }, lead: {...}, deal: {...} }` |

### The `imperiumResearch` field on pool records

`POST /api/dbrecords`, `POST /api/dbrecords/bulk` (in each record) and
`PUT /api/dbrecords/:id` also accept `imperiumResearch`, either as plain text
or as `{ "content": "...", "title": "optional", "source": "optional" }`
(source defaults to `Imperium`). It is saved as a research entry on that
record; on an edit it is added as a new entry, never overwriting old ones.

- Single insert answers `{ ok, id, researchAdded }`; an invalid value answers 400 and nothing is saved.
- Bulk insert answers `{ ok, inserted, skipped, duplicates, duplicateNames, researchAdded, errors }`.
  A row with an invalid value is skipped and listed in `errors` as `{ index, name, error }`.
  Duplicates are skipped as before, research included: to add research to an
  existing record, use `POST /api/research/pool/:id` or `/api/research/bulk`.

Limits: content up to 200,000 characters (plain text; line breaks are kept),
title up to 200, source up to 100. A missing record answers 404; bad input 400
with a plain message.
