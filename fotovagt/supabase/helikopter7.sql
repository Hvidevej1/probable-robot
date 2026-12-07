-- Fotovagt 15.67: HEMS-baser med adresse + hjem-Doc; FlyItalyADSB som ekstra kilde.
-- Baser: Skive/Billund/Ringsted/Saltum (+ Niebüll). Doc↔base seedet fra flyvemønstre.
-- FlyItaly: samme ADSBx-v2-format som adsb.lol. Nøgle i intern.flyitaly_noegle.

alter table heli_baser add column if not exists adresse text;
alter table heli_baser add column if not exists hjem_doc text;
alter table heli_baser add column if not exists aktiv boolean not null default true;

-- Opdatér kendte baser (adresse fra Norsk Luftambulanse; hjem_doc fra ADS-B-mønster)
update heli_baser set
  navn = 'Base Skive', adresse = 'Killesmosevej 1, 7800 Skive',
  lat = 56.5502, lon = 9.1730, hjem_doc = 'DOC04', kilde = 'nlaas.no', aktiv = true
where navn ilike '%Skive%';

update heli_baser set
  navn = 'Base Billund', adresse = 'Firhøjevej 20, 7190 Billund',
  lat = 55.7403, lon = 9.1518, hjem_doc = 'DOC03', kilde = 'nlaas.no', aktiv = true
where navn ilike '%Billund%';

update heli_baser set
  navn = 'Base Ringsted', adresse = 'Haslevvej 54, 4100 Ringsted',
  lat = 55.4285, lon = 11.8125, hjem_doc = 'DOC02', kilde = 'nlaas.no', aktiv = true
where navn ilike '%Ringsted%';

update heli_baser set
  navn = 'Base Saltum', adresse = 'Ingstrupvej 46c, 9700 Brønderslev',
  lat = 57.3014, lon = 9.7599, hjem_doc = 'DOC05', kilde = 'nlaas.no', aktiv = true
where navn ilike '%Saltum%';

update heli_baser set
  navn = 'Base Niebüll (CHXE5)', adresse = 'Klanxbüller Straße, 25899 Niebüll, Tyskland',
  lat = 54.7943, lon = 8.8450, hjem_doc = 'CHXE5', kilde = 'kendt', aktiv = true
where navn ilike '%Nieb%';

-- Indsæt hvis en mangler (fx frisk DB)
insert into heli_baser (navn, lat, lon, adresse, hjem_doc, kilde, aktiv)
select v.* from (values
  ('Base Skive', 56.5502, 9.1730, 'Killesmosevej 1, 7800 Skive', 'DOC04', 'nlaas.no', true),
  ('Base Billund', 55.7403, 9.1518, 'Firhøjevej 20, 7190 Billund', 'DOC03', 'nlaas.no', true),
  ('Base Ringsted', 55.4285, 11.8125, 'Haslevvej 54, 4100 Ringsted', 'DOC02', 'nlaas.no', true),
  ('Base Saltum', 57.3014, 9.7599, 'Ingstrupvej 46c, 9700 Brønderslev', 'DOC05', 'nlaas.no', true),
  ('Base Niebüll (CHXE5)', 54.7943, 8.8450, 'Klanxbüller Straße, 25899 Niebüll, Tyskland', 'CHXE5', 'kendt', true)
) as v(navn, lat, lon, adresse, hjem_doc, kilde, aktiv)
where not exists (
  select 1 from heli_baser b where b.hjem_doc = v.hjem_doc or b.navn ilike '%' || split_part(v.navn, ' ', 2) || '%'
);

-- Støjende lærte "baser" der ikke er rigtige HEMS-baser
update heli_baser set aktiv = false where kilde like 'lært%' and hjem_doc is null;

alter table intern add column if not exists flyitaly_noegle text;

-- FlyItalyADSB: ADS-B Exchange v2-kompatibel sti (samme JSON som adsb.lol)
insert into heli_kilder (id, navn, base_url, aktiv)
values (3, 'FlyItalyADSB', 'https://api.flyitalyadsb.com/api/aircraft/v2/callsign/', true)
on conflict (id) do update set navn = excluded.navn, base_url = excluded.base_url, aktiv = true;

-- Slå hjemmebase op for et Doc-kaldesignal / reg
create or replace function heli_hjemmebase(p_kald text, p_reg text default null)
returns table (navn text, adresse text, lat float8, lon float8, hjem_doc text)
language sql stable set search_path = public as $$
  select b.navn, b.adresse, b.lat, b.lon, b.hjem_doc
  from heli_baser b
  where b.aktiv and (
    b.hjem_doc = upper(trim(p_kald))
    or (p_reg is not null and exists (
      select 1 from helikoptere h where h.reg = p_reg and h.kaldesignal = b.hjem_doc
    ))
  )
  order by (b.hjem_doc = upper(trim(p_kald))) desc
  limit 1;
$$;

revoke execute on function heli_hjemmebase(text, text) from public, anon, authenticated;

-- Sikkerhed: heli_kilder må ikke kunne ændres af klienter (ellers kan base_url stjæle API-nøgler / SSRF)
alter table heli_kilder enable row level security;
drop policy if exists heli_kilder_laes on heli_kilder;
-- Ingen policy for authenticated/anon = ingen adgang via PostgREST
revoke all on table heli_kilder from public, anon, authenticated;

-- heli_hent: kun send nøgler til allowlistede værter (ikke vilkårlig base_url)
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
    url := kilde.base_url || kald;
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

revoke execute on function heli_hent() from public, anon, authenticated;
