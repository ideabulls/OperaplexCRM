# Moving the SQLite data to Supabase

The live Nexus CRM keeps everything in one SQLite file, `crm.db`. These steps
copy it into Supabase Postgres without changing a single value, and prove it.

## What carries over

Every table, every row and every id, so links between rows stay correct.
Only types change: text dates become `timestamptz` in UTC (both date formats
the app writes are handled), `todos.due_date` becomes `date`, 0/1 flags become
booleans, and money becomes exact `numeric`. Id counters continue after the
highest id SQLite ever handed out, so deleted ids are never reused.

## Steps

1. Build the import files from a backup copy of `crm.db` (read only):

   ```
   npm install
   node scripts/migrate/build-import.js path/to/crm.db
   ```

   This writes `migration-out/data.sql`, `verify.sql` and `expected.txt`.
   `data.sql` holds customer data and password hashes and is git-ignored.
   The script stops without writing anything if a table, column or value
   is not one it knows how to carry over exactly.

2. In the Supabase SQL Editor, run `supabase/migrations/0001_initial_schema.sql`.
3. Run `migration-out/data.sql`. It is one transaction: all rows or none.
4. Run `migration-out/verify.sql`. Each table's `row_count` and `fingerprint`
   must equal `expected.txt`. The fingerprint is an md5 of every value in
   every row, so a single changed character shows up.

If any line differs, nothing is switched over: the old app keeps running.

## Security

Row level security is on for every table with no policies, so Supabase's
public keys cannot read anything (including `users.password`). Only the
server, using the service role key or the database connection, can.
