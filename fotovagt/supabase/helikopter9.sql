-- Fotovagt 15.70: deaktiverede HEMS-baser (heli_baser.aktiv = false) tæller ikke længere som base.
-- Kør efter helikopter8.sql. Kan køres flere gange.
--
-- Fundet af Cursor Bugbot på #12: heli_klassificer og heli_saet_mod så bort fra aktiv, så en felt-landing
-- nær fx "Base ved Esbjerg" (deaktiveret) blev kaldt baselanding og ikke gav push.
-- Læringen af nye baser tjekker stadig ALLE baser, så en deaktiveret base ikke bliver lært igen.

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
     where s.aktiv and x.d <= 15 and (x.d <= s.radius_km or (v.diff <= 25 and x.d * sin(radians(v.diff)) <= 3))
     order by x.d limit 1;
  end if;
  update heli_begivenheder set sidst_kt = p_kt, sidst_ft = p_ft,
    mod_retning = case when p_kurs is not null and coalesce(p_kt, 0) >= 30 then heli_kompas(p_kurs) end,
    mod_base = base, mod_by = null, mod_km = null, mod_lat = null, mod_lon = null
   where id = b.id;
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

revoke execute on function heli_saet_mod(bigint, numeric, numeric, integer), heli_klassificer() from public, anon, authenticated;
