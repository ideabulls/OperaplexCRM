-- Login sessions for the Express app (connect-pg-simple's table).
-- Locked to the server like every other table.
create table if not exists "session" (
  "sid"    varchar primary key,
  "sess"   json not null,
  "expire" timestamp(6) not null
);
create index if not exists "session_expire_idx" on "session" ("expire");
alter table "session" enable row level security;
