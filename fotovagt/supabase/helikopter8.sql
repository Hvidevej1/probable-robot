-- Fotovagt 15.69: HEMS – kendte Doc-maskiner på hex + FlyItalyADSB-rettelser.
-- Kør efter helikopter7.sql. Kan køres flere gange.
--
-- Baggrund: 7/12 kl. 19.53 lettede DOC04 fra Skive til FUH/fastklemt på Rute 26. Hverken adsb.lol
-- eller adsb.fi havde et eneste punkt; FlyItalyADSB havde sporet.
--
-- 1) Maskiner der flyver med missionskald (SHW…) eller uden kaldesignal genkendes på kendt hex
--    (lært af tidligere DOC/CHXE-spor). Gælder alle kilder.
-- 2) heli_hent: en base_url uden afsluttende / bruges som den er, så en kilde kan være et boksopslag
--    (se nederst). heli_saml forstår både "now" i millisekunder og i sekunder.
-- 3) Felt-landinger fra FlyItalyADSB (og airplanes.live) giver push som adsb.lol/adsb.fi.

create or replace function heli_kendt_kald(p_hex text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select kaldesignal from helikoptere where hex = lower(p_hex) and kaldesignal ~ '^(DOC0[0-9]|CHXE5)$'),
    (select kaldesignal from heli_spor where hex = lower(p_hex) and kaldesignal ~ '^(DOC0[0-9]|CHXE5)$' order by tid desc limit 1))
$$;

create or replace function heli_gem_fly(a jsonb, p_nu timestamptz, p_kilde text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  flight text := trim(a->>'flight');
  gl helikoptere; t timestamptz; lav boolean; hft int; kt numeric; jord boolean;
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
  insert into helikoptere (hex, kaldesignal, reg, type, lat, lon, hoejde_ft, fart_kt, kurs, paa_jorden, set, opdateret, luft)
  values (lower(a->>'hex'), flight, a->>'r', a->>'t', (a->>'lat')::float8, (a->>'lon')::float8, hft, kt, (a->>'track')::numeric, jord, t, now(), not lav)
  on conflict (hex) do update set kaldesignal = excluded.kaldesignal, reg = coalesce(excluded.reg, helikoptere.reg),
    type = coalesce(excluded.type, helikoptere.type), lat = excluded.lat, lon = excluded.lon, hoejde_ft = excluded.hoejde_ft,
    fart_kt = excluded.fart_kt, kurs = excluded.kurs, paa_jorden = excluded.paa_jorden, set = excluded.set, opdateret = now(), luft = excluded.luft;
  insert into heli_spor (hex, kaldesignal, tid, lat, lon, hoejde_ft, fart_kt, paa_jorden)
  values (lower(a->>'hex'), flight, t, (a->>'lat')::float8, (a->>'lon')::float8, hft, kt, jord) on conflict do nothing;
  if lav and gl.hex is not null and gl.luft then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'landet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
  elsif not lav and coalesce(kt, 0) >= 40 and (gl.hex is null or not gl.luft or gl.set < t - interval '30 minutes') then
    perform heli_begivenhed(lower(a->>'hex'), flight, coalesce(a->>'r', gl.reg), 'lettet', t, (a->>'lat')::float8, (a->>'lon')::float8, false, p_kilde);
  end if;
  return true;
end $$;

create or replace function heli_hent() returns void
language plpgsql security definer set search_path = public as $$
declare
  k text; fi text; h jsonb; url text; host text;
  m int := extract(minute from now())::int;
  i_luften boolean; dag date := (now() at time zone 'Europe/Copenhagen')::date; antal int;
  kald text := heli_kaldesignaler();
  kilde record;
begin
  select adsb_noegle, flyitaly_noegle into k, fi from intern where id = 1;
  select case when kald_dato = dag then kald_antal else 0 end into antal from heli_koe where id = 1;
  i_luften := exists (select 1 from helikoptere x where (x.luft or x.set > now() - interval '10 minutes') and x.set > now() - interval '30 minutes');

  if k is null then
    if m % 3 <> 0 then return; end if;
  elsif coalesce(antal, 0) >= 950 then
    if m % 2 <> 0 then return; end if;
  elsif not i_luften and m % 3 <> 0 then return;
  elsif i_luften and coalesce(antal, 0) >= 800 and m % 2 <> 0 then return;
  end if;

  perform heli_saml();

  for kilde in select * from heli_kilder where aktiv order by id loop
    -- base_url der slutter på / får kaldesignalerne på; ellers bruges den som den er (fx boksopslag)
    url := case when right(kilde.base_url, 1) = '/' then kilde.base_url || kald else kilde.base_url end;
    host := lower(substring(kilde.base_url from 'https?://([^/]+)'));
    -- Kun kendte ADS-B-værter (forhindrer nøgle-tyveri/SSRF via ændret base_url)
    if host is null or host not in (
      'api.adsb.lol', 'opendata.adsb.fi', 'api.flyitalyadsb.com', 'api.airplanes.live'
    ) then
      update heli_kilder set fejl = 'base_url ikke allowlistet: ' || coalesce(host, '?') where id = kilde.id;
      continue;
    end if;

    h := '{"User-Agent":"Fotovagt/15 https://vagt.hrc-fotos.dk"}'::jsonb;
    if kilde.id = 1 then
      if coalesce(antal, 0) >= 950 then continue; end if;
      if k is not null then h := h || jsonb_build_object('x-api-key', k); end if;
    elsif host = 'api.flyitalyadsb.com' then
      if fi is null or fi = '' then
        update heli_kilder set fejl = 'mangler intern.flyitaly_noegle' where id = kilde.id;
        continue;
      end if;
      h := h || jsonb_build_object('X-Api-Key', fi);
    end if;

    update heli_kilder set
      req_id = net.http_get(url, headers := h, timeout_milliseconds := 15000),
      sendt = now(),
      kald_dato = dag,
      kald_antal = case when kald_dato = dag then kald_antal + 1 else 1 end,
      fejl = null
    where id = kilde.id;
    if kilde.id = 1 then
      update heli_koe set req_id = (select req_id from heli_kilder where id = 1), sendt = now(),
        kald_dato = dag, kald_antal = (select kald_antal from heli_kilder where id = 1)
      where id = 1;
    end if;
  end loop;
end $$;

create or replace function heli_saml() returns int
language plpgsql security definer set search_path = public as $$
declare
  r record; a jsonb; n int := 0; nu timestamptz; gl helikoptere; ac jsonb;
begin
  for r in
    select q.id, q.navn, q.req_id, q.sendt, s.status_code, s.content
      from heli_kilder q left join net._http_response s on s.id = q.req_id
     where q.req_id is not null
  loop
    -- Svar stadig undervejs: vent (Cursor 20261207201600), giv op efter 45 sek.
    if r.status_code is null then
      if r.sendt is not null and r.sendt < now() - interval '45 seconds' then
        update heli_kilder set req_id = null, fejl = 'timeout / intet svar' where id = r.id;
      end if;
      continue;
    end if;
    if r.status_code is distinct from 200 or r.content is null then
      update heli_kilder set req_id = null, fejl = 'HTTP ' || coalesce(r.status_code::text, 'intet svar') where id = r.id;
      continue;
    end if;
    begin
      ac := r.content::jsonb->'ac';
      if ac is null then ac := '[]'::jsonb; end if;
      -- now: millisekunder (adsb.lol, adsb.fi, ADSBx-format) eller sekunder med decimaler (FlyItalyADSB /v2)
      nu := case
        when (r.content::jsonb->>'now') !~ '^\d+(\.\d+)?$' then now()
        when (r.content::jsonb->>'now')::numeric > 1e11 then to_timestamp(((r.content::jsonb->>'now')::numeric) / 1000)
        else to_timestamp((r.content::jsonb->>'now')::numeric)
      end;
      for a in select x from jsonb_array_elements(ac) x loop
        if heli_gem_fly(a, nu, r.navn) then n := n + 1; end if;
      end loop;
      update heli_kilder set req_id = null, sidst_ok = now(), fejl = null where id = r.id;
    exception when others then
      update heli_kilder set req_id = null, fejl = left(sqlerrm, 200) where id = r.id;
    end;
  end loop;

  for gl in select * from helikoptere where luft and set < now() - interval '8 minutes' and coalesce(hoejde_ft, 0) < 2000 loop
    perform heli_begivenhed(gl.hex, gl.kaldesignal, gl.reg, 'landet', gl.set, gl.lat, gl.lon, true, 'anslået');
    perform heli_saet_mod(e.id, gl.kurs, gl.fart_kt, gl.hoejde_ft) from heli_begivenheder e
      where e.hex = gl.hex and e.type = 'landet' and e.anslaaet and e.tid = gl.set;
    update helikoptere set luft = false, paa_jorden = true where hex = gl.hex;
  end loop;
  update helikoptere set luft = false where luft and set < now() - interval '30 minutes';
  delete from helikoptere where set < now() - interval '6 hours';
  delete from heli_spor where tid < now() - interval '30 days';
  update heli_koe set req_id = null where id = 1;
  return n;
end $$;

create or replace function heli_klassificer() returns int
language plpgsql security definer set search_path = public as $$
declare b heli_begivenheder; hosp text; base text; fra heli_begivenheder; n int := 0; linje text;
begin
  for b in select * from heli_begivenheder where not behandlet and type = 'landet' and sted_req is null and lat is not null order by tid loop
    select navn into base from heli_baser where aktiv and heli_afstand(lat, lon, b.lat, b.lon) <= radius_km order by heli_afstand(lat, lon, b.lat, b.lon) limit 1;
    select navn into hosp from hospitaler
     where heli_afstand(lat, lon, b.lat, b.lon) <= 0.8 and navn !~* 'privathospital|psykiatri|hospice|tandlæge|plejehjem'
     order by (id like 'node/%'), (navn ~* 'afsnit|afdeling|ambulatori|klinik for|center for'), heli_afstand(lat, lon, b.lat, b.lon) limit 1;
    if hosp is null and coalesce(b.sted, '') ~* 'hospital|sygehus|klinikum|krankenhaus' then hosp := split_part(b.sted, ',', 1); end if;
    if base is null then base := b.mod_base; end if;
    if base is not null then
      update heli_begivenheder set sted_type = 'base', hospital = null, behandlet = true where id = b.id;
    elsif hosp is not null then
      select * into fra from heli_begivenheder x where x.type = 'landet' and coalesce(x.kaldesignal, x.reg) = coalesce(b.kaldesignal, b.reg)
         and x.tid between b.tid - interval '3 hours' and b.tid - interval '2 minutes' and x.id <> b.id
       order by x.tid desc limit 1;
      if fra.id is not null and fra.sted_type is distinct from 'felt' then fra := null; end if;
      update heli_begivenheder set sted_type = 'hospital', hospital = hosp, fra_begivenhed = fra.id, behandlet = true where id = b.id;
      if fra.id is not null then
        linje := format('— kl. %s Lægehelikopter: %s fløj patienten fra %s til %s',
          to_char(b.tid at time zone 'Europe/Copenhagen', 'HH24.MI'), coalesce(b.kaldesignal, b.reg),
          coalesce(nullif(fra.sted, ''), 'ulykkesstedet'), hosp);
        if fra.haendelse_id is not null then
          update haendelser set tekst = coalesce(tekst, '') || E'\n' || linje where id = fra.haendelse_id;
          perform skriv_log(fra.haendelse_id, format('lægehelikopter %s fløj patienten til %s', coalesce(b.kaldesignal, b.reg), hosp));
        end if;
        if b.tid > now() - interval '20 minutes' then
          perform net.http_post(url := 'https://uhhfqojbbslfcivykcxx.supabase.co/functions/v1/push',
            body := jsonb_build_object('heli_landet', b.id), headers := intern_headers());
        end if;
      end if;
    else
      update heli_begivenheder set sted_type = 'felt', behandlet = true where id = b.id;
      if b.tid > now() - interval '20 minutes' and b.kilde in ('adsb.lol', 'adsb.fi', 'airplanes.live', 'FlyItalyADSB') then
        perform net.http_post(url := 'https://uhhfqojbbslfcivykcxx.supabase.co/functions/v1/push',
          body := jsonb_build_object('heli_landet', b.id), headers := intern_headers());
      end if;
    end if;
    n := n + 1;
  end loop;
  insert into heli_baser (navn, lat, lon, kilde)
  select 'Base ved ' || coalesce(nullif(trim(split_part(sl.sted, ',', 2)), ''), sl.sted, sl.kaldesignal), sl.lat, sl.lon, 'lært ' || to_char(now(), 'DD/MM-YYYY')
    from helikoptere x
    join lateral (select * from heli_begivenheder e where e.hex = x.hex and e.type = 'landet' order by e.tid desc limit 1) sl on true
   where not x.luft and x.set < now() - interval '3 hours' and sl.sted_type = 'felt' and sl.lat is not null and not sl.anslaaet
     and not exists (select 1 from heli_baser s where heli_afstand(s.lat, s.lon, sl.lat, sl.lon) <= s.radius_km);
  return n;
end $$;

revoke execute on function heli_kendt_kald(text), heli_gem_fly(jsonb, timestamptz, text), heli_hent(), heli_saml(), heli_klassificer()
  from public, anon, authenticated;

-- FlyItalyADSB som ét boksopslag over Danmark + Niebüll i stedet for kaldesignaler (slået til 7/12-2026).
-- Fanger også maskiner uden DOC-kaldesignal. Halv diagonal ca. 310 km (Free-planen tillader 500 km).
-- Testet: ca. 45 fly / 38 KB pr. kald om aftenen.
update heli_kilder set base_url = 'https://api.flyitalyadsb.com/v2/box/54.4/57.9/7.8/15.4' where navn = 'FlyItalyADSB';
-- Tilbage til kaldesignaler:
-- update heli_kilder set base_url = 'https://api.flyitalyadsb.com/api/aircraft/v2/callsign/' where navn = 'FlyItalyADSB';
