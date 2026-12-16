-- OperaplexCRM: DRY RUN of 0008_privacy.sql. Read-only: changes nothing.
-- Shows how many AI request log rows hold contact details that 0008 would
-- mask, and the masked result for the 20 most recent. It never shows the
-- unmasked text. Uses the same temporary helper functions as 0008.
create or replace function pg_temp.pii_mask(s text) returns text
language plpgsql immutable as $$
declare
  social constant text := '(?<![A-Za-z0-9_.@-])(?:https?://)?(?:www\.|m\.|mobile\.)?(?:linkedin\.com|x\.com|twitter\.com|facebook\.com|fb\.com|instagram\.com|tiktok\.com|wa\.me)(?![A-Za-z0-9-])(?:/[^][\s<>"''(){}]*)?';
  email  constant text := '(?<![A-Za-z0-9_.+-])([A-Za-z0-9_.+-])[A-Za-z0-9_.+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)';
  protect constant text :=
       '\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?'
    || '|\d{1,2}/\d{1,2}/\d{2,4}(?:,? \d{1,2}:\d{2}(?::\d{2})?)?'
    || '|\d{1,2}:\d{2}(?::\d{2})?'
    || '|(?:USD|NGN|EUR|GBP|INR|\$|₦|€|£) ?\d[\d,]*(?:\.\d+)?'
    || '|(?<![\d,.])\d{1,3}(?:,\d{3})+(?:\.\d+)?';
  phone  constant text := '(?<![A-Za-z0-9_])(?:\+|00)?\(?\d(?:[\s.()-]*\d){8,}';
  held text[] := '{}';
  m text;
  pos int;
  digits text;
  rep text;
  k text;
begin
  if s is null or s = '' then return s; end if;
  s := regexp_replace(s, social, '[social link hidden]', 'gi');
  s := regexp_replace(s, email, '\1***@\2', 'g');
  -- set aside dates, times and money
  pos := 1;
  loop
    pos := regexp_instr(s, protect, pos);
    exit when pos = 0;
    m := regexp_substr(s, protect, pos);
    held := held || m;
    k := chr(1) || translate((cardinality(held) - 1)::text, '0123456789', 'abcdefghij') || chr(1);
    s := overlay(s placing k from pos for length(m));
    pos := pos + length(k);
  end loop;
  -- phone and long numbers
  pos := 1;
  loop
    pos := regexp_instr(s, phone, pos);
    exit when pos = 0;
    m := regexp_substr(s, phone, pos);
    digits := regexp_replace(m, '\D', '', 'g');
    if length(digits) - (case when left(m, 2) = '00' then 2 else 0 end) >= 9 then
      rep := '*******' || right(digits, 3);
      s := overlay(s placing rep from pos for length(m));
      pos := pos + length(rep);
    else
      pos := pos + length(m);
    end if;
  end loop;
  -- put dates, times and money back
  for i in reverse cardinality(held)..1 loop
    s := replace(s, chr(1) || translate((i - 1)::text, '0123456789', 'abcdefghij') || chr(1), held[i]);
  end loop;
  return s;
end $$;

create or replace function pg_temp.pii_mask_json(v jsonb) returns jsonb
language sql immutable as $$
  select case jsonb_typeof(v)
    when 'string' then to_jsonb(pg_temp.pii_mask(v #>> '{}'))
    when 'object' then coalesce((select jsonb_object_agg(e.key, pg_temp.pii_mask_json(e.value)) from jsonb_each(v) e), '{}'::jsonb)
    when 'array'  then coalesce((select jsonb_agg(pg_temp.pii_mask_json(e.value) order by e.ord) from jsonb_array_elements(v) with ordinality e(value, ord)), '[]'::jsonb)
    else v end
$$;

select 'Log rows with arguments' as item, count(*)::text as value from ai_requests where arguments is not null
union all
select 'Log rows that 0008 would mask', count(*)::text from ai_requests
 where arguments is not null and arguments is distinct from pg_temp.pii_mask_json(arguments);

select id, at, tool, pg_temp.pii_mask_json(arguments) as arguments_after_0008
  from ai_requests
 where arguments is not null and arguments is distinct from pg_temp.pii_mask_json(arguments)
 order by at desc
 limit 20;
