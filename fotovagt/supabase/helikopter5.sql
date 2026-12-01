-- Lægehelikopter: hvor var den på vej hen, da signalet forsvandt?
-- ADS-B-dækningen er dårlig i lav højde. DOC03 forsvandt 1/12 kl. 21.54 syd for Ikast i 1.000 ft og 155 kt
-- med kurs nord og landede ved Nordre Skole i Ikast – men blev registreret som "landet" ved Dørslundvej
-- (sidst kendte punkt). Når signalet forsvinder i fart (>= 60 kt), finder vi nu første by af en vis størrelse
-- fremme på kursen og gemmer den som "mod_by". AFLØST af helikopter6.sql (by-gættet var for usikkert).

create table if not exists heli_byer (
  navn text not null, lat double precision not null, lon double precision not null, indb int,
  primary key (navn, lat, lon)
);
alter table heli_byer enable row level security;

alter table heli_begivenheder
  add column if not exists mod_by text,                 -- første by fremme på kursen, da signalet forsvandt i fart
  add column if not exists mod_km numeric,              -- afstand fra sidst kendte punkt
  add column if not exists mod_retning text,            -- kompasretning (nord, nordøst …)
  add column if not exists mod_lat double precision,
  add column if not exists mod_lon double precision,
  add column if not exists sidst_kt numeric,            -- fart og højde i sidste kendte punkt
  add column if not exists sidst_ft int;

create or replace function heli_kompas(grader numeric) returns text language sql immutable as $$
  select (array['nord','nordøst','øst','sydøst','syd','sydvest','vest','nordvest'])[(round(((grader % 360) + 360) % 360 / 45)::int % 8) + 1]
$$;

-- Første by (helst >= 1.000 indbyggere) 3–35 km fremme, højst 20° fra kursen og højst 3 km fra linjen
create or replace function heli_saet_mod(p_id bigint, p_kurs numeric, p_kt numeric, p_ft int) returns void
language plpgsql security definer set search_path to 'public' as $$
declare b heli_begivenheder; m record; hid uuid;
begin
  select * into b from heli_begivenheder where id = p_id;
  if b.id is null or p_kurs is null then return; end if;
  update heli_begivenheder set sidst_kt = p_kt, sidst_ft = p_ft where id = b.id;
  if coalesce(p_kt, 0) < 60 then return; end if;
  select y.navn, y.lat, y.lon, y.indb, x.d, x.br into m
    from heli_byer y
    cross join lateral (select heli_afstand(b.lat, b.lon, y.lat, y.lon) d,
      degrees(atan2((y.lon - b.lon) * cos(radians(b.lat)) * 111.32, (y.lat - b.lat) * 110.57)) br) x
    cross join lateral (select abs(((x.br - p_kurs)::numeric + 540) % 360 - 180) diff) v
   where x.d between 3 and 35 and v.diff <= 20 and x.d * sin(radians(v.diff)) <= 3
   order by (y.indb >= 1000) desc, x.d limit 1;
  if m.navn is null then
    update heli_begivenheder set mod_retning = heli_kompas(p_kurs) where id = b.id;
    return;
  end if;
  if b.haendelse_id is null then
    select h.id into hid from haendelser h
     where h.lat is not null and h.oprettet between b.tid - interval '2 hours' and b.tid + interval '15 minutes'
       and h.status <> 'annulleret' and heli_afstand(h.lat, h.lon, m.lat, m.lon) < 6
     order by heli_afstand(h.lat, h.lon, m.lat, m.lon) limit 1;
  end if;
  update heli_begivenheder set mod_by = m.navn, mod_km = round(m.d::numeric, 1), mod_retning = heli_kompas(p_kurs),
    mod_lat = m.lat, mod_lon = m.lon, haendelse_id = coalesce(haendelse_id, hid) where id = b.id;
end $$;

-- heli_saml: kald heli_saet_mod når signalet er forsvundet
do $do$
declare f text;
begin
  f := pg_get_functiondef('heli_saml'::regproc);
  if f not like '%heli_saet_mod%' then
    f := replace(f,
      $a$    perform heli_begivenhed(gl.hex, gl.kaldesignal, gl.reg, 'landet', gl.set, gl.lat, gl.lon, true);$a$,
      $b$    perform heli_begivenhed(gl.hex, gl.kaldesignal, gl.reg, 'landet', gl.set, gl.lat, gl.lon, true);
    perform heli_saet_mod(e.id, gl.kurs, gl.fart_kt, gl.hoejde_ft) from heli_begivenheder e
      where e.hex = gl.hex and e.type = 'landet' and e.anslaaet and e.tid = gl.set;$b$);
    if f not like '%heli_saet_mod%' then raise exception 'heli_saml: mønster ikke fundet'; end if;
    execute f;
  end if;
end $do$;

-- DOC03 1/12 kl. 21.54 (Ikast): sidste punkter 55.9176,9.1579 -> 55.9972,9.1544 = kurs ca. 358°, 155 kt, 1.000 ft
select heli_saet_mod(57, 358, 155, 1000);
