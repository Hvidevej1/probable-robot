-- Fotovagt 15.42: akutlægehelikoptere (DOC) live + spor + missioner.
-- Kilder: adsb.lol (primær, ODbL), adsb.fi som failover/supplement og FlyItalyADSB (kræver nøgle,
-- CC BY-SA 4.0) – den har modtagere i lav højde, hvor de andre er blinde (fx Skive).
-- Flådeopslag på kaldesignal (DOC01–DOC09 + CHXE5) i stedet for 250 nm-trawl.
-- Skadesteds-landinger gemmes som begivenheder; scene→hospital markeres til pressen.
-- Med nøgle i intern.adsb_noegle: hurtigere takt når noget er i luften (kvote ~950/døgn).

alter table intern add column if not exists adsb_noegle text;
alter table intern add column if not exists fia_noegle text;   -- FlyItalyADSB (X-Api-Key)

create table if not exists helikoptere (
  hex text primary key,
  kaldesignal text,
  reg text,
  type text,
  lat double precision,
  lon double precision,
  hoejde_ft int,
  fart_kt numeric,
  kurs numeric,
  paa_jorden boolean not null default false,
  set timestamptz not null,
  opdateret timestamptz not null default now(),
  luft boolean not null default true
);
alter table helikoptere add column if not exists luft boolean not null default true;
alter table helikoptere enable row level security;
drop policy if exists heli_laes on helikoptere;
create policy heli_laes on helikoptere for select to authenticated using (er_bruger());
do $$ begin
  alter publication supabase_realtime add table helikoptere;
exception when duplicate_object then null; end $$;

create table if not exists heli_spor (
  id bigint generated always as identity primary key,
  hex text not null,
  kaldesignal text,
  tid timestamptz not null,
  lat double precision not null,
  lon double precision not null,
  hoejde_ft int,
  fart_kt numeric,
  paa_jorden boolean not null default false
);
create unique index if not exists heli_spor_unik on heli_spor (hex, tid);
create index if not exists heli_spor_tid on heli_spor (tid);
alter table heli_spor enable row level security;
drop policy if exists heli_spor_laes on heli_spor;
create policy heli_spor_laes on heli_spor for select to authenticated using (er_bruger());

create table if not exists heli_begivenheder (
  id bigint generated always as identity primary key,
  hex text,
  kaldesignal text,
  reg text,
  type text not null,              -- landet | lettet
  tid timestamptz not null,
  lat double precision,
  lon double precision,
  anslaaet boolean not null default false,
  sted text,
  sted_req bigint,
  haendelse_id uuid,
  kilde text default 'adsb.lol',
  push_sendt boolean not null default false,
  sted_type text,                  -- base | felt | hospital
  hospital text,
  fra_begivenhed bigint,
  behandlet boolean not null default false,
  mod_by text,
  mod_km numeric,
  mod_retning text,
  mod_lat double precision,
  mod_lon double precision,
  sidst_kt numeric,
  sidst_ft int,
  mod_base text
);
create index if not exists heli_beg_tid on heli_begivenheder (tid desc);
alter table heli_begivenheder enable row level security;
drop policy if exists heli_beg_laes on heli_begivenheder;
create policy heli_beg_laes on heli_begivenheder for select to authenticated using (er_bruger());
do $$ begin
  alter publication supabase_realtime add table heli_begivenheder;
exception when duplicate_object then null; end $$;

create table if not exists heli_baser (
  id int generated always as identity primary key,
  navn text not null,
  lat double precision not null,
  lon double precision not null,
  radius_km numeric not null default 2,
  kilde text
);
alter table heli_baser enable row level security;
drop policy if exists baser_laes on heli_baser;
create policy baser_laes on heli_baser for select to authenticated using (er_bruger());

-- Flere ADS-B-kilder (én kø pr. kilde). id 1 beholder adsb.lol-kvotetæller.
create table if not exists heli_kilder (
  id int primary key,
  navn text not null,
  base_url text not null,
  aktiv boolean not null default true,
  req_id bigint,
  sendt timestamptz,
  sidst_ok timestamptz,
  fejl text,
  kald_dato date,
  kald_antal int not null default 0
);
insert into heli_kilder (id, navn, base_url) values
  (1, 'adsb.lol', 'https://api.adsb.lol/v2/callsign/'),
  (2, 'adsb.fi', 'https://opendata.adsb.fi/api/v2/callsign/')
on conflict (id) do update set navn = excluded.navn, base_url = excluded.base_url;
delete from heli_kilder where id = 3;   -- fjernet (krævede feeder)
-- FlyItalyADSB: ét boksopslag over hele Danmark + Niebüll (Free-plan: 30/min, 300.000/md.).
-- Boksen giver også helikoptere uden DOC-kaldesignal (SHW… eller tomt), som fanges på kendt hex.
insert into heli_kilder (id, navn, base_url) values
  (4, 'FlyItalyADSB', 'https://api.flyitalyadsb.com/v2/box/54.4/57.9/7.8/15.4')
on conflict (id) do update set navn = excluded.navn, base_url = excluded.base_url;

-- Bevar gammel kø-tabel til kvote (adsb.lol), synket fra kilder id=1
create table if not exists heli_koe (
  id int primary key default 1,
  req_id bigint,
  sendt timestamptz,
  kald_dato date,
  kald_antal int not null default 0
);
insert into heli_koe (id) values (1) on conflict do nothing;
alter table heli_koe enable row level security;

-- Kaldesignaler der hentes (kommasepareret til v2/callsign/)
create or replace function heli_kaldesignaler() returns text
language sql stable as $$
  select 'DOC01,DOC02,DOC03,DOC04,DOC05,DOC06,DOC07,DOC08,DOC09,CHXE5'
$$;

-- Kendte HEMS-maskiner (hex → Doc-kaldesignal), lært af tidligere DOC/CHXE-spor.
-- Bruges når en maskine flyver med missionskald (SHW…) eller uden kaldesignal.
create or replace function heli_kendt_kald(p_hex text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select kaldesignal from helikoptere where hex = lower(p_hex) and kaldesignal ~ '^(DOC0[0-9]|CHXE5)$'),
    (select kaldesignal from heli_spor where hex = lower(p_hex) and kaldesignal ~ '^(DOC0[0-9]|CHXE5)$' order by tid desc limit 1))
$$;

create or replace function heli_afstand(a_lat double precision, a_lon double precision, b_lat double precision, b_lon double precision)
returns double precision language sql immutable as $$
  select sqrt(power((a_lat - b_lat) * 111.2, 2) + power((a_lon - b_lon) * 111.2 * cos(radians(a_lat)), 2))
$$;

create or replace function heli_kompas(grader numeric) returns text
language sql immutable as $$
  select (array['nord','nordøst','øst','sydøst','syd','sydvest','vest','nordvest'])[(round(((grader % 360) + 360) % 360 / 45)::int % 8) + 1]
$$;

insert into heli_baser (navn, lat, lon, radius_km, kilde)
select v.navn, v.lat, v.lon, 2, v.kilde from (values
  ('Base Ringsted', 55.4285, 11.8125, 'kendt'),
  ('Base Saltum', 57.3014, 9.7599, 'kendt'),
  ('Base Billund (lufthavn)', 55.7403, 9.1518, 'kendt'),
  ('Base Skive (lufthavn)', 56.5502, 9.1730, 'kendt'),
  ('Base Niebüll (CHXE5)', 54.7943, 8.8450, 'kendt')
) as v(navn, lat, lon, kilde)
where not exists (select 1 from heli_baser b where heli_afstand(b.lat, b.lon, v.lat, v.lon) <= 1);

create or replace function heli_saet_mod(p_id bigint, p_kurs numeric, p_kt numeric, p_ft integer)
returns void language plpgsql security definer set search_path = public as $$
declare b heli_begivenheder; base text;
begin
  select * into b from heli_begivenheder where id = p_id;
  if b.id is null then return; end if;
  if p_kurs is not null and coalesce(p_kt, 0) >= 30 then
    select s.navn into base from heli_baser s
      cross join lateral (select heli_afstand(b.lat, b.lon, s.lat, s.lon) d,
        degrees(atan2((s.lon - b.lon) * cos(radians(b.lat)) * 111.32, (s.lat - b.lat) * 110.57)) br) x
      cross join lateral (select abs(((x.br - p_kurs)::numeric + 540) % 360 - 180) diff) v
     where x.d <= 15 and (x.d <= s.radius_km or (v.diff <= 25 and x.d * sin(radians(v.diff)) <= 3))
     order by x.d limit 1;
  end if;
  update heli_begivenheder set sidst_kt = p_kt, sidst_ft = p_ft,
    mod_retning = case when p_kurs is not null and coalesce(p_kt, 0) >= 30 then heli_kompas(p_kurs) end,
    mod_base = base, mod_by = null, mod_km = null, mod_lat = null, mod_lon = null
   where id = b.id;
end $$;

-- Drop gamle signaturer før ny (p_kilde tilføjet)
drop function if exists heli_begivenhed(text, text, text, text, timestamptz, double precision, double precision, boolean);
drop function if exists heli_begivenhed(text, text, text, text, timestamptz, double precision, double precision, boolean, text);

create or replace function heli_begivenhed(p_hex text, p_kald text, p_reg text, p_type text, p_tid timestamptz,
  p_lat double precision, p_lon double precision, p_anslaaet boolean, p_kilde text default 'adsb.lol')
returns void language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  if p_type = 'landet' and exists (select 1 from heli_begivenheder b where b.type = 'landet'
       and (b.kaldesignal = p_kald or (p_reg is not null and b.reg = p_reg))
       and b.tid between p_tid - interval '15 minutes' and p_tid + interval '15 minutes') then return; end if;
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

-- Gem/merge ét fly fra ADS-B-svar (fælles for alle tre kilder)
create or replace function heli_gem_fly(a jsonb, p_nu timestamptz, p_kilde text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  flight text := trim(a->>'flight');
  gl helikoptere; t timestamptz; lav boolean; hft int; kt numeric; jord boolean;
begin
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
  k text; fk text; url text; h jsonb := '{"User-Agent":"Fotovagt/15 https://vagt.hrc-fotos.dk"}';
  m int := extract(minute from now())::int;
  i_luften boolean; dag date := (now() at time zone 'Europe/Copenhagen')::date; antal int;
  kald text := heli_kaldesignaler();
  kilde record;
begin
  select adsb_noegle, fia_noegle into k, fk from intern where id = 1;
  select case when kald_dato = dag then kald_antal else 0 end into antal from heli_koe where id = 1;
  i_luften := exists (select 1 from helikoptere x where (x.luft or x.set > now() - interval '10 minutes') and x.set > now() - interval '30 minutes');

  -- Takt: uden nøgle hvert 3. min; med nøgle hvert min i luften, ellers hvert 3. (kvote-loft 950)
  if k is null then
    if m % 3 <> 0 then return; end if;
  elsif coalesce(antal, 0) >= 950 then
    -- adsb.lol er opbrugt for i dag – hent stadig de andre kilder hvert 2. minut
    if m % 2 <> 0 then return; end if;
  elsif not i_luften and m % 3 <> 0 then return;
  elsif i_luften and coalesce(antal, 0) >= 800 and m % 2 <> 0 then return;
  end if;

  -- Saml forrige svar først, så vi ikke mister dem
  perform heli_saml();

  for kilde in select * from heli_kilder where aktiv order by id loop
    h := '{"User-Agent":"Fotovagt/15 https://vagt.hrc-fotos.dk"}'::jsonb;
    url := kilde.base_url || kald;
    if kilde.id = 4 then
      if fk is null then continue; end if;   -- ingen FlyItalyADSB-nøgle endnu
      h := h || jsonb_build_object('X-Api-Key', fk);
      url := kilde.base_url;                  -- boksopslag, ingen kaldesignaler i adressen
    elsif kilde.id = 1 and k is not null then
      h := h || jsonb_build_object('x-api-key', k);
    elsif kilde.id = 1 and coalesce(antal, 0) >= 950 then
      continue; -- adsb.lol kvote opbrugt
    end if;
    update heli_kilder set
      req_id = net.http_get(url, headers := h, timeout_milliseconds := 15000),
      sendt = now(),
      kald_dato = dag,
      kald_antal = case when kald_dato = dag then kald_antal + 1 else 1 end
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
    select q.id, q.navn, q.req_id, s.status_code, s.content
      from heli_kilder q left join net._http_response s on s.id = q.req_id
     where q.req_id is not null
  loop
    if r.status_code is distinct from 200 or r.content is null then
      update heli_kilder set req_id = null, fejl = 'HTTP ' || coalesce(r.status_code::text, 'intet svar') where id = r.id;
      continue;
    end if;
    begin
      ac := r.content::jsonb->'ac';
      if ac is null then ac := '[]'::jsonb; end if;
      -- now: millisekunder (adsb.lol/adsb.fi) eller sekunder med decimaler (FlyItalyADSB v2)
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

  -- Mistet ADS-B i lav højde: anslå landing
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

create or replace function heli_sted_saml() returns int
language plpgsql security definer set search_path = public as $$
declare r record; j jsonb; a jsonb; navn text; n int := 0;
begin
  for r in select b.id, s.status_code, s.content from heli_begivenheder b join net._http_response s on s.id = b.sted_req loop
    begin
      j := case when r.status_code = 200 then r.content::jsonb end; a := j->'address';
      navn := nullif(j->>'name', '');
      update heli_begivenheder set sted_req = null, sted = case when a is null then null else concat_ws(', ',
          case when navn is not null and (j->>'category' in ('amenity', 'aeroway', 'healthcare', 'building') or navn ~* 'hospital|sygehus|helipad|heliport|lufthavn')
               then navn end,
          coalesce(a->>'road', a->>'hamlet', a->>'village'),
          nullif(trim(concat_ws(' ', a->>'postcode', coalesce(postdistrikt(a->>'postcode'), a->>'town', a->>'city', a->>'village'))), '')) end
       where id = r.id;
      n := n + 1;
    exception when others then update heli_begivenheder set sted_req = null where id = r.id;
    end;
  end loop;
  return n;
end $$;

create or replace function heli_klassificer() returns int
language plpgsql security definer set search_path = public as $$
declare b heli_begivenheder; hosp text; base text; fra heli_begivenheder; n int := 0; linje text;
begin
  for b in select * from heli_begivenheder where not behandlet and type = 'landet' and sted_req is null and lat is not null order by tid loop
    select navn into base from heli_baser where heli_afstand(lat, lon, b.lat, b.lon) <= radius_km order by heli_afstand(lat, lon, b.lat, b.lon) limit 1;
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
      if b.tid > now() - interval '20 minutes' and b.kilde in ('adsb.lol', 'adsb.fi') then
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

create or replace function heli_naer_tjek() returns int
language plpgsql security definer set search_path = public as $$
declare b record; h record; n int := 0; km numeric;
begin
  for b in select * from heli_begivenheder where type = 'landet' and lat is not null and tid > now() - interval '60 minutes'
             and coalesce(sted, '') !~* 'hospital|sygehus|heliport|helipad|lufthavn|airport' loop
    for h in select x.* from haendelser x
              where x.status in ('ny', 'taget', 'ankommet') and x.lat is not null
                and x.oprettet between b.tid - interval '90 minutes' and b.tid + interval '60 minutes'
                and x.titel !~* 'helikopter' and not er_sekundaer(x) and x.eskalering_forslag is null and not x.eskaleret and not x.eskalering_afvist loop
      km := round(sqrt(power((h.lat - b.lat) * 111.2, 2) + power((h.lon - b.lon) * 111.2 * cos(radians(b.lat)), 2))::numeric, 1);
      continue when km > 10;
      update haendelser set eskalering_forslag = now(),
        eskalering_grund = format('lægehelikopter %s landet %s km væk kl. %s', coalesce(b.kaldesignal, b.reg, ''), replace(km::text, '.', ','),
          to_char(b.tid at time zone 'Europe/Copenhagen', 'HH24.MI'))
       where id = h.id;
      perform skriv_log(h.id, format('Fotovagt foreslog stor hændelse: lægehelikopter %s landet %s km væk', coalesce(b.kaldesignal, b.reg, ''), replace(km::text, '.', ',')));
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

-- PF-Upload / 112Meldinger: landingstekst → begivenhed + live-pin på skadestedet
create or replace function heli_landing_fra_tekst(t text, p_tid timestamptz, p_app text)
returns boolean language plpgsql security definer set search_path = public as $$
declare kald text; p_reg text; v_lat float8; v_lon float8; sted text; hid uuid; p_hex text;
begin
  if coalesce(t, '') !~* 'helikopter landet' then return false; end if;
  p_reg := substring(t from E'\n([A-Z]{1,2}-[A-Z0-9]{3,5})\\s');
  kald := substring(t from E'·\\s*([A-Z0-9]{3,8})\\s*(?:\n|$)');
  v_lat := substring(t from 'q=(-?\d+\.\d+),')::float8; v_lon := substring(t from 'q=-?\d+\.\d+,(-?\d+\.\d+)')::float8;
  sted := trim(substring(t from E'Sted:\\s*([^\\n]+)'));
  if v_lat is null or exists (select 1 from heli_begivenheder b where b.type = 'landet' and (b.kaldesignal = kald or b.reg = p_reg)
       and b.tid between p_tid - interval '15 minutes' and p_tid + interval '15 minutes') then return false; end if;
  select h.id into hid from haendelser h
   where h.lat is not null and h.oprettet between p_tid - interval '2 hours' and p_tid + interval '10 minutes'
     and h.status <> 'annulleret'
     and sqrt(power((h.lat - v_lat) * 111, 2) + power((h.lon - v_lon) * 111 * cos(radians(v_lat)), 2)) < 5
   order by (h.titel ~* 'helikopter'), sqrt(power((h.lat - v_lat) * 111, 2) + power((h.lon - v_lon) * 111 * cos(radians(v_lat)), 2)) limit 1;
  select hex into p_hex from helikoptere where (kaldesignal = kald or reg = p_reg) order by set desc limit 1;
  p_hex := coalesce(p_hex, lower(coalesce(p_reg, kald, '?')));
  insert into heli_begivenheder (hex, kaldesignal, reg, type, tid, lat, lon, sted, kilde, haendelse_id, sted_type, behandlet)
  values (p_hex, kald, p_reg, 'landet', p_tid, v_lat, v_lon, sted, coalesce(nullif(p_app, ''), 'Pf-upload'), hid, 'felt', true);
  -- Live-pin: behold skadestedsposition indtil den letter igen
  -- SHW… er midlertidigt missionskald: behold Doc/CHXE som kaldesignal hvis vi kender det
  insert into helikoptere (hex, kaldesignal, reg, lat, lon, paa_jorden, set, opdateret, luft)
  values (p_hex,
    case when kald ~* '^SHW' then coalesce(
      (select h.kaldesignal from helikoptere h where h.reg = p_reg and h.kaldesignal ~* '^(DOC0|CHXE)' limit 1),
      kald) else kald end,
    p_reg, v_lat, v_lon, true, p_tid, now(), false)
  on conflict (hex) do update set
    kaldesignal = case
      when excluded.kaldesignal ~* '^SHW' and helikoptere.kaldesignal ~* '^(DOC0|CHXE)'
        then helikoptere.kaldesignal
      else coalesce(excluded.kaldesignal, helikoptere.kaldesignal)
    end,
    reg = coalesce(excluded.reg, helikoptere.reg), lat = excluded.lat, lon = excluded.lon,
    paa_jorden = true, set = excluded.set, opdateret = now(), luft = false, hoejde_ft = null, fart_kt = 0;
  insert into heli_spor (hex, kaldesignal, tid, lat, lon, paa_jorden)
  values (p_hex, kald, p_tid, v_lat, v_lon, true) on conflict do nothing;
  return true;
end $$;

create or replace function heli_fra_besked() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform heli_landing_fra_tekst(new.tekst, new.oprettet, new.app);
  return new;
end $$;

drop trigger if exists heli_fra_besked on haendelser;
create trigger heli_fra_besked after insert on haendelser for each row execute function heli_fra_besked();

revoke execute on function heli_hent(), heli_saml(), heli_sted_saml(), heli_klassificer(), heli_naer_tjek(),
  heli_gem_fly(jsonb, timestamptz, text), heli_landing_fra_tekst(text, timestamptz, text),
  heli_saet_mod(bigint, numeric, numeric, integer), heli_kaldesignaler(), heli_kendt_kald(text)
  from public, anon, authenticated;
revoke execute on function heli_begivenhed(text, text, text, text, timestamptz, double precision, double precision, boolean, text)
  from public, anon, authenticated;

select cron.unschedule(jobname) from cron.job where jobname in (
  'fotovagt-heli', 'fotovagt-heli-hent', 'fotovagt-heli-saml', 'fotovagt-heli-sted', 'fotovagt-heli-naer', 'fotovagt-heli-klass');
select cron.schedule('fotovagt-heli-hent', '* * * * *', $$select heli_hent();$$);
select cron.schedule('fotovagt-heli-saml', '* * * * *', $$select heli_saml();$$);
select cron.schedule('fotovagt-heli-sted', '* * * * *', $$select heli_sted_saml();$$);
select cron.schedule('fotovagt-heli-klass', '* * * * *', $$select heli_klassificer();$$);
select cron.schedule('fotovagt-heli-naer', '* * * * *', $$select heli_naer_tjek();$$);
