-- Fotovagt 15.85, rettet i 15.86: push, når en lægehelikopters signal forsvinder på vej VÆK fra dens hjemmebase.
-- Baggrund: 28/12-2026 forsvandt DOC03 kl. 21.49 ved Karup i 1.775 ft på vej mod knivstikkeriet i Skive.
-- Anslåede landinger på mark/vej gav aldrig push, så ingen fik besked.
--
-- Reglen: højst én "signal tabt" pr. flyvning, men altid en ny for et nyt udkald.
--  * En ny flyvning begynder ved en "lettet", en målt landing, eller når helikopteren har været ved en base eller et hospital.
--  * Kommer signalet igen i fart eller højde inden for 30 minutter, er det samme flyvning, og der gemmes ingen "lettet".
--    Efter mere end 30 minutter regnes det for en ny flyvning.
--  * Ingen push uden for Danmark, mod et akuthospital forude eller på turen fra et målt skadested.
-- Teksten findes allerede i push-funktionen: "📡 DOC03: signal tabt ved … på vej mod nordvest; landingsstedet kendes ikke".
-- Der gættes ikke på en by (jf. 15.64).
-- Kør efter helikopter11.sql. Kan køres flere gange, men er alarmen slået fra, slås den til igen. Køres helikopter8.sql eller helikopter9.sql igen, skal denne køres bagefter. Slå alarmen fra: se nederst.

begin;

alter table heli_begivenheder add column if not exists mod_kurs numeric;
alter table heli_begivenheder add column if not exists signal_tabt boolean not null default false;   -- gav push som "signal tabt"

-- heli_begivenhed, heli_gem_fly og heli_vaek_fra_base skrives helt om herunder. Er de ændret af andre siden 29/12-2026, stoppes der, så intet går tabt.
do $do$ declare r record; begin
  for r in select p.oid::regprocedure navn, p.prosrc from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname in ('heli_begivenhed', 'heli_gem_fly', 'heli_vaek_fra_base') loop
    if md5(r.prosrc) not in ('7fdcf04c79ccce9353192700580d242e', '1029b584b10d788de56752b2ad7bdaab', '3a62e282440b79f72ea6d8ef50a2b5e5')   -- i drift 29/12-2026
       and position('Fotovagt 15.86' in r.prosrc) = 0 and r.prosrc !~ '^\s*select false\s*$' then   -- "select false": alarmen er slået fra
      raise exception '% er ændret siden 29/12-2026 – intet er ændret. Flet ændringen ind i helikopter12.sql først', r.navn;
    end if;
  end loop;
  if to_regprocedure('public.heli_begivenhed(text,text,text,text,timestamptz,double precision,double precision,boolean,text)') is null
     or to_regprocedure('public.heli_gem_fly(jsonb,timestamptz,text)') is null then
    raise exception 'heli_begivenhed eller heli_gem_fly har ikke de ventede parametre – intet er ændret';
  end if;
end $do$;

-- ---------- Hvor er helikopteren? ----------

-- Grov ramme om Danmark med farvande (længde, bredde). Grænsen til Tyskland og Øresund er tegnet på ca. 1-2 km.
create or replace function heli_i_danmark(p_lat float8, p_lon float8) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(polygon '((7.8,55.07),(8.42,55.07),(8.50,55.00),(8.55,54.94),(8.63,54.90),(8.70,54.892),(8.76,54.888),(8.85,54.891),(8.98,54.888),(9.10,54.868),(9.20,54.845),(9.30,54.811),(9.36,54.811),(9.39,54.821),(9.415,54.833),(9.44,54.842),(9.50,54.852),(9.55,54.866),(9.585,54.886),(9.61,54.886),(9.63,54.858),(9.75,54.83),(9.95,54.80),(10.20,54.76),(10.45,54.74),(10.70,54.67),(11.00,54.62),(11.35,54.60),(11.60,54.53),(11.95,54.50),(12.30,54.65),(12.62,54.95),(12.75,55.25),(12.72,55.45),(12.85,55.55),(12.83,55.70),(12.70,55.80),(12.63,55.88),(12.62,55.98),(12.65,56.04),(12.60,56.09),(12.35,56.18),(12.10,56.35),(11.90,56.60),(11.85,56.90),(11.45,57.30),(11.25,57.55),(10.95,57.90),(7.8,57.90))'
         @> point(p_lon, p_lat)
      or box '((15.35,55.45),(14.55,54.85))' @> point(p_lon, p_lat), false)   -- Bornholm og Christiansø
$$;

-- Forskel i grader (0-180) mellem kursen og retningen til et punkt
create or replace function heli_kursafvigelse(p_lat float8, p_lon float8, til_lat float8, til_lon float8, p_kurs numeric) returns numeric
language sql immutable set search_path = public as $$
  select abs((((degrees(atan2((til_lon - p_lon) * cos(radians(p_lat)), til_lat - p_lat))::numeric - p_kurs) + 540) % 360) - 180)
$$;

-- ---------- Skal "signal tabt" give push? ----------

-- Kan der være en patient med? Ja, når helikopteren har været nede (målt eller anslået) uden for base og hospital
-- de seneste 2 timer og ikke har været ved en base eller et hospital siden. Ellers er den på vej ud til et udkald.
create or replace function heli_maaske_patient(b heli_begivenheder) returns boolean
language sql stable set search_path = public as $$
  select coalesce((
    select e.sted_type = 'felt' from heli_begivenheder e
     where e.type = 'landet' and e.sted_type is not null and coalesce(e.kaldesignal, e.reg) = coalesce(b.kaldesignal, b.reg) and e.id <> b.id
       and e.tid < b.tid and e.tid > b.tid - interval '2 hours'
     order by e.tid desc limit 1), false)
$$;

-- Ser kun på selve positionen: i Danmark, i fart, væk fra hjemmebasen og ikke på vej mod et hospital
create or replace function heli_signal_tabt_kandidat(b heli_begivenheder) returns boolean
language sql stable set search_path = public as $$
  select b.anslaaet and b.mod_base is null and b.mod_kurs is not null and coalesce(b.sidst_kt, 0) >= 60
    and heli_i_danmark(b.lat, b.lon)
    and coalesce((select heli_afstand(b.lat, b.lon, h.lat, h.lon) > 5 and heli_kursafvigelse(b.lat, b.lon, h.lat, h.lon, b.mod_kurs) > 45
                    from heli_hjemmebase(b.kaldesignal, b.reg) h limit 1), false)
    -- Hospital forude: under 15 km og højst 25 grader fra kursen, eller helt tæt på (2 km). Så er det en almindelig indflyvning.
    -- Kan der ikke være en patient med, er den på vej ud, og så tæller kun et hospital under 5 km forude.
    -- Private klinikker, genoptræning og akuthuse tæller ikke, for dertil flyves ikke med patienter
    and not exists (
      select 1 from hospitaler hp
       where hp.navn !~* 'privathospital|psykiatri|hospice|tandlæge|plejehjem|aleris|capio|veneklinik|brørup|rehabilitering|maritime|akuthus|sundhedshus|sundhedscenter|lægehus'
         and (heli_afstand(b.lat, b.lon, hp.lat, hp.lon) < 2
              or heli_afstand(b.lat, b.lon, hp.lat, hp.lon) < case when heli_maaske_patient(b) then 15 else 5 end and heli_kursafvigelse(b.lat, b.lon, hp.lat, hp.lon, b.mod_kurs) <= 25))
$$;

-- Kaldes af heli_klassificer. Siger den ja, sendes push, og meldingen mærkes, så resten af flyvningen ikke giver flere.
-- Kun meldinger, der gav push, spærrer. Rækkefølgen, de klassificeres i, betyder ikke noget.
create or replace function heli_vaek_fra_base(b heli_begivenheder) returns boolean
language plpgsql volatile set search_path = public as $$
declare skadested timestamptz;   -- Fotovagt 15.86
begin
  if b.tid <= now() - interval '20 minutes' or not heli_signal_tabt_kandidat(b) then return false; end if;
  -- Samme flyvning har allerede givet push
  if exists (
    select 1 from heli_begivenheder x
     where x.signal_tabt and x.id <> b.id and coalesce(x.kaldesignal, x.reg) = coalesce(b.kaldesignal, b.reg)
       and x.tid between b.tid - interval '6 hours' and b.tid + interval '6 hours'
       and not exists (
         select 1 from heli_begivenheder m
          where coalesce(m.kaldesignal, m.reg) = coalesce(b.kaldesignal, b.reg) and m.id not in (x.id, b.id)
            and m.tid > least(x.tid, b.tid) and m.tid <= greatest(x.tid, b.tid)   -- "lettet" kan have samme tid som tabet
            and (m.type = 'lettet' or not m.anslaaet or m.sted_type in ('base', 'hospital') or m.mod_base is not null))
  ) then return false; end if;
  -- Første tur efter en målt landing på et skadested går til hospitalet
  select f.tid into skadested from (
    select l.tid, l.sted_type, l.anslaaet from heli_begivenheder l
     where l.type = 'landet' and coalesce(l.kaldesignal, l.reg) = coalesce(b.kaldesignal, b.reg) and l.id <> b.id
       and l.tid < b.tid and l.tid > b.tid - interval '2 hours'
       and (not l.anslaaet or l.sted_type in ('base', 'hospital'))
     order by l.tid desc limit 1) f
   where f.sted_type = 'felt' and not f.anslaaet;
  if skadested is not null and (
    select count(*) from heli_begivenheder s
     where s.type = 'lettet' and coalesce(s.kaldesignal, s.reg) = coalesce(b.kaldesignal, b.reg) and s.tid > skadested and s.tid <= b.tid) <= 1
  then return false; end if;
  update heli_begivenheder set signal_tabt = true where id = b.id;
  return true;
end $$;

-- Er meldingen et signaltab i fart, efter at helikopteren er målt landet på et skadested (de seneste 3 timer)?
create or replace function heli_tab_efter_skadested(x heli_begivenheder) returns boolean
language sql stable set search_path = public as $$
  select x.anslaaet and coalesce(x.sidst_kt, 0) >= 60 and exists (
    select 1 from heli_begivenheder f
     where f.type = 'landet' and not f.anslaaet and f.sted_type = 'felt' and coalesce(f.kaldesignal, f.reg) = coalesce(x.kaldesignal, x.reg)
       and f.tid < x.tid and f.tid > x.tid - interval '3 hours'
       -- og ikke har været ved en base eller et hospital siden
       and not exists (select 1 from heli_begivenheder m
                        where m.type = 'landet' and m.sted_type in ('base', 'hospital') and coalesce(m.kaldesignal, m.reg) = coalesce(x.kaldesignal, x.reg)
                          and m.tid > f.tid and m.tid < x.tid))
$$;

-- ---------- Gem starter og landinger ----------

create or replace function heli_begivenhed(p_hex text, p_kald text, p_reg text, p_type text, p_tid timestamptz,
  p_lat float8, p_lon float8, p_anslaaet boolean, p_kilde text default 'adsb.lol') returns void
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  -- Samme landing meldt to gange inden for 15 minutter gemmes én gang.
  -- Fotovagt 15.86: et nyt signaltab er ikke samme landing, når det forrige også var et signaltab, eller helikopteren er lettet imens.
  if p_type = 'landet' and exists (select 1 from heli_begivenheder b where b.type = 'landet'
       and (b.kaldesignal = p_kald or (p_reg is not null and b.reg = p_reg))
       and b.tid between p_tid - interval '15 minutes' and p_tid + interval '15 minutes'
       and not (coalesce(p_anslaaet, false) and b.tid < p_tid and (b.anslaaet or exists (
         select 1 from heli_begivenheder s where s.type = 'lettet' and (s.kaldesignal = p_kald or (p_reg is not null and s.reg = p_reg))
            and s.tid > b.tid and s.tid <= p_tid)))
       -- og en målt landing er aldrig samme landing som et tab i fart eller et andet sted: der vides først nu, hvor den landede
       and not (not coalesce(p_anslaaet, false) and b.anslaaet and b.tid < p_tid
                and (coalesce(b.sidst_kt, 0) >= 60 or heli_afstand(b.lat, b.lon, p_lat, p_lon) > 2))) then return; end if;
  if p_type = 'landet' then
    select h.id into hid from haendelser h
     where h.lat is not null and h.oprettet between p_tid - interval '2 hours' and p_tid + interval '10 minutes'
       and h.status <> 'annulleret'
       and sqrt(power((h.lat - p_lat) * 111, 2) + power((h.lon - p_lon) * 111 * cos(radians(p_lat)), 2)) < 5
     order by (h.titel ~* 'helikopter'), sqrt(power((h.lat - p_lat) * 111, 2) + power((h.lon - p_lon) * 111 * cos(radians(p_lat)), 2)) limit 1;
  end if;
  insert into heli_begivenheder (hex, kaldesignal, reg, type, tid, lat, lon, anslaaet, haendelse_id, kilde, sted_req)
  values (p_hex, p_kald, p_reg, p_type, p_tid, p_lat, p_lon, p_anslaaet, hid, coalesce(p_kilde, 'adsb.lol'),
    net.http_get('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&addressdetails=1&accept-language=da&lat='
      || round(p_lat::numeric, 5) || '&lon=' || round(p_lon::numeric, 5),
      headers := '{"User-Agent":"Fotovagt/15 (supabase database)"}'::jsonb, timeout_milliseconds := 15000));
end $$;

create or replace function heli_gem_fly(a jsonb, p_nu timestamptz, p_kilde text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  flight text := trim(a->>'flight');
  gl helikoptere; t timestamptz; lav boolean; hft int; kt numeric; jord boolean; fortsat boolean; i_luft boolean; landet boolean;
begin
  -- Missionskald (SHW…) eller tomt kaldesignal: genkend kendt Doc-maskine på hex
  if coalesce(flight, '') !~ '^(DOC0[0-9]|CHXE5)$' then
    flight := heli_kendt_kald(a->>'hex');
    if flight is null then return false; end if;
  end if;
  if (a->>'lat') is null or (a->>'lon') is null then return false; end if;
  if (a->>'lat')::numeric not between 54.4 and 57.9 or (a->>'lon')::numeric not between 7.8 and 15.4 then return false; end if;
  t := p_nu - make_interval(secs => coalesce((a->>'seen_pos')::numeric, (a->>'seen')::numeric, 0));
  hft := case when a->>'alt_baro' ~ '^-?\d+$' then (a->>'alt_baro')::int end;
  kt := (a->>'gs')::numeric; jord := a->>'alt_baro' = 'ground';
  lav := jord or (coalesce(hft, 0) < 300 and coalesce(kt, 0) < 30);
  select * into gl from helikoptere where hex = lower(a->>'hex');
  -- Kun opdatér hvis denne fix er nyere (eller første)
  if gl.hex is not null and gl.set >= t then
    return false;
  end if;
  -- Fotovagt 15.86: signalet er væk (heli_saml har gemt et signaltab med tiden gl.set) og kommer igen inden for 30 minutter
  -- i fart eller højde: samme flyvning. Forsvandt den ved en base eller et hospital, er det en ny.
  -- Var den på vej hjem mod sin base, er grænsen 15 minutter, for så er den sikkert landet dér.
  fortsat := not lav and gl.hex is not null and not gl.luft and t <= gl.set + interval '30 minutes'
    and (coalesce(kt, 0) >= 60 or coalesce(hft, 0) >= 700)
    and exists (select 1 from heli_begivenheder e where e.hex = gl.hex and e.type = 'landet' and e.anslaaet and e.tid = gl.set
                   and e.mod_base is null and coalesce(e.sted_type, '') not in ('base', 'hospital')
                   and (t <= gl.set + interval '15 minutes' or not exists (
                     select 1 from heli_hjemmebase(gl.kaldesignal, gl.reg) hb where heli_kursafvigelse(e.lat, e.lon, hb.lat, hb.lon, e.mod_kurs) <= 30)));
  -- En langsom start er først i luften ved 40 knob, så den gemmes som "lettet"
  i_luft := not lav and (coalesce(gl.luft, false) or fortsat or coalesce(kt, 0) >= 40);
  insert into helikoptere (hex, kaldesignal, reg, type, lat, lon, hoejde_ft, fart_kt, kurs, paa_jorden, set, opdateret, luft)
  values (lower(a->>'hex'), flight, a->>'r', a->>'t', (a->>'lat')::float8, (a->>'lon')::float8, hft, kt, (a->>'track')::numeric, jord, t, now(), i_luft)
  on conflict (hex) do update set kaldesignal = excluded.kaldesignal, reg = coalesce(excluded.reg, helikoptere.reg),
    type = coalesce(excluded.type, helikoptere.type), lat = excluded.lat, lon = excluded.lon, hoejde_ft = excluded.hoejde_ft,
    fart_kt = excluded.fart_kt, kurs = excluded.kurs, paa_jorden = excluded.paa_jorden, set = excluded.set, opdateret = now(), luft = excluded.luft;
  insert into heli_spor (hex, kaldesignal, tid, lat, lon, hoejde_ft, fart_kt, paa_jorden)
  values (lower(a->>'hex'), flight, t, (a->>'lat')::float8, (a->>'lon')::float8, hft, kt, jord) on conflict do nothing;
  -- Landet: på jorden nu og i luften før. En langsom indflyvning (under 40 knob) tæller også, når den blev set i luften for nylig,
  -- og det gør et signaltab i fart, når helikopteren højst en time efter ses på jorden et andet sted: nu er stedet kendt.
  landet := lav and gl.hex is not null and (gl.luft
    or (not gl.paa_jorden and gl.set > t - interval '30 minutes' and (coalesce(gl.hoejde_ft, 0) >= 300 or coalesce(gl.fart_kt, 0) >= 30))
    or exists (select 1 from heli_begivenheder e where e.hex = gl.hex and e.type = 'landet' and e.anslaaet and e.tid = gl.set and e.tid > t - interval '1 hour'
                  and coalesce(e.sidst_kt, 0) >= 60 and heli_afstand(e.lat, e.lon, (a->>'lat')::float8, (a->>'lon')::float8) > 2));
  if landet then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'landet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
  elsif not lav and not fortsat and coalesce(kt, 0) >= 40 and (gl.hex is null or not gl.luft or gl.set < t - interval '30 minutes') then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'lettet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
  end if;
  return true;
end $$;

-- Små rettelser i tre funktioner, som ellers ikke røres. Passer et mønster ikke, stoppes alt.
do $do$ declare f text; g text; begin
  f := pg_get_functiondef('public.heli_saet_mod(bigint, numeric, numeric, integer)'::regprocedure);
  if position('mod_kurs' in f) = 0 then
    g := replace(f, 'set sidst_kt = p_kt, sidst_ft = p_ft,', 'set sidst_kt = p_kt, sidst_ft = p_ft, mod_kurs = p_kurs,');
    if g = f then raise exception 'heli_saet_mod: mønster ikke fundet – intet er ændret'; end if;
    execute g;
  end if;
  f := pg_get_functiondef('public.heli_klassificer()'::regprocedure);
  if position('heli_vaek_fra_base' in f) = 0 then
    g := replace(f, $a$and b.kilde in ('adsb.lol', 'adsb.fi', 'FlyItalyADSB') then$a$,
                    $b$and (b.kilde in ('adsb.lol', 'adsb.fi', 'FlyItalyADSB') or heli_vaek_fra_base(b)) then$b$);
    if g = f then raise exception 'heli_klassificer: mønster ikke fundet – intet er ændret'; end if;
    execute g;
  end if;
  -- Et signaltab på vej til hospitalet er ikke skadestedet, når der er en målt landing på et skadested før det
  f := pg_get_functiondef('public.heli_klassificer()'::regprocedure);
  if position('heli_tab_efter_skadested' in f) = 0 then
    g := replace(f, $a$and b.tid - interval '2 minutes' and x.id <> b.id$a$, $b$and b.tid - interval '2 minutes' and x.id <> b.id and not heli_tab_efter_skadested(x)$b$);
    if g = f then raise exception 'heli_klassificer: mønster 2 ikke fundet – intet er ændret'; end if;
    execute g;
  end if;
  f := pg_get_functiondef('public.heli_saml()'::regprocedure);
  if position('pg_advisory_xact_lock' in f) = 0 then
    g := regexp_replace(f, '\nbegin\n', E'\nbegin\n  perform pg_advisory_xact_lock(hashtext(''heli_saml''));   -- én ad gangen, ellers gemmes landinger dobbelt\n');
    if g = f then raise exception 'heli_saml: mønster ikke fundet – intet er ændret'; end if;
    execute g;
  end if;
end $do$;

revoke execute on function heli_i_danmark(float8, float8), heli_kursafvigelse(float8, float8, float8, float8, numeric),
  heli_signal_tabt_kandidat(heli_begivenheder), heli_vaek_fra_base(heli_begivenheder), heli_tab_efter_skadested(heli_begivenheder), heli_maaske_patient(heli_begivenheder),
  heli_begivenhed(text, text, text, text, timestamptz, float8, float8, boolean, text), heli_gem_fly(jsonb, timestamptz, text) from public, anon, authenticated;

commit;

-- Slå alarmen fra igen:
--   create or replace function heli_vaek_fra_base(b heli_begivenheder) returns boolean language sql stable set search_path = public as $$ select false $$;
