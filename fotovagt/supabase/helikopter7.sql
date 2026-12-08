-- Fotovagt 15.67: HEMS-baser med adresse + hjem-Doc; FlyItalyADSB som ekstra kilde.
-- Baser: Skive/Billund/Ringsted/Saltum (+ Niebüll). Doc↔base seedet fra flyvemønstre.
-- FlyItaly: samme ADSBx-v2-format som adsb.lol. Nøgle i intern.flyitaly_noegle.

alter table heli_baser add column if not exists adresse text;
alter table heli_baser add column if not exists hjem_doc text;
alter table heli_baser add column if not exists aktiv boolean not null default true;

-- Opdatér kun de officielle baser (ikke "Base ved … Skive"-lærte rækker)
update heli_baser set
  navn = 'Base Skive', adresse = 'Folmentoftvej, Lundbro, 7800 Skive',   -- Skive HEMS Heliport (EKSK), ikke lufthavnen
  lat = 56.5573, lon = 8.9758, hjem_doc = 'DOC04', kilde = 'ourairports EKSK', aktiv = true
where navn in ('Base Skive', 'Base Skive (lufthavn)');

update heli_baser set
  navn = 'Base Billund', adresse = 'Firhøjevej 20, 7190 Billund',
  lat = 55.7403, lon = 9.1518, hjem_doc = 'DOC03', kilde = 'nlaas.no', aktiv = true
where navn in ('Base Billund', 'Base Billund (lufthavn)');

update heli_baser set
  navn = 'Base Ringsted', adresse = 'Haslevvej 54, 4100 Ringsted',
  lat = 55.4285, lon = 11.8125, hjem_doc = 'DOC02', kilde = 'nlaas.no', aktiv = true
where navn = 'Base Ringsted';

update heli_baser set
  navn = 'Base Saltum', adresse = 'Ingstrupvej 46c, 9700 Brønderslev',
  lat = 57.3014, lon = 9.7599, hjem_doc = 'DOC05', kilde = 'nlaas.no', aktiv = true
where navn = 'Base Saltum';

update heli_baser set
  navn = 'Base Niebüll (CHXE5)', adresse = 'Klanxbüller Straße, 25899 Niebüll, Tyskland',
  lat = 54.7943, lon = 8.8450, hjem_doc = 'CHXE5', kilde = 'kendt', aktiv = true
where navn ilike 'Base Niebüll%';

-- Indsæt hvis en mangler (fx frisk DB)
insert into heli_baser (navn, lat, lon, adresse, hjem_doc, kilde, aktiv)
select v.* from (values
  ('Base Skive', 56.5573, 8.9758, 'Folmentoftvej, Lundbro, 7800 Skive', 'DOC04', 'ourairports EKSK', true),
  ('Base Billund', 55.7403, 9.1518, 'Firhøjevej 20, 7190 Billund', 'DOC03', 'nlaas.no', true),
  ('Base Ringsted', 55.4285, 11.8125, 'Haslevvej 54, 4100 Ringsted', 'DOC02', 'nlaas.no', true),
  ('Base Saltum', 57.3014, 9.7599, 'Ingstrupvej 46c, 9700 Brønderslev', 'DOC05', 'nlaas.no', true),
  ('Base Niebüll (CHXE5)', 54.7943, 8.8450, 'Klanxbüller Straße, 25899 Niebüll, Tyskland', 'CHXE5', 'kendt', true)
) as v(navn, lat, lon, adresse, hjem_doc, kilde, aktiv)
where not exists (
  select 1 from heli_baser b where b.navn = v.navn or b.hjem_doc = v.hjem_doc
);

-- Støj først; derefter én aktiv pin pr. officielt navn (laveste id) – undgå at genaktivere dubletter
update heli_baser set aktiv = false where kilde like 'lært%' or navn ilike 'Base ved%';
update heli_baser b set aktiv = (b.id = (
  select min(b2.id) from heli_baser b2 where b2.navn = b.navn
))
where b.navn in ('Base Skive', 'Base Billund', 'Base Ringsted', 'Base Saltum', 'Base Niebüll (CHXE5)');
update heli_baser b set aktiv = false
where b.hjem_doc is not null
  and b.navn not in ('Base Skive', 'Base Billund', 'Base Ringsted', 'Base Saltum', 'Base Niebüll (CHXE5)');

alter table intern add column if not exists flyitaly_noegle text;

-- FlyItalyADSB: DK-boks (samme lat/lon-vindue som heli_gem_fly). Nøgle gratis via My API / Claude MCP.
-- base_url uden trailing / = bruges som den er (boks); med / = kaldesignaler tilføjes.
insert into heli_kilder (id, navn, base_url, aktiv)
values (3, 'FlyItalyADSB', 'https://api.flyitalyadsb.com/v2/box/54.4/57.9/7.8/15.4', true)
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

revoke execute on function heli_hent() from public, anon, authenticated;

-- heli_saml: saml svar fra ALLE aktive heli_kilder (ikke kun heli_koe/id 1).
-- Live DB havde allerede denne variant; behold den i repo, så FlyItaly også lander i helikoptere.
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
    -- Svar endnu ikke klar (heli_hent + separat saml-cron kører begge hvert minut)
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
      -- ADSBx-kompatible stier: now i ms. Native /v2 (FlyItaly-boks): sekunder (evt. med decimaler).
      -- Uden denne skelnen lander boks-svar i 1970 og slettes som gamle.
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

revoke execute on function heli_saml() from public, anon, authenticated;
