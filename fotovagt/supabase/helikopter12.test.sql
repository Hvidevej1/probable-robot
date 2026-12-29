-- Kør mod en tom testdatabase: psql -v ON_ERROR_STOP=1 -f helikopter12.test.sql  (aldrig mod produktion)
\set QUIET on
create role anon; create role authenticated;
create schema net; create table net.kald (body jsonb);
create function net.http_post(url text, body jsonb, headers jsonb) returns bigint language sql as $$ insert into net.kald values (body); select 1::bigint $$;
create function intern_headers() returns jsonb language sql as $$ select '{}'::jsonb $$;
create table heli_begivenheder (id bigserial primary key, hex text, kaldesignal text, reg text, type text default 'landet', tid timestamptz default now(), lat float8, lon float8,
  anslaaet boolean default true, sted text default 'Testvej', sted_req bigint, haendelse_id uuid, kilde text default 'anslået', push_sendt boolean default false, sted_type text, hospital text,
  fra_begivenhed bigint, behandlet boolean default false, mod_by text, mod_km numeric, mod_retning text, mod_lat float8, mod_lon float8, sidst_kt numeric, sidst_ft int, mod_base text);
create table heli_baser (id serial, navn text, lat float8, lon float8, radius_km numeric default 2, kilde text, adresse text, hjem_doc text, aktiv boolean default true);
create table hospitaler (id text, navn text, lat float8, lon float8);
create table helikoptere (hex text, kaldesignal text, reg text, luft boolean, set timestamptz);
create table haendelser (id uuid, tekst text);
create function skriv_log(uuid, text) returns void language sql as $$ select $$;
create function heli_afstand(a_lat float8, a_lon float8, b_lat float8, b_lon float8) returns float8 language sql immutable as $$
  select sqrt(power((a_lat - b_lat) * 111.2, 2) + power((a_lon - b_lon) * 111.2 * cos(radians(a_lat)), 2)) $$;
create function heli_kompas(g numeric) returns text language sql immutable as $$ select (array['nord','nordøst','øst','sydøst','syd','sydvest','vest','nordvest'])[(round(((g % 360) + 360) % 360 / 45)::int % 8) + 1] $$;
create function heli_hjemmebase(p_kald text, p_reg text default null) returns table (navn text, adresse text, lat float8, lon float8, hjem_doc text) language sql stable as $$
  select navn, adresse, lat, lon, hjem_doc from heli_baser where aktiv and hjem_doc = p_kald limit 1 $$;
create function heli_saml() returns int language plpgsql as $$
declare n int := 0;
begin
  return n;
end $$;
insert into heli_baser (navn, lat, lon, hjem_doc) values
 ('Base Billund', 55.7403, 9.1518, 'DOC03'),
 ('Base Skive', 56.5573, 8.9758, 'DOC04'),
 ('Base Niebüll', 54.7943, 8.845, 'CHXE5'),
 ('Base Ringsted', 55.442, 11.790, 'DOC02'),
 ('Base Rønne', 55.063, 14.760, 'DOC05'),
 ('Base Sønderborg', 54.964, 9.792, 'DOC06');
insert into hospitaler values
 ('way/1', 'Aarhus Universitetshospital', 56.191, 10.17),
 ('way/2', 'Rigshospitalet', 55.6972, 12.5667);
\ir helikopter9.sql
\ir helikopter12.sql
\ir helikopter12.sql

create table sag (navn text, kald text, lat float8, lon float8, kurs numeric, kt numeric, skal boolean);
insert into sag values
 ('DOC03 mod Skive 28/12',        'DOC03', 56.316, 9.229, 337, 95.5, true),
 ('DOC04 hjem fra Aarhus 28/12',  'DOC04', 56.420, 9.433, 299, 93.5, false),
 ('DOC03 tæt på og mod basen',    'DOC03', 55.80,  9.17,  190, 90,   false),
 ('Kurs ukendt',                  'DOC03', 56.316, 9.229, null, 95,  false),
 ('CHXE5 i Tyskland',             'CHXE5', 54.48,  9.05,  150, 110,  false),
 ('Ukendt helikopter',            'DOC09', 56.0,   9.0,   10,  100,  false),
 ('Landet på hospital',           'DOC03', 56.191, 10.17, 60,  80,   false),
 ('DOC03 mod Aarhus Universitetshospital', 'DOC03', 56.191, 10.105, 90, 100, false),
 ('DOC02 mod Rigshospitalet',     'DOC02', 55.724, 12.567, 180, 100, false),
 ('Göteborg',                     'DOC03', 57.70,  11.95,  20,  110,  false),
 ('Helsingborg',                  'DOC02', 56.05,  12.70,  10,  100,  false),
 ('Flensborg',                    'DOC06', 54.79,  9.43,  180, 100,  false),
 ('Bornholm',                     'DOC05', 55.120, 14.910, 40,  100,  true),
 ('Sønderjylland',                'DOC06', 55.050, 9.300,  350, 100,  true);
insert into heli_begivenheder (hex, kaldesignal, lat, lon) select navn, kald, lat, lon from sag;
select heli_saet_mod(b.id, s.kurs, s.kt, 1000) from heli_begivenheder b join sag s on s.navn = b.hex \g /dev/null
select heli_klassificer() \g /dev/null
do $$ declare r record; begin
  for r in select s.navn, s.skal, exists (select 1 from net.kald k where (k.body->>'heli_landet')::bigint = b.id) fik from sag s join heli_begivenheder b on b.hex = s.navn loop
    if r.skal is distinct from r.fik then raise exception 'FEJL «%»: push=%', r.navn, r.fik; end if;
  end loop;
  assert (select mod_retning = 'nordvest' and mod_kurs = 337 from heli_begivenheder where hex like '%Skive 28/12'), 'retning';
  assert (select count(*) from net.kald) = 3, 'antal push';
  assert pg_get_functiondef('heli_saml()'::regprocedure) like '%pg_advisory_xact_lock%', 'lås';
  -- En rigtigt målt landing giver stadig push
  insert into heli_begivenheder (hex, kaldesignal, lat, lon, anslaaet, kilde) values ('x', 'DOC03', 56.0, 9.0, false, 'adsb.lol');
  perform heli_klassificer();
  assert (select count(*) from net.kald) = 4, 'målt landing';
end $$;

-- Samme flyvning: signalet kommer og går. Kun første "signal tabt" giver push.
insert into heli_begivenheder (hex, kaldesignal, lat, lon, tid) values
 ('tabt1', 'DOC03', 56.316, 9.229, now() - interval '8 minutes'),
 ('tabt2', 'DOC03', 56.330, 9.220, now() - interval '3 minutes');
select heli_saet_mod(id, 337, 95, 1000) from heli_begivenheder where hex in ('tabt1', 'tabt2') \g /dev/null
select heli_klassificer() \g /dev/null
do $$ begin
  assert (select count(*) from net.kald k join heli_begivenheder b on b.id = (k.body->>'heli_landet')::bigint where b.hex in ('tabt1', 'tabt2')) = 1,
    'højst én signal tabt pr. flyvning';
end $$;
\echo 'OK: alle test bestået'
