-- Kør mod en tom testdatabase: psql -v ON_ERROR_STOP=1 -f helikopter12.test.sql  (aldrig mod produktion)
-- Flyvningerne går som ADS-B-svar gennem den heli_saml(), heli_gem_fly() og heli_klassificer(), der kører i drift.
\set QUIET on
set client_min_messages = warning;
\ir test/drift-heli.sql
\ir helikopter12.sql
\ir helikopter12.sql

-- Uret kan stilles: now() i funktionerne skiftes ud med test_nu(). Ellers er koden uændret.
create table ur (nu timestamptz); insert into ur values ('2026-12-28 12:00+01');
create function test_nu() returns timestamptz language sql stable as $$ select nu from public.ur $$;
do $$ declare r record; begin
  for r in select pg_get_functiondef(p.oid) d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^heli_' and p.prosrc ~ '\mnow\(\)' loop
    execute regexp_replace(r.d, '\mnow\(\)', 'test_nu()', 'g');
  end loop;
end $$;
insert into heli_kilder (navn, base_url) values ('adsb.lol', '');
insert into hospitaler values ('way/1', 'Aarhus Universitetshospital', 56.191, 10.170), ('way/2', 'Rigshospitalet', 55.6972, 12.5667), ('way/4', 'Kolding Sygehus', 55.496, 9.470), ('way/3', 'Brørup Sygehus', 55.482, 9.018);

create sequence nr;
-- Kør uret frem til minut m, minut for minut som i drift
create function til(m numeric) returns void language plpgsql as $$ declare maal timestamptz := timestamptz '2026-12-28 12:00+01' + m * interval '1 minute'; begin
  while (select nu from ur) < maal loop
    update ur set nu = least(nu + interval '1 minute', maal);
    perform heli_saml(); perform heli_klassificer();
  end loop;
end $$;
-- Helikopteren ses i minut m. Er der mere end 8 minutter mellem to positioner, regner heli_saml() signalet for tabt
create function ses(kald text, m numeric, lat float8, lon float8, ft int, kt numeric, kurs numeric) returns void language plpgsql as $$ declare r bigint := nextval('nr'); begin
  perform til(m);
  insert into net._http_response values (r, 200, jsonb_build_object('now', extract(epoch from test_nu()) * 1000, 'ac', jsonb_build_array(jsonb_build_object(
    'hex', 'hex' || kald, 'flight', kald, 'lat', lat, 'lon', lon, 'alt_baro', case when ft is null then '"ground"'::jsonb else to_jsonb(ft) end, 'gs', kt, 'track', kurs, 'seen', 0)))::text);
  update heli_kilder set req_id = r, sendt = test_nu();
  perform heli_saml(); perform heli_klassificer();
  if (select fejl from heli_kilder) is not null then raise exception 'heli_saml: %', (select fejl from heli_kilder); end if;
end $$;
create function push(tabt boolean default true) returns bigint language sql as $$
  select count(*) from net.kald k join heli_begivenheder b on b.id = (k.body->>'heli_landet')::bigint where b.anslaaet = tabt $$;
create function lettet() returns bigint language sql as $$ select count(*) from heli_begivenheder where type = 'lettet' $$;
create function nulstil() returns void language sql as $$ truncate heli_begivenheder, helikoptere, heli_spor, net.kald, net._http_response; update ur set nu = '2026-12-28 12:00+01' $$;

-- ---------- Position for position ----------
create table sag (navn text, kald text, lat float8, lon float8, kurs numeric, kt numeric, skal boolean);
insert into sag values
 ('DOC03 mod Skive 28/12',        'DOC03', 56.316, 9.229, 337, 95.5, true),
 ('DOC04 hjem fra Aarhus 28/12',  'DOC04', 56.420, 9.433, 299, 93.5, false),
 ('DOC03 tæt på og mod basen',    'DOC03', 55.80,  9.17,  190, 90,   false),
 ('Kurs ukendt',                  'DOC03', 56.316, 9.229, null, 95,  false),
 ('For langsom',                  'DOC03', 56.316, 9.229, 337, 50,   false),
 ('Ukendt helikopter',            'DOC09', 56.0,   9.0,   10,  100,  false),
 ('Mod Aarhus Universitetshospital', 'DOC03', 56.191, 10.105, 90, 100, false),
 ('Lige forbi Aarhus Universitetshospital', 'DOC03', 56.200, 10.180, 40, 100, false),
 ('Mod Brørup, ikke et akuthospital', 'DOC04', 55.51, 9.01, 179, 100, true),
 ('Mod Rigshospitalet',           'DOC02', 55.724, 12.567, 180, 100, false);
-- Steder: alle på vej væk fra den base, der ligger længst væk
insert into sag select navn, 'DOC02', lat, lon, case when lon < 11.8 then 270 else 90 end, 100, skal from (values
  ('Skagen', 57.72, 10.58, true), ('Læsø', 57.27, 11.00, true), ('Anholt', 56.71, 11.55, true), ('Helsingør', 56.035, 12.60, true), ('Gilleleje', 56.12, 12.31, true),
  ('Dragør', 55.59, 12.67, true), ('Møns Klint', 54.965, 12.55, true), ('Gedser', 54.57, 11.93, true), ('Rødbyhavn', 54.655, 11.35, true), ('Bagenkop', 54.75, 10.67, true),
  ('Langeland syd', 54.73, 10.694, true), ('Vestlolland', 54.75, 10.98, true), ('Marstal', 54.85, 10.51, true), ('Ærø syd', 54.82, 10.428, true), ('Kegnæs', 54.85, 9.95, true), ('Kollund', 54.846, 9.46, true),
  ('Kruså', 54.850, 9.402, true), ('Padborg', 54.822, 9.358, true), ('Tønder', 54.935, 8.865, true), ('Højer', 54.96, 8.69, true), ('Rømø', 55.10, 8.54, true), ('Rudbøl', 54.897, 8.755, true), ('Neukirchen', 54.867, 8.73, false),
  ('Rønne', 55.10, 14.71, true), ('Christiansø', 55.32, 15.19, true), ('Thyborøn', 56.70, 8.21, true),
  ('Göteborg', 57.70, 11.95, false), ('Göteborgs skærgård', 57.71, 11.65, false), ('Kungsbacka', 57.49, 12.08, false), ('Varberg', 57.11, 12.25, false), ('Falkenberg', 56.90, 12.49, false),
  ('Kullen', 56.30, 12.45, false), ('Helsingborg', 56.05, 12.70, false), ('Landskrona', 55.87, 12.83, false), ('Ven', 55.91, 12.70, false), ('Malmø', 55.60, 13.00, false), ('Ystad', 55.43, 13.82, false),
  ('Simrishamn', 55.55, 14.35, false), ('Flensborg', 54.79, 9.43, false), ('Harrislee', 54.806, 9.385, false), ('Wassersleben', 54.822, 9.425, false), ('Glücksburg', 54.825, 9.55, false),
  ('Holnis', 54.868, 9.59, false), ('Kappeln', 54.66, 9.93, false), ('Gelting', 54.75, 9.90, false), ('Niebüll', 54.79, 8.83, false), ('Süderlügum', 54.873, 8.91, false), ('Sylt', 54.91, 8.32, false),
  ('Fehmarn', 54.45, 11.20, false)) v(navn, lat, lon, skal);
do $$ declare s sag; b heli_begivenheder; fik boolean; begin
  for s in select * from sag loop
    perform nulstil();
    insert into heli_begivenheder (hex, kaldesignal, type, tid, lat, lon, anslaaet, kilde) values ('x', s.kald, 'landet', test_nu(), s.lat, s.lon, true, 'anslået') returning * into b;
    perform heli_saet_mod(b.id, s.kurs, s.kt, 1000);
    perform heli_klassificer();
    if (push() = 1) is distinct from s.skal then raise exception 'FEJL «%»: push=%', s.navn, push(); end if;
    if s.navn = 'DOC03 mod Skive 28/12' then assert (select mod_retning = 'nordvest' and mod_kurs = 337 and signal_tabt from heli_begivenheder), 'retning'; end if;
  end loop;
end $$;

-- ---------- Hele flyvninger ----------
do $$ begin
  -- 28/12: DOC03 letter fra Billund og forsvinder ved Karup på vej mod Skive. Præcis én push
  perform nulstil();
  perform ses('DOC03', 1, 55.75, 9.15, 800, 90, 0); perform ses('DOC03', 8, 56.05, 9.20, 1500, 95, 5); perform ses('DOC03', 15, 56.316, 9.229, 1775, 95, 337);
  perform til(40); assert push() = 1 and lettet() = 1, 'Skive 28/12';

  -- Signalet er væk i 9 min og kommer igen: samme flyvning. Også når det nye tab kommer inden for 15 min
  perform nulstil();
  perform ses('DOC03', 1, 55.75, 9.15, 800, 90, 0); perform ses('DOC03', 5, 56.20, 9.23, 1500, 95, 337);
  perform ses('DOC03', 14, 56.30, 9.20, 1500, 95, 337); perform til(30);
  assert push() = 1 and lettet() = 1, 'hul på 9 min';
  assert (select count(*) from heli_begivenheder where type = 'landet') = 2, 'det sidste tab gemmes også';
  perform ses('DOC03', 31, 56.35, 9.15, 1500, 95, 337); perform til(45);
  assert push() = 1 and lettet() = 1, 'andet hul på samme flyvning';

  -- Langsom, men i 1.500 fods højde efter hullet: ikke en ny start
  perform nulstil();
  perform ses('DOC03', 5, 56.20, 9.23, 1500, 95, 337); perform ses('DOC03', 14, 56.25, 9.20, 1500, 45, 337); perform ses('DOC03', 15, 56.26, 9.20, 1500, 35, 337);
  perform ses('DOC03', 16, 56.28, 9.20, 1500, 95, 337); perform til(40);
  assert push() = 1 and lettet() = 1, 'langsom i højden';

  -- Væk i 99, 50 og 35 min og set igen i fart: nyt udkald, ny push
  perform nulstil();
  perform ses('DOC03', 1, 55.75, 9.15, 800, 90, 0); perform ses('DOC03', 8, 56.05, 9.20, 1500, 95, 5); perform ses('DOC03', 15, 56.316, 9.229, 1775, 95, 337);
  perform ses('DOC03', 114, 56.35, 9.30, 1500, 100, 40); perform til(130); assert push() = 2 and lettet() = 2, '99 min væk';
  perform ses('DOC03', 164, 56.10, 9.60, 1500, 100, 40); perform til(180); assert push() = 3 and lettet() = 3, '50 min væk';
  perform ses('DOC03', 199, 56.05, 9.70, 1500, 100, 20); perform til(220); assert push() = 4 and lettet() = 4, '35 min væk';

  -- Én eneste position på hver tur
  perform nulstil();
  perform ses('DOC03', 1, 56.316, 9.229, 1500, 95, 337); perform ses('DOC03', 60, 56.10, 9.60, 1500, 100, 40); perform til(80);
  assert push() = 2, 'kun ét punkt pr. tur';

  -- Landet målt på basen efter 54 min, nyt udkald tabt efter 85 min
  perform nulstil();
  perform ses('DOC03', 1, 55.80, 9.15, 800, 90, 0); perform ses('DOC03', 5, 56.00, 9.20, 1500, 95, 10);
  perform ses('DOC03', 53, 55.90, 9.20, 1500, 95, 190); perform ses('DOC03', 59, 55.7403, 9.1518, null, 0, 0);
  perform ses('DOC03', 85, 55.80, 9.20, 1200, 90, 20); perform ses('DOC03', 90, 56.00, 9.30, 1500, 95, 20); perform til(110);
  assert push() = 2, 'nyt udkald efter basen';

  -- Hjemturen forsvinder ved basen (anslået base), nyt udkald 20 min efter
  perform nulstil();
  perform ses('DOC03', 5, 56.00, 9.20, 1500, 95, 10); perform til(14); perform ses('DOC03', 15, 55.95, 9.18, 1500, 95, 182); perform ses('DOC03', 20, 55.85, 9.16, 1500, 95, 182); perform ses('DOC03', 21, 55.80, 9.155, 900, 90, 182);
  perform til(35); assert push() = 1 and exists (select 1 from heli_begivenheder where mod_base is not null), 'hjemtur giver ingen push';
  perform ses('DOC03', 41, 55.90, 9.25, 1500, 95, 20); perform til(60);
  assert push() = 2, 'nyt udkald kort efter basen';

  -- Målt landing på et skadested: push for landingen, men ikke for signaltab på vej mod hospitalet
  perform nulstil();
  perform ses('DOC03', 1, 55.80, 9.15, 800, 90, 0); perform ses('DOC03', 7, 55.95, 9.40, 1000, 90, 40); perform ses('DOC03', 12, 56.00, 9.50, 100, 5, 40);
  assert push(false) = 1, 'målt landing giver push';
  perform ses('DOC03', 35, 56.01, 9.52, 900, 80, 60); perform ses('DOC03', 38, 56.05, 9.70, 1500, 110, 70); perform til(55);
  assert push() = 0, 'turen fra skadestedet';
  perform ses('DOC03', 100, 56.10, 9.40, 1500, 100, 330); perform til(115);
  assert push() = 1, 'næste udkald efter skadestedet';

  -- Signalet hopper på vej fra skadested til hospital: landingen på hospitalet gemmes med push og patienten fra skadestedet
  perform nulstil();
  insert into haendelser (id, titel, oprettet, lat, lon) values ('00000000-0000-0000-0000-000000000001', 'Ulykke', test_nu(), 56.10, 9.90);
  perform ses('DOC03', 1, 55.80, 9.50, 1500, 90, 30); perform ses('DOC03', 7, 56.05, 9.80, 1000, 90, 40); perform ses('DOC03', 12, 56.10, 9.90, 100, 5, 40);
  perform ses('DOC03', 16, 56.10, 9.90, 100, 0, 40); perform ses('DOC03', 22, 56.11, 9.92, 900, 80, 60); perform ses('DOC03', 24, 56.13, 9.98, 1500, 110, 60);
  perform ses('DOC03', 33, 56.185, 10.15, 1200, 100, 60); perform ses('DOC03', 34, 56.191, 10.170, null, 0, 60);
  assert (select sted_type = 'hospital' and hospital like 'Aarhus%' and fra_begivenhed = (select id from heli_begivenheder where sted_type = 'felt' and not anslaaet)
            from heli_begivenheder where type = 'landet' order by tid desc limit 1), 'hospital efter kort signaltab';
  assert push(false) = 2 and push() = 0 and (select tekst like '%fløj patienten%' from haendelser), 'push og linje om patienten';
  truncate haendelser;

  -- Landet på mark tidligere, men på basen siden: nu er tabet på næste tur det bedste skadested, og hospitalet giver push
  perform nulstil();
  insert into heli_begivenheder (hex, kaldesignal, type, tid, lat, lon, anslaaet, sted_type, behandlet, sidst_kt) values
   ('h', 'DOC03', 'landet', test_nu() - interval '150 minutes', 56.0, 9.5, false, 'felt', true, null), ('h', 'DOC03', 'landet', test_nu() - interval '120 minutes', 55.74, 9.15, false, 'base', true, null),
   ('h', 'DOC03', 'landet', test_nu() - interval '45 minutes', 56.1, 9.9, true, 'felt', true, 120), ('h', 'DOC03', 'landet', test_nu(), 56.191, 10.170, false, null, false, null);
  perform heli_klassificer();
  assert push(false) = 1 and (select f.anslaaet from heli_begivenheder b join heli_begivenheder f on f.id = b.fra_begivenhed), 'base imellem';

  -- Tabt på vej ud, set igen og målt landet på mark 12 min efter: stedet er nu kendt, så landingen gemmes med push
  perform nulstil();
  perform ses('DOC03', 5, 56.20, 9.23, 1500, 95, 337); perform ses('DOC03', 14, 56.30, 9.18, 900, 80, 337); perform ses('DOC03', 17, 56.33, 9.16, null, 0, 337);
  assert push() = 1 and push(false) = 1, 'målt landing kort efter tab';

  -- Første position efter et tab er en langsom indflyvning. Samme hvis helikopteren ikke er set før
  perform nulstil();
  perform ses('DOC03', 5, 56.20, 9.23, 1500, 95, 337); perform ses('DOC03', 25, 56.30, 9.18, 500, 35, 337); perform ses('DOC03', 26, 56.30, 9.18, null, 0, 337);
  assert push(false) = 1, 'langsom indflyvning efter tab';
  perform nulstil(); perform ses('DOC03', 25, 56.30, 9.18, 500, 35, 337); perform ses('DOC03', 26, 56.30, 9.18, null, 0, 337); perform ses('DOC03', 27, 56.30, 9.18, null, 0, 337);
  assert push(false) = 1, 'langsom indflyvning uden forhistorie';

  -- Lige lettet fra basen mod en by med hospital: et udkald. Kommer den samme vej med en patient, er det en indflyvning
  perform nulstil();
  perform ses('DOC03', 1, 55.74, 9.16, 600, 70, 143); perform ses('DOC03', 4, 55.58, 9.38, 1200, 130, 143); perform til(20);
  assert push() = 1, 'udkald mod hospitalsby';
  perform nulstil();
  perform ses('DOC03', 1, 55.74, 9.16, 600, 70, 143); perform ses('DOC03', 6, 55.65, 9.25, 100, 5, 143); perform ses('DOC03', 13, 55.65, 9.25, 100, 0, 143);
  perform ses('DOC03', 20, 55.65, 9.26, 600, 70, 143); perform ses('DOC03', 23, 55.58, 9.38, 1200, 130, 143); perform til(40);
  assert push() = 0, 'indflyvning med patient';

  -- Samme udkald, men først set 13 km fra basen: stadig et udkald
  perform nulstil();
  perform ses('DOC03', 1, 55.66, 9.29, 1200, 130, 143); perform ses('DOC03', 3, 55.58, 9.38, 1200, 130, 143); perform til(20);
  assert push() = 1, 'udkald først set langt fra basen';

  -- Tabt på vej hjem 22 km fra basen og set igen på et nyt udkald 27 min efter
  perform nulstil();
  perform ses('DOC03', 1, 56.00, 9.20, 1500, 95, 10); perform til(12); perform ses('DOC03', 13, 55.94, 9.18, 1500, 110, 184); perform til(30);
  perform ses('DOC03', 40, 55.90, 9.30, 1500, 110, 30); perform til(55);
  assert push() = 2, 'nyt udkald 27 min efter hjemtur';

  -- Forsvundet ved et hospital (anslået landing) og nyt udkald derfra 22 min efter
  perform nulstil();
  perform ses('DOC03', 1, 55.80, 9.30, 1500, 100, 30); perform ses('DOC03', 6, 56.00, 9.70, 1500, 110, 40); perform ses('DOC03', 15, 56.10, 9.95, 1500, 110, 50);
  perform ses('DOC03', 21, 56.191, 10.169, 800, 60, 60); perform til(35);
  assert (select count(*) from heli_begivenheder where signal_tabt) = 1 and exists (select 1 from heli_begivenheder where anslaaet and sted_type = 'hospital'), 'anslået hospital';
  perform ses('DOC03', 43, 56.25, 10.12, 1200, 110, 340); perform ses('DOC03', 47, 56.36, 10.05, 1200, 110, 340); perform til(65);
  assert (select count(*) from heli_begivenheder where signal_tabt) = 2, 'nyt udkald fra hospital';

  -- Tabt på vej ud, og først set igen på jorden ved skadestedet: stedet er kendt, så landingen gemmes én gang med push
  perform nulstil();
  perform ses('DOC03', 5, 56.20, 9.23, 1500, 95, 337); perform ses('DOC03', 22, 56.33, 9.16, null, 0, 337); perform ses('DOC03', 23, 56.33, 9.16, null, 0, 337);
  assert push() = 1 and push(false) = 1, 'set igen på jorden';
  -- Tabt højt oppe og set på jorden længe efter: tidspunktet er ukendt, så der meldes ikke en landing
  perform nulstil();
  perform ses('DOC03', 5, 56.20, 9.23, 2500, 120, 337); perform ses('DOC03', 70, 56.33, 9.16, null, 0, 337);
  assert push(false) = 0, 'på jorden længe efter';

  -- Langsom start efter et signaltab gemmes som ny start
  perform nulstil();
  perform ses('DOC03', 5, 56.20, 9.23, 1500, 95, 337); perform til(20);
  perform ses('DOC03', 21, 56.25, 9.20, 200, 35, 0); perform ses('DOC03', 22, 56.26, 9.20, 400, 55, 0); perform ses('DOC03', 23, 56.28, 9.20, 900, 90, 337); perform til(40);
  assert lettet() = 2 and push() = 2, 'langsom start';

  -- Over 2.000 ft gemmes intet tab, og et gammelt tab giver ikke push
  perform nulstil(); perform ses('DOC03', 5, 56.20, 9.23, 2500, 120, 337); perform til(60); assert push() = 0, 'højt oppe';
  perform nulstil();
  insert into heli_begivenheder (hex, kaldesignal, type, tid, lat, lon, anslaaet, kilde, mod_kurs, sidst_kt) values ('g', 'DOC03', 'landet', test_nu() - interval '25 minutes', 56.316, 9.229, true, 'anslået', 337, 95);
  perform heli_klassificer(); assert push() = 0 and not (select signal_tabt from heli_begivenheder), 'gammelt tab spærrer ikke';

  -- Det første tab venter stadig på stednavn og klassificeres sidst: stadig én push
  perform nulstil();
  insert into heli_begivenheder (hex, kaldesignal, type, tid, lat, lon, anslaaet, kilde, mod_kurs, sidst_kt, sted_req) values
   ('o', 'DOC03', 'landet', test_nu() - interval '9 minutes', 56.316, 9.229, true, 'anslået', 337, 95, 1), ('o', 'DOC03', 'landet', test_nu(), 56.33, 9.22, true, 'anslået', 337, 95, null);
  perform heli_klassificer(); update heli_begivenheder set sted_req = null; perform heli_klassificer();
  assert push() = 1, 'omvendt rækkefølge';
end $$;

-- ---------- Filen stopper, hvis funktionerne er ændret af andre ----------
do $$ begin
  assert pg_get_functiondef('heli_saml()'::regprocedure) like '%pg_advisory_xact_lock%', 'lås';
  assert not has_function_privilege('anon', 'heli_begivenhed(text,text,text,text,timestamptz,float8,float8,boolean,text)', 'execute'), 'anon må ikke melde landinger';
  assert not has_function_privilege('authenticated', 'heli_vaek_fra_base(heli_begivenheder)', 'execute'), 'adgang';
end $$;
create or replace function heli_vaek_fra_base(b heli_begivenheder) returns boolean language sql stable set search_path = public as $$ select false $$;
\ir helikopter12.sql
do $$ begin assert (select prosrc like '%15.86%' from pg_proc where proname = 'heli_vaek_fra_base'), 'slået til igen'; end $$;
\echo 'OK: alle test bestået'
