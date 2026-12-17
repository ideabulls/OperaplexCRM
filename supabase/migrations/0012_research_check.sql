-- Read-only check after 0012_research.sql. Every row should say ok = true.
select 'table research_notes exists' as check, to_regclass('public.research_notes') is not null as ok
union all
select 'append-only trigger in place',
  exists (select 1 from pg_trigger where tgname = 'append_only' and tgrelid = 'public.research_notes'::regclass)
union all
select 'audit trigger in place',
  exists (select 1 from pg_trigger where tgname = 'audit' and tgrelid = 'public.research_notes'::regclass)
union all
select 'row level security on',
  (select relrowsecurity from pg_class where oid = 'public.research_notes'::regclass);
