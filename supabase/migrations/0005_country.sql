-- OperaplexCRM: country on leads and Database Pool records.
-- Run once in the Supabase SQL Editor BEFORE the country code goes live.
-- Adds a country column and fills it from the phone number; no other value
-- changes. Every filled row is written to audit_log (before and after).
--
-- How a country is chosen from the phone field:
--   starts with 0 (local), with 234, or no phone at all  -> Nigeria
--   starts with +XX or 00XX                              -> country of that code
--   number with no prefix                                -> a +XX later in the field, else Nigeria
-- Run 0005_country_dryrun.sql first to see the result without changing anything.

begin;

create table dial_codes (
  code    text primary key,
  country text not null
);
alter table dial_codes enable row level security;
insert into dial_codes (code, country) values
  ('1', 'United States'),
  ('7', 'Russia'),
  ('20', 'Egypt'),
  ('27', 'South Africa'),
  ('30', 'Greece'),
  ('31', 'Netherlands'),
  ('32', 'Belgium'),
  ('33', 'France'),
  ('34', 'Spain'),
  ('36', 'Hungary'),
  ('39', 'Italy'),
  ('40', 'Romania'),
  ('41', 'Switzerland'),
  ('43', 'Austria'),
  ('44', 'United Kingdom'),
  ('45', 'Denmark'),
  ('46', 'Sweden'),
  ('47', 'Norway'),
  ('48', 'Poland'),
  ('49', 'Germany'),
  ('51', 'Peru'),
  ('52', 'Mexico'),
  ('53', 'Cuba'),
  ('54', 'Argentina'),
  ('55', 'Brazil'),
  ('56', 'Chile'),
  ('57', 'Colombia'),
  ('58', 'Venezuela'),
  ('60', 'Malaysia'),
  ('61', 'Australia'),
  ('62', 'Indonesia'),
  ('63', 'Philippines'),
  ('64', 'New Zealand'),
  ('65', 'Singapore'),
  ('66', 'Thailand'),
  ('81', 'Japan'),
  ('82', 'South Korea'),
  ('84', 'Vietnam'),
  ('86', 'China'),
  ('90', 'Turkey'),
  ('91', 'India'),
  ('92', 'Pakistan'),
  ('93', 'Afghanistan'),
  ('94', 'Sri Lanka'),
  ('95', 'Myanmar'),
  ('98', 'Iran'),
  ('211', 'South Sudan'),
  ('212', 'Morocco'),
  ('213', 'Algeria'),
  ('216', 'Tunisia'),
  ('218', 'Libya'),
  ('220', 'Gambia'),
  ('221', 'Senegal'),
  ('222', 'Mauritania'),
  ('223', 'Mali'),
  ('224', 'Guinea'),
  ('225', 'Côte d''Ivoire'),
  ('226', 'Burkina Faso'),
  ('227', 'Niger'),
  ('228', 'Togo'),
  ('229', 'Benin'),
  ('230', 'Mauritius'),
  ('231', 'Liberia'),
  ('232', 'Sierra Leone'),
  ('233', 'Ghana'),
  ('234', 'Nigeria'),
  ('235', 'Chad'),
  ('236', 'Central African Republic'),
  ('237', 'Cameroon'),
  ('238', 'Cape Verde'),
  ('239', 'São Tomé and Príncipe'),
  ('240', 'Equatorial Guinea'),
  ('241', 'Gabon'),
  ('242', 'Congo'),
  ('243', 'DR Congo'),
  ('244', 'Angola'),
  ('245', 'Guinea-Bissau'),
  ('248', 'Seychelles'),
  ('249', 'Sudan'),
  ('250', 'Rwanda'),
  ('251', 'Ethiopia'),
  ('252', 'Somalia'),
  ('253', 'Djibouti'),
  ('254', 'Kenya'),
  ('255', 'Tanzania'),
  ('256', 'Uganda'),
  ('257', 'Burundi'),
  ('258', 'Mozambique'),
  ('260', 'Zambia'),
  ('261', 'Madagascar'),
  ('262', 'Réunion'),
  ('263', 'Zimbabwe'),
  ('264', 'Namibia'),
  ('265', 'Malawi'),
  ('266', 'Lesotho'),
  ('267', 'Botswana'),
  ('268', 'Eswatini'),
  ('269', 'Comoros'),
  ('290', 'Saint Helena'),
  ('291', 'Eritrea'),
  ('297', 'Aruba'),
  ('298', 'Faroe Islands'),
  ('299', 'Greenland'),
  ('350', 'Gibraltar'),
  ('351', 'Portugal'),
  ('352', 'Luxembourg'),
  ('353', 'Ireland'),
  ('354', 'Iceland'),
  ('355', 'Albania'),
  ('356', 'Malta'),
  ('357', 'Cyprus'),
  ('358', 'Finland'),
  ('359', 'Bulgaria'),
  ('370', 'Lithuania'),
  ('371', 'Latvia'),
  ('372', 'Estonia'),
  ('373', 'Moldova'),
  ('374', 'Armenia'),
  ('375', 'Belarus'),
  ('376', 'Andorra'),
  ('377', 'Monaco'),
  ('378', 'San Marino'),
  ('380', 'Ukraine'),
  ('381', 'Serbia'),
  ('382', 'Montenegro'),
  ('383', 'Kosovo'),
  ('385', 'Croatia'),
  ('386', 'Slovenia'),
  ('387', 'Bosnia and Herzegovina'),
  ('389', 'North Macedonia'),
  ('420', 'Czech Republic'),
  ('421', 'Slovakia'),
  ('423', 'Liechtenstein'),
  ('500', 'Falkland Islands'),
  ('501', 'Belize'),
  ('502', 'Guatemala'),
  ('503', 'El Salvador'),
  ('504', 'Honduras'),
  ('505', 'Nicaragua'),
  ('506', 'Costa Rica'),
  ('507', 'Panama'),
  ('509', 'Haiti'),
  ('590', 'Guadeloupe'),
  ('591', 'Bolivia'),
  ('592', 'Guyana'),
  ('593', 'Ecuador'),
  ('595', 'Paraguay'),
  ('597', 'Suriname'),
  ('598', 'Uruguay'),
  ('670', 'Timor-Leste'),
  ('673', 'Brunei'),
  ('674', 'Nauru'),
  ('675', 'Papua New Guinea'),
  ('676', 'Tonga'),
  ('677', 'Solomon Islands'),
  ('678', 'Vanuatu'),
  ('679', 'Fiji'),
  ('680', 'Palau'),
  ('685', 'Samoa'),
  ('686', 'Kiribati'),
  ('687', 'New Caledonia'),
  ('689', 'French Polynesia'),
  ('691', 'Micronesia'),
  ('692', 'Marshall Islands'),
  ('850', 'North Korea'),
  ('852', 'Hong Kong'),
  ('853', 'Macau'),
  ('855', 'Cambodia'),
  ('856', 'Laos'),
  ('880', 'Bangladesh'),
  ('886', 'Taiwan'),
  ('960', 'Maldives'),
  ('961', 'Lebanon'),
  ('962', 'Jordan'),
  ('963', 'Syria'),
  ('964', 'Iraq'),
  ('965', 'Kuwait'),
  ('966', 'Saudi Arabia'),
  ('967', 'Yemen'),
  ('968', 'Oman'),
  ('970', 'Palestine'),
  ('971', 'United Arab Emirates'),
  ('972', 'Israel'),
  ('973', 'Bahrain'),
  ('974', 'Qatar'),
  ('975', 'Bhutan'),
  ('976', 'Mongolia'),
  ('977', 'Nepal'),
  ('992', 'Tajikistan'),
  ('993', 'Turkmenistan'),
  ('994', 'Azerbaijan'),
  ('995', 'Georgia'),
  ('996', 'Kyrgyzstan'),
  ('998', 'Uzbekistan');

create function country_from_phone(p text) returns text
language plpgsql stable as $$
declare
  t text := substring(coalesce(p, '') from '[+0-9].*');  -- from the first + or digit
  d text;
  c text;
begin
  if t is null then return 'Nigeria'; end if;            -- no phone number
  if t ~ '^(\+|00)' then
    d := regexp_replace(t, '^(\+|00)', '');             -- +XX or 00XX
  elsif t ~ '^(0|234)' then
    return 'Nigeria';                                    -- local 0... or 234...
  else
    d := substring(t from '\+(.*)');                     -- no prefix: a +XX later in the field?
    if d is null then return 'Nigeria'; end if;
  end if;
  d := substring(regexp_replace(d, '[^0-9]', '', 'g') from '^[0-9]{1,4}');
  select country into c from dial_codes where d like code || '%' order by length(code) desc limit 1;
  return coalesce(c, '');
end $$;
revoke execute on function country_from_phone(text) from public, anon, authenticated;

alter table leads_all      add column country text not null default '';
alter table db_records_all add column country text not null default '';

update leads_all      set country = country_from_phone(phone) where country = '';
update db_records_all set country = country_from_phone(phone) where country = '';

-- The views show only rows that aren't hidden; re-create them so they include
-- the new column (select * is fixed when a view is made).
create or replace view leads      with (security_invoker = true) as select * from leads_all      where deleted_at is null;
create or replace view db_records with (security_invoker = true) as select * from db_records_all where deleted_at is null;
revoke all on leads, db_records from anon, authenticated;

create index leads_country_idx      on leads_all (country);
create index db_records_country_idx on db_records_all (country);

commit;

-- Result: how many records per country (hidden/deleted rows included).
select 'Leads' as list, country, count(*) as records from leads_all group by country
union all
select 'Database Pool', country, count(*) from db_records_all group by country
order by list desc, records desc, country;
