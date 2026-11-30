-- Fotovagt 15.50: helikopternes historik og landinger (fanen "🚁 Helikoptere" på kontoret).
-- heli_spor: hver position, adsb.lol giver (hvert 2. minut med nøgle), gemmes i 30 dage.
-- heli_begivenheder: "landet" og "lettet". Landing = på jorden eller under 300 fod og under 30 knob efter at have
-- været i luften – eller signalet forsvinder lavt (under 2.000 fod), hvilket er normalt tæt på jorden.
-- Stedet slås op hos OpenStreetMap (Nominatim), og en hændelse inden for 15 km og 2 timer kobles på.
alter table helikoptere add column if not exists luft boolean not null default false;

create table if not exists heli_spor (
  id bigint generated always as identity primary key,
  hex text not null, kaldesignal text, tid timestamptz not null,
  lat double precision not null, lon double precision not null, hoejde_ft int, fart_kt numeric, paa_jorden boolean
);
create unique index if not exists heli_spor_unik on heli_spor (hex, tid);
create index if not exists heli_spor_tid on heli_spor (tid);
alter table heli_spor enable row level security;
drop policy if exists heli_spor_laes on heli_spor;
create policy heli_spor_laes on heli_spor for select to authenticated using (er_bruger());

create table if not exists heli_begivenheder (
  id bigint generated always as identity primary key,
  hex text not null, kaldesignal text, reg text,
  type text not null check (type in ('landet', 'lettet')),
  tid timestamptz not null, lat double precision, lon double precision,
  anslaaet boolean not null default false,          -- signalet forsvandt lavt: landingsstedet er det sidst kendte
  sted text, sted_req bigint, haendelse_id uuid references haendelser on delete set null
);
create index if not exists heli_beg_tid on heli_begivenheder (tid desc);
alter table heli_begivenheder enable row level security;
drop policy if exists heli_beg_laes on heli_begivenheder;
create policy heli_beg_laes on heli_begivenheder for select to authenticated using (er_bruger());
do $$ begin alter publication supabase_realtime add table heli_begivenheder; exception when others then null; end $$;

-- Registrér en begivenhed: slå stedet op og find hændelsen, helikopteren sandsynligvis fløj til
create or replace function heli_begivenhed(p_hex text, p_kald text, p_reg text, p_type text, p_tid timestamptz,
  p_lat double precision, p_lon double precision, p_anslaaet boolean) returns void
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  if p_type = 'landet' then
    select h.id into hid from haendelser h
     where h.lat is not null and h.oprettet between p_tid - interval '2 hours' and p_tid + interval '10 minutes'
       and h.status <> 'annulleret' and h.titel !~* 'helikopter'
       and sqrt(power((h.lat - p_lat) * 111, 2) + power((h.lon - p_lon) * 111 * cos(radians(p_lat)), 2)) < 15
     order by sqrt(power((h.lat - p_lat) * 111, 2) + power((h.lon - p_lon) * 111 * cos(radians(p_lat)), 2)) limit 1;
  end if;
  insert into heli_begivenheder (hex, kaldesignal, reg, type, tid, lat, lon, anslaaet, haendelse_id, sted_req)
  values (p_hex, p_kald, p_reg, p_type, p_tid, p_lat, p_lon, p_anslaaet, hid,
    net.http_get('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&addressdetails=1&accept-language=da&lat='
      || round(p_lat::numeric, 5) || '&lon=' || round(p_lon::numeric, 5),
      headers := '{"User-Agent":"Fotovagt/15 (supabase database)"}'::jsonb, timeout_milliseconds := 15000));
end $$;

-- Stednavn: hospital/landingsplads med navn, ellers vej + by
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

create or replace function heli_saml() returns int
language plpgsql security definer set search_path = public as $$
declare r record; a jsonb; n int := 0; nu timestamptz; gl helikoptere; t timestamptz; lav boolean; hft int; kt numeric; jord boolean;
begin
  select q.req_id, s.status_code, s.content into r from heli_koe q join net._http_response s on s.id = q.req_id where q.id = 1;
  if r.req_id is null or r.status_code is distinct from 200 then return 0; end if;
  nu := to_timestamp(((r.content::jsonb->>'now')::numeric) / 1000);
  for a in select x from jsonb_array_elements(r.content::jsonb->'ac') x
    where trim(x->>'flight') ~ '^(DOC0[0-9]|CHXE5)$'   -- CHXE5 = Christoph Europa 5 (Niebüll, flyver også i Sønderjylland) and (x->>'lat')::numeric between 54.4 and 57.9 and (x->>'lon')::numeric between 7.8 and 15.4
  loop
    t := nu - make_interval(secs => coalesce((a->>'seen_pos')::numeric, 0));
    hft := case when a->>'alt_baro' ~ '^-?\d+$' then (a->>'alt_baro')::int end;
    kt := (a->>'gs')::numeric; jord := a->>'alt_baro' = 'ground';
    lav := jord or (coalesce(hft, 0) < 300 and coalesce(kt, 0) < 30);
    select * into gl from helikoptere where hex = a->>'hex';
    insert into helikoptere (hex, kaldesignal, reg, type, lat, lon, hoejde_ft, fart_kt, kurs, paa_jorden, set, opdateret, luft)
    values (a->>'hex', trim(a->>'flight'), a->>'r', a->>'t', (a->>'lat')::float8, (a->>'lon')::float8, hft, kt, (a->>'track')::numeric, jord, t, now(), not lav)
    on conflict (hex) do update set kaldesignal = excluded.kaldesignal, reg = coalesce(excluded.reg, helikoptere.reg),
      type = coalesce(excluded.type, helikoptere.type), lat = excluded.lat, lon = excluded.lon, hoejde_ft = excluded.hoejde_ft,
      fart_kt = excluded.fart_kt, kurs = excluded.kurs, paa_jorden = excluded.paa_jorden, set = excluded.set, opdateret = now(), luft = excluded.luft;
    insert into heli_spor (hex, kaldesignal, tid, lat, lon, hoejde_ft, fart_kt, paa_jorden)
    values (a->>'hex', trim(a->>'flight'), t, (a->>'lat')::float8, (a->>'lon')::float8, hft, kt, jord) on conflict do nothing;
    -- Landet / lettet
    if lav and gl.hex is not null and gl.luft then
      perform heli_begivenhed(a->>'hex', trim(a->>'flight'), coalesce(a->>'r', gl.reg), 'landet', t, (a->>'lat')::float8, (a->>'lon')::float8, false);
    elsif not lav and coalesce(kt, 0) >= 40 and gl.hex is not null and (not gl.luft or gl.set < t - interval '30 minutes') then
      perform heli_begivenhed(a->>'hex', trim(a->>'flight'), coalesce(a->>'r', gl.reg), 'lettet', t, (a->>'lat')::float8, (a->>'lon')::float8, false);
    end if;
    n := n + 1;
  end loop;
  -- Signalet forsvandt lavt i luften: anslået landing på sidst kendte position
  for gl in select * from helikoptere where luft and set < now() - interval '8 minutes' and coalesce(hoejde_ft, 0) < 2000 loop
    perform heli_begivenhed(gl.hex, gl.kaldesignal, gl.reg, 'landet', gl.set, gl.lat, gl.lon, true);
    update helikoptere set luft = false where hex = gl.hex;
  end loop;
  update helikoptere set luft = false where luft and set < now() - interval '30 minutes';   -- højt oppe og væk (fx til Norge)
  delete from helikoptere where set < now() - interval '6 hours';
  delete from heli_spor where tid < now() - interval '30 days';
  update heli_koe set req_id = null where id = 1;
  return n;
end $$;

revoke execute on function heli_saml(), heli_begivenhed(text, text, text, text, timestamptz, double precision, double precision, boolean), heli_sted_saml() from public, anon, authenticated;
select cron.unschedule(jobname) from cron.job where jobname = 'fotovagt-heli-sted';
select cron.schedule('fotovagt-heli-sted', '* * * * *', $$select heli_sted_saml();$$);

-- Pf-uploads "🚁🛬 Lægehelikopter landet" (med sted og koordinater) tæller også som landinger.
-- Samme helikopter landet inden for 15 min fra to kilder registreres kun én gang.
alter table heli_begivenheder add column if not exists kilde text not null default 'adsb.lol';
create or replace function heli_landing_fra_tekst(t text, p_tid timestamptz, p_app text) returns boolean
language plpgsql security definer set search_path = public as $$
declare kald text; p_reg text; v_lat float8; v_lon float8; sted text; hid uuid;
begin
  if coalesce(t, '') !~* 'helikopter landet' then return false; end if;
  p_reg := substring(t from '\n([A-Z]{1,2}-[A-Z0-9]{3,5})\s');
  kald := substring(t from '·\s*([A-Z0-9]{3,8})\s*(?:\n|$)');
  v_lat := substring(t from 'q=(-?\d+\.\d+),')::float8; v_lon := substring(t from 'q=-?\d+\.\d+,(-?\d+\.\d+)')::float8;
  sted := trim(substring(t from 'Sted:\s*([^\n]+)'));
  if v_lat is null or exists (select 1 from heli_begivenheder b where b.type = 'landet' and (b.kaldesignal = kald or b.reg = p_reg)
       and b.tid between p_tid - interval '15 minutes' and p_tid + interval '15 minutes') then return false; end if;
  select h.id into hid from haendelser h
   where h.lat is not null and h.oprettet between p_tid - interval '2 hours' and p_tid + interval '10 minutes'
     and h.status <> 'annulleret' and h.titel !~* 'helikopter'
     and sqrt(power((h.lat - v_lat) * 111, 2) + power((h.lon - v_lon) * 111 * cos(radians(v_lat)), 2)) < 15
   order by sqrt(power((h.lat - v_lat) * 111, 2) + power((h.lon - v_lon) * 111 * cos(radians(v_lat)), 2)) limit 1;
  insert into heli_begivenheder (hex, kaldesignal, reg, type, tid, lat, lon, sted, kilde, haendelse_id)
  values (coalesce(p_reg, kald, '?'), kald, p_reg, 'landet', p_tid, v_lat, v_lon, sted, coalesce(nullif(p_app, ''), 'Pf-upload'), hid);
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
revoke execute on function heli_fra_besked(), heli_landing_fra_tekst(text, timestamptz, text) from public, anon, authenticated;
-- De beskeder, der allerede er kommet
select count(*) filter (where heli_landing_fra_tekst(tekst, oprettet, app)) from (select * from haendelser where tekst ~* 'helikopter landet' order by oprettet) x;

-- ADS-B-landing lige efter en Pf-landing (eller omvendt) registreres ikke to gange
do $do$ declare def text; begin
  def := pg_get_functiondef('public.heli_begivenhed(text, text, text, text, timestamptz, double precision, double precision, boolean)'::regprocedure);
  if position('15 minutes' in def) = 0 then
    def := replace(def, $a$  if p_type = 'landet' then
    select h.id$a$, $a$  if p_type = 'landet' and exists (select 1 from heli_begivenheder b where b.type = 'landet'
       and (b.kaldesignal = p_kald or b.reg = p_reg) and b.tid between p_tid - interval '15 minutes' and p_tid + interval '15 minutes') then return; end if;
  if p_type = 'landet' then
    select h.id$a$);
    execute def;
  end if;
end $do$;
