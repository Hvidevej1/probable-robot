-- Fotovagt 15.85: push, når en lægehelikopters signal forsvinder på vej VÆK fra dens hjemmebase.
-- Baggrund: 28/12-2026 forsvandt DOC03 kl. 21.49 ved Karup i 1.775 ft på vej mod knivstikkeriet i Skive.
-- Anslåede landinger på mark/vej gav aldrig push, så ingen fik besked.
--  1. Den sidste kurs gemmes i grader (mod_kurs).
--  2. heli_klassificer sender push, når heli_vaek_fra_base() siger ja. Teksten findes allerede i push-funktionen:
--     "📡 DOC03: signal tabt ved … på vej mod nordvest; landingsstedet kendes ikke". Der gættes ikke på en by (jf. 15.64).
--  3. heli_saml kører kun én ad gangen, så en landing ikke gemmes to gange og giver to push.
--  4. Ingen push, når et hospital ligger forude, eller positionen er i Göteborg, Helsingborg eller Flensborg.
--     Højst én "signal tabt" pr. flyvning.
-- Kør efter helikopter11.sql. Kan køres flere gange. Slå alarmen fra: se nederst.

alter table heli_begivenheder add column if not exists mod_kurs numeric;
alter table heli_begivenheder add column if not exists signal_tabt boolean not null default false;
alter table helikoptere add column if not exists efter_signaltab text;

-- Selve vurderingen uden "kun én gang", så en senere melding kan se, om flyvningen allerede har fået push.
create or replace function heli_signal_tabt_kandidat(b heli_begivenheder) returns boolean
language sql stable set search_path = public as $$
  select coalesce((
    select heli_afstand(b.lat, b.lon, h.lat, h.lon) > 5
       and abs((((degrees(atan2((h.lon - b.lon) * cos(radians(b.lat)), h.lat - b.lat))::numeric - b.mod_kurs) + 540) % 360) - 180) > 45
      from heli_hjemmebase(b.kaldesignal, b.reg) h limit 1), false)
    and b.anslaaet and b.mod_base is null and b.mod_kurs is not null and coalesce(b.sidst_kt, 0) >= 60
    -- Kun Danmark: ikke Tyskland og ikke Sverige
    and b.lat between 54.55 and 57.9 and b.lon < 15.3
    and not (b.lon between 12.75 and 14.5 and b.lat > 55.2)
    -- Sverige vest for Øresund og nord for Gilleleje. Helsingør og Gilleleje ligger syd for 56,25.
    and not (b.lat >= 56.25 and b.lon >= 12.05)
    and not (b.lat between 55.90 and 56.20 and b.lon >= 12.68)
    -- Tyskland ved Flensborg. Padborg, Ærø, Langeland og Lolland ligger uden for feltet.
    and not (b.lat < 54.80 and b.lon < 10.60)
    -- Hospital forude: under 15 km og højst 25 grader fra kursen. Så er det en almindelig indflyvning.
    and not exists (
      select 1 from hospitaler hp
       where hp.navn !~* 'privathospital|psykiatri|hospice|tandlæge|plejehjem'
         and heli_afstand(b.lat, b.lon, hp.lat, hp.lon) < 15
         and abs((((degrees(atan2((hp.lon - b.lon) * cos(radians(b.lat)), hp.lat - b.lat))::numeric - b.mod_kurs) + 540) % 360) - 180) <= 25
    )
$$;

-- Markerer flyvningen, når push faktisk skal sendes. En landing, en start eller en melding,
-- der ikke blev til push, spærrer ikke den næste. Rækkefølgen af klassificering betyder ikke noget.
create or replace function heli_vaek_fra_base(b heli_begivenheder) returns boolean
language plpgsql volatile set search_path = public as $$
begin
  if not heli_signal_tabt_kandidat(b) then return false; end if;
  if exists (
    select 1 from heli_begivenheder x
     where x.id <> b.id and x.signal_tabt
       and coalesce(x.kaldesignal, x.reg) = coalesce(b.kaldesignal, b.reg)
       and not exists (
         select 1 from heli_begivenheder m
          where coalesce(m.kaldesignal, m.reg) = coalesce(b.kaldesignal, b.reg)
            and m.tid > least(x.tid, b.tid) and m.tid < greatest(x.tid, b.tid)
            and (m.type = 'lettet' or (m.type = 'landet' and not m.anslaaet))
       )
  ) then
    return false;
  end if;
  update heli_begivenheder set signal_tabt = true where id = b.id;
  return true;
end $$;
revoke execute on function heli_signal_tabt_kandidat(heli_begivenheder), heli_vaek_fra_base(heli_begivenheder) from public, anon, authenticated;

-- Efter et signaltab: kom signalet igen i fart, er det samme flyvning. Kom det igen langsomt, er næste fart en ny start.
create or replace function heli_signal_igen(p_hex text, p_lav boolean, p_kt numeric) returns boolean
language plpgsql volatile set search_path = public as $$
declare tilstand text;
begin
  select efter_signaltab into tilstand from helikoptere where hex = p_hex;
  if tilstand is null then return false; end if;
  if p_lav then
    update helikoptere set efter_signaltab = null where hex = p_hex;
    return false;
  end if;
  if tilstand = 'ukendt' and coalesce(p_kt, 0) >= 60 then
    update helikoptere set efter_signaltab = 'fortsat' where hex = p_hex;
    return false;
  end if;
  if tilstand in ('ukendt', 'langsom') and coalesce(p_kt, 0) >= 40 then
    update helikoptere set efter_signaltab = null where hex = p_hex;
    return true;
  end if;
  if tilstand = 'ukendt' then
    update helikoptere set efter_signaltab = 'langsom' where hex = p_hex;
  end if;
  return false;
end $$;
revoke execute on function heli_signal_igen(text, boolean, numeric) from public, anon, authenticated;

do $do$ declare f text; g text; d text; begin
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
  -- Samme anslåede tab må ikke skjule et senere tab, når helikopteren har været lettet igen.
  for d in
    select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'heli_begivenhed'
  loop
    if position('anslaaet landing gemmes' in d) = 0 and position('15 minutes' in d) > 0 then
      g := replace(d, 'then return; end if;',
        $r$then
    -- anslaaet landing gemmes, når helikopteren er lettet igen, eller den forrige landing også var anslået
    if not (coalesce(p_anslaaet, false) and (
         exists (select 1 from heli_begivenheder t
                  where t.type = 'lettet' and (t.kaldesignal = p_kald or t.reg = p_reg)
                    and t.tid > (select max(p.tid) from heli_begivenheder p
                                  where p.type = 'landet' and (p.kaldesignal = p_kald or p.reg = p_reg)
                                    and p.tid between p_tid - interval '15 minutes' and p_tid))
         or exists (select 1 from heli_begivenheder b
                     where b.type = 'landet' and b.anslaaet and (b.kaldesignal = p_kald or b.reg = p_reg)
                       and b.tid >= p_tid - interval '15 minutes' and b.tid < p_tid)
       )) then return; end if;
  end if;$r$);
      if g = d then raise exception 'heli_begivenhed: mønster ikke fundet'; end if;
      execute g;
    end if;
  end loop;
  if to_regprocedure('public.heli_gem_fly(jsonb,timestamptz,text)') is not null then
    f := pg_get_functiondef('public.heli_gem_fly(jsonb,timestamptz,text)'::regprocedure);
    if position('efter_signaltab' in f) = 0 then
      g := replace(f,
        $g$  if lav and gl.hex is not null and gl.luft then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'landet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
  elsif not lav and coalesce(kt, 0) >= 40 and (gl.hex is null or not gl.luft or gl.set < t - interval '30 minutes') then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'lettet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
  end if;$g$,
        $g$  if lav and gl.hex is not null and gl.luft then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'landet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
    update helikoptere set efter_signaltab = null where hex = lower(a->>'hex');
  elsif heli_signal_igen(lower(a->>'hex'), lav, kt) then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'lettet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
  elsif gl.efter_signaltab is not null then
    null;   -- samme flyvning eller start, der endnu ikke er hurtig nok
  elsif not lav and coalesce(kt, 0) >= 40 and (gl.hex is null or not gl.luft or gl.set < t - interval '30 minutes') then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'lettet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
  end if;
  if lav then update helikoptere set efter_signaltab = null where hex = lower(a->>'hex'); end if;$g$);
      if g = f then raise exception 'heli_gem_fly: mønster ikke fundet'; end if;
      execute g;
    end if;
  end if;
  f := pg_get_functiondef('public.heli_saml()'::regprocedure);
  if position('pg_advisory_xact_lock' in f) = 0 then
    g := regexp_replace(f, '\nbegin\n', E'\nbegin\n  perform pg_advisory_xact_lock(hashtext(''heli_saml''));   -- én ad gangen, ellers gemmes landinger dobbelt\n');
    if g = f then raise exception 'heli_saml: mønster ikke fundet'; end if;
    execute g;
  end if;
  -- Låsen skrives først. Ellers overskriver den markeringen af signaltab.
  f := pg_get_functiondef('public.heli_saml()'::regprocedure);
  if position('efter_signaltab' in f) = 0 then
    g := replace(f,
      'update helikoptere set luft = false, paa_jorden = true where hex = gl.hex;',
      'update helikoptere set luft = false, paa_jorden = true, efter_signaltab = ''ukendt'' where hex = gl.hex;');
    if g <> f then execute g; end if;
  end if;
end $do$;

-- Slå alarmen fra igen:
--   create or replace function heli_vaek_fra_base(b heli_begivenheder) returns boolean language sql stable set search_path = public as $$ select false $$;
