-- Phase 1.1 C: AI log retention (spec: 365 days). Run nightly by
-- .github/workflows/backup.yml, after that night's backup is saved.
-- Deletes only AI log rows older than 365 days and sign-in attempts older
-- than 30 days (Phase 1.1 B3); touches nothing else.
begin;
select set_config('operaplex.actor_source', 'system', true);
with
  r as (delete from ai_requests      where at < now() - interval '365 days' returning 1),
  a as (delete from ai_record_access where at < now() - interval '365 days' returning 1),
  e as (delete from ai_auth_events   where at < now() - interval '365 days' returning 1),
  t as (delete from auth_attempts    where at < now() - interval '30 days'  returning 1)
select (select count(*) from r) as ai_requests_deleted,
       (select count(*) from a) as ai_record_access_deleted,
       (select count(*) from e) as ai_auth_events_deleted,
       (select count(*) from t) as auth_attempts_deleted;
commit;
