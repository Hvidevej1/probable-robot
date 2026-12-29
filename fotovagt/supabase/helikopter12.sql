-- Fotovagt 15.85: push, når en lægehelikopters signal forsvinder på vej VÆK fra dens hjemmebase.
-- Baggrund: 28/12-2026 forsvandt DOC03 kl. 21.49 ved Karup i 1.775 ft på vej mod knivstikkeriet i Skive.
-- Anslåede landinger på mark/vej gav aldrig push, så ingen fik besked.
--  1. Den sidste kurs gemmes i grader (mod_kurs).
--  2. heli_klassificer sender push, når heli_vaek_fra_base() siger ja. Teksten findes allerede i push-funktionen:
--     "📡 DOC03: signal tabt ved … på vej mod nordvest; landingsstedet kendes ikke". Der gættes ikke på en by (jf. 15.64).
--  3. heli_saml kører kun én ad gangen, så en landing ikke gemmes to gange og giver to push.
-- Kør efter helikopter11.sql. Kan køres flere gange. Slå alarmen fra: se nederst.

alter table heli_begivenheder add column if not exists mod_kurs numeric;

create or replace function heli_vaek_fra_base(b heli_begivenheder) returns boolean
language sql stable set search_path = public as $$
  select coalesce((
    select heli_afstand(b.lat, b.lon, h.lat, h.lon) > 5
       and abs((((degrees(atan2((h.lon - b.lon) * cos(radians(b.lat)), h.lat - b.lat))::numeric - b.mod_kurs) + 540) % 360) - 180) > 45
      from heli_hjemmebase(b.kaldesignal, b.reg) h limit 1), false)
    and b.anslaaet and b.mod_base is null and b.mod_kurs is not null and coalesce(b.sidst_kt, 0) >= 60
    -- Kun Danmark: ikke Tyskland og ikke Sverige
    and b.lat between 54.55 and 57.9 and b.lon < 15.3
    and not (b.lat < 54.9 and b.kaldesignal = 'CHXE5')
    and not (b.lon between 12.75 and 14.5 and b.lat > 55.2)
$$;
revoke execute on function heli_vaek_fra_base(heli_begivenheder) from public, anon, authenticated;

do $do$ declare f text; g text; begin
  f := pg_get_functiondef('public.heli_saet_mod(bigint, numeric, numeric, integer)'::regprocedure);
  if position('mod_kurs' in f) = 0 then
    g := replace(f, 'set sidst_kt = p_kt, sidst_ft = p_ft,', 'set sidst_kt = p_kt, sidst_ft = p_ft, mod_kurs = p_kurs,');
    if g = f then raise exception 'heli_saet_mod: mønster ikke fundet'; end if;
    execute g;
  end if;
  f := pg_get_functiondef('public.heli_klassificer()'::regprocedure);
  if position('heli_vaek_fra_base' in f) = 0 then
    g := replace(f, $a$and b.kilde in ('adsb.lol', 'adsb.fi', 'FlyItalyADSB') then$a$,
                    $b$and (b.kilde in ('adsb.lol', 'adsb.fi', 'FlyItalyADSB') or heli_vaek_fra_base(b)) then$b$);
    if g = f then raise exception 'heli_klassificer: mønster ikke fundet'; end if;
    execute g;
  end if;
  f := pg_get_functiondef('public.heli_saml()'::regprocedure);
  if position('pg_advisory_xact_lock' in f) = 0 then
    g := regexp_replace(f, '\nbegin\n', E'\nbegin\n  perform pg_advisory_xact_lock(hashtext(''heli_saml''));   -- én ad gangen, ellers gemmes landinger dobbelt\n');
    if g = f then raise exception 'heli_saml: mønster ikke fundet'; end if;
    execute g;
  end if;
end $do$;

-- Slå alarmen fra igen:
--   create or replace function heli_vaek_fra_base(b heli_begivenheder) returns boolean language sql stable set search_path = public as $$ select false $$;
