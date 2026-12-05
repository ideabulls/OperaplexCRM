# Running OperaplexCRM on Vercel + Supabase

The app is the same Express server and single-page front end as Nexus CRM.
What changed underneath:

- Data lives in Supabase Postgres (`db/index.js`), not in `crm.db`.
- Logins are stored in the `session` table, so they survive restarts and
  work across Vercel's short-lived instances.
- On Vercel, `public/` is served as static files and every `/api/*` request
  runs the Express app through `api/index.js`.

## One-time setup

1. In Supabase SQL Editor, run `supabase/migrations/0002_sessions.sql`
   (after `0001_initial_schema.sql` and the data import, see `migration.md`).
2. In Vercel, import the GitHub repository `ideabulls/OperaplexCRM`
   (framework preset: Other; no build command).
3. In Vercel, Project Settings, Environment Variables, add:

   | Name | Value |
   | --- | --- |
   | `DATABASE_URL` | Supabase, Connect, "Transaction pooler" connection string (port 6543), with your database password filled in |
   | `SESSION_SECRET` | A long random string (at least 32 characters) |

4. Deploy. Log in with the same usernames and passwords as the old app.

## Running locally

```
npm install
DATABASE_URL=postgres://... SESSION_SECRET=anything npm start
```

Then open http://localhost:3001.

## What was checked

The old app (SQLite) and this version (Postgres) were run side by side on
the same data and sent the same 124 API calls: every read for five users
with different roles, plus creating, editing and deleting leads, owners,
actions, responses, deals, tasks, pool records (including CSV bulk import
and convert-to-lead) and users. Responses matched, apart from the moment
new rows were created and one fix: adding an action or response now
returns the new row's id where the old app returned 0.
