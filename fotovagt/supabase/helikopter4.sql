-- Fotovagt 15.56: forstå lægehelikopterens tur ud fra, HVOR den lander.
--   Mark/vej (ikke hospital/base) = udkald til et ulykkessted (også når den omdirigeres på vej hjem)
--        -> push "🚁 DOC03 landet ved …" + kobling til hændelsen.
--   Hospital efter en landing på mark/vej = patienten er fløjet til hospitalet
--        -> push "🏥 DOC03 fløj patient fra Holsted til Sydvestjysk Sygehus Esbjerg" + linje på hændelsens tidslinje.
--   Hospital uden ulykkessted før (patienttransport) eller base (hjemflyvning) -> ingen push.
-- Push ved letning er fjernet (gav mange beskeder om hjemflyvninger).
-- Hospitalerne kommer fra OpenStreetMap (amenity=hospital), hentet én gang til tabellen hospitaler.
-- Baserne står i heli_baser (de kendte + nye lært, når en helikopter står samme sted over 3 timer).

create table if not exists hospitaler (id text primary key, navn text not null, lat double precision not null, lon double precision not null);
alter table hospitaler enable row level security;
drop policy if exists hosp_laes on hospitaler;
create policy hosp_laes on hospitaler for select to authenticated using (er_bruger());

create table if not exists heli_baser (id serial primary key, navn text not null, lat double precision not null, lon double precision not null,
  radius_km numeric not null default 2, kilde text not null default 'kendt');
alter table heli_baser enable row level security;
drop policy if exists baser_laes on heli_baser;
create policy baser_laes on heli_baser for select to authenticated using (er_bruger());
insert into heli_baser (navn, lat, lon, kilde)
select * from (values
  ('Base Ringsted', 55.4285, 11.8125, 'set af adsb.lol 1/12-2026'),
  ('Base Saltum', 57.3014, 9.7599, 'set af adsb.lol 1/12-2026'),
  ('Base Niebüll (CHXE5)', 54.7943, 8.8450, 'set af adsb.lol 1/12-2026'),
  ('Base Billund (lufthavn)', 55.7403, 9.1518, 'kendt'),
  ('Base Skive (lufthavn)', 56.5502, 9.1730, 'kendt')) v(navn, lat, lon, kilde)
where not exists (select 1 from heli_baser);

alter table heli_begivenheder add column if not exists sted_type text;         -- felt | hospital | base
alter table heli_begivenheder add column if not exists hospital text;
alter table heli_begivenheder add column if not exists fra_begivenhed bigint;   -- hospital-landing: ulykkesstedet patienten kom fra
alter table heli_begivenheder add column if not exists behandlet boolean not null default false;
update heli_begivenheder set behandlet = true where not behandlet;   -- gamle: ingen push

create or replace function heli_afstand(a_lat float8, a_lon float8, b_lat float8, b_lon float8) returns float8
language sql immutable as $$ select sqrt(power((a_lat - b_lat) * 111.2, 2) + power((a_lon - b_lon) * 111.2 * cos(radians(a_lat)), 2)) $$;

-- Klassificér nye landinger (når stedet er slået op), og udløs push/tidslinje
create or replace function heli_klassificer() returns int
language plpgsql security definer set search_path = public as $$
declare b heli_begivenheder; hosp text; base text; fra heli_begivenheder; n int := 0; linje text;
begin
  for b in select * from heli_begivenheder where not behandlet and type = 'landet' and sted_req is null and lat is not null order by tid loop
    select navn into base from heli_baser where heli_afstand(lat, lon, b.lat, b.lon) <= radius_km order by heli_afstand(lat, lon, b.lat, b.lon) limit 1;
    -- Hospitalsområdet (way/relation) foretrækkes frem for enkelte afdelinger; privat- og psykiatriske hospitaler tæller ikke
    select navn into hosp from hospitaler
     where heli_afstand(lat, lon, b.lat, b.lon) <= 0.8 and navn !~* 'privathospital|psykiatri|hospice|tandlæge|plejehjem'
     order by (id like 'node/%'), (navn ~* 'afsnit|afdeling|ambulatori|klinik for|center for'), heli_afstand(lat, lon, b.lat, b.lon) limit 1;
    if hosp is null and coalesce(b.sted, '') ~* 'hospital|sygehus|klinikum|krankenhaus' then hosp := split_part(b.sted, ',', 1); end if;
    if base is not null then
      update heli_begivenheder set sted_type = 'base', hospital = null, behandlet = true where id = b.id;
    elsif hosp is not null then
      -- Kom den fra et ulykkessted? Seneste landing på mark/vej inden for 3 timer, uden hospital/base imellem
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
      if b.tid > now() - interval '20 minutes' and b.kilde = 'adsb.lol' then
        perform net.http_post(url := 'https://uhhfqojbbslfcivykcxx.supabase.co/functions/v1/push',
          body := jsonb_build_object('heli_landet', b.id), headers := intern_headers());
      end if;
    end if;
    n := n + 1;
  end loop;
  -- Lær baser: står en helikopter samme sted over 3 timer (ikke ved hospital), er det en base
  insert into heli_baser (navn, lat, lon, kilde)
  select 'Base ved ' || coalesce(nullif(trim(split_part(sl.sted, ',', 2)), ''), sl.sted, sl.kaldesignal), sl.lat, sl.lon, 'lært ' || to_char(now(), 'DD/MM-YYYY')
    from helikoptere x
    join lateral (select * from heli_begivenheder e where e.hex = x.hex and e.type = 'landet' order by e.tid desc limit 1) sl on true
   where not x.luft and x.set < now() - interval '3 hours' and sl.sted_type = 'felt' and sl.lat is not null
     and not exists (select 1 from heli_baser s where heli_afstand(s.lat, s.lon, sl.lat, sl.lon) <= s.radius_km);
  return n;
end $$;
revoke execute on function heli_klassificer() from public, anon, authenticated;

-- Pf-landinger (112Meldinger/Pf-upload) er klassificeret med det samme (stedet står i beskeden)
-- Ingen push ved letning længere
do $do$ declare def text; begin
  def := pg_get_functiondef('public.heli_sted_saml()'::regprocedure);
  def := replace(def, $a$      perform net.http_post(url := 'https://uhhfqojbbslfcivykcxx.supabase.co/functions/v1/push',
        body := jsonb_build_object('heli', r.id), headers := intern_headers())
        from heli_begivenheder where id = r.id and type = 'lettet' and not push_sendt;
$a$, '');
  execute def;
  -- En landing kan kobles til en "Lægehelikopter landet"-hændelse (Pf), men en rigtig hændelse foretrækkes
  foreach def in array array[pg_get_functiondef('public.heli_begivenhed(text, text, text, text, timestamptz, double precision, double precision, boolean)'::regprocedure),
                             pg_get_functiondef('public.heli_landing_fra_tekst(text, timestamptz, text)'::regprocedure)] loop
    def := replace(def, $a$ and h.titel !~* 'helikopter'$a$, '');
    def := replace(def, $a$order by sqrt($a$, $a$order by (h.titel ~* 'helikopter'), sqrt($a$);
    execute def;
  end loop;
end $do$;

select cron.unschedule(jobname) from cron.job where jobname = 'fotovagt-heli-klass';
select cron.schedule('fotovagt-heli-klass', '* * * * *', $$select heli_klassificer();$$);

-- Hospitalerne (gentag sjældent, fx en gang om året – Overpass er en delt, gratis tjeneste):
-- 1) select net.http_get(url := 'https://overpass-api.de/api/interpreter', params := jsonb_build_object('data',
--      '[out:json][timeout:60];(nwr["amenity"="hospital"](54.55,8.0,57.8,12.7);nwr["amenity"="hospital"](54.95,14.6,55.35,15.2);nwr["amenity"="hospital"](54.6,8.5,54.95,9.6););out center tags;'),
--      headers := '{"User-Agent":"Fotovagt/15"}'::jsonb, timeout_milliseconds := 100000);
-- 2) insert into hospitaler (id, navn, lat, lon)
--      select e->>'type' || '/' || (e->>'id'), coalesce(e->'tags'->>'name', 'Hospital'), coalesce((e->>'lat')::float8, (e->'center'->>'lat')::float8),
--             coalesce((e->>'lon')::float8, (e->'center'->>'lon')::float8)
--        from net._http_response r, jsonb_array_elements(r.content::jsonb->'elements') e where r.id = <id fra trin 1>
--      on conflict (id) do update set navn = excluded.navn, lat = excluded.lat, lon = excluded.lon;
