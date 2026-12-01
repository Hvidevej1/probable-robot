-- Lægehelikopter: færre gæt, flere målinger (efter helikopter5.sql)
-- 1/12 viste, at "første by fremme på kursen" var for usikkert: DOC03 forsvandt kl. 22.51 3,4 km nord for
-- basen i Billund i 625 ft på vej mod basen, men blev kaldt "formentlig landet ved Egtved" (20 km væk).
--  1. Ingen by-gæt. Forsvinder signalet, gemmer vi sidste kendte punkt, fart, højde og retning – intet andet.
--  2. Ligger en kendt base højst 15 km fremme på kursen (højst 25° fra kursen og 3 km fra linjen), regnes det
--     som hjemflyvning: sted_type = 'base', ingen push.
--  3. Baser læres ikke længere fra anslåede landinger (Gadbjerg og Tilst var fejl).
--  4. adsb.lol hentes hvert minut, når en helikopter er i luften, ellers hvert 3. minut, og aldrig mere
--     end 950 kald i døgnet (nøglens grænse er 1.000).

alter table heli_begivenheder add column if not exists mod_base text;   -- kendt base fremme på kursen
alter table heli_koe add column if not exists kald_dato date, add column if not exists kald_antal int not null default 0;

create or replace function heli_saet_mod(p_id bigint, p_kurs numeric, p_kt numeric, p_ft int) returns void
language plpgsql security definer set search_path to 'public' as $$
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

-- heli_klassificer: base fremme på kursen tæller som base; lær ikke baser fra anslåede landinger
do $do$
declare f text;
begin
  f := pg_get_functiondef('heli_klassificer'::regproc);
  if f not like '%mod_base%' then
    f := replace(f, $a$    if base is not null then$a$,
      $b$    if base is null then base := b.mod_base; end if;
    if base is not null then$b$);
    f := replace(f, $a$and sl.sted_type = 'felt' and sl.lat is not null$a$,
      $b$and sl.sted_type = 'felt' and sl.lat is not null and not sl.anslaaet$b$);
    if f not like '%b.mod_base%' or f not like '%not sl.anslaaet%' then raise exception 'heli_klassificer: mønster ikke fundet'; end if;
    execute f;
  end if;
end $do$;

-- heli_hent: hvert minut når en helikopter er i luften, ellers hvert 3. minut; højst 950 kald i døgnet
create or replace function heli_hent() returns void
language plpgsql security definer set search_path to 'public' as $$
declare k text; h jsonb := '{"User-Agent":"Fotovagt/15 https://vagt.hrc-fotos.dk"}'; m int := extract(minute from now())::int;
  i_luften boolean; dag date := (now() at time zone 'Europe/Copenhagen')::date; antal int;
begin
  select adsb_noegle into k from intern where id = 1;
  select case when kald_dato = dag then kald_antal else 0 end into antal from heli_koe where id = 1;
  i_luften := exists (select 1 from helikoptere x where (x.luft or x.set > now() - interval '10 minutes') and x.set > now() - interval '30 minutes');
  if k is null then
    if m % 3 <> 0 then return; end if;                         -- uden nøgle: 480 kald/døgn (grænsen er 500)
  elsif coalesce(antal, 0) >= 950 then return;                 -- nøglens grænse er 1.000 kald/døgn
  elsif not i_luften and m % 3 <> 0 then return;                   -- ingen i luften: hvert 3. minut
  elsif i_luften and coalesce(antal, 0) >= 800 and m % 2 <> 0 then return;  -- mange kald i dag: skru ned
  end if;
  if k is not null then h := h || jsonb_build_object('x-api-key', k); end if;
  perform heli_saml();   -- behandl forrige svar, før det overskrives af det nye kald
  insert into heli_koe (id, req_id, sendt, kald_dato, kald_antal)
  values (1, net.http_get('https://api.adsb.lol/v2/point/56.0/11.0/250', headers := h, timeout_milliseconds := 15000), now(), dag, 1)
  on conflict (id) do update set req_id = excluded.req_id, sendt = now(), kald_dato = dag,
    kald_antal = case when heli_koe.kald_dato = dag then heli_koe.kald_antal + 1 else 1 end;
end $$;

-- Ryd op i fejl fra 1/12
delete from heli_baser where kilde like 'lært%' and navn in ('Base ved 7321 Gadbjerg', 'Base ved 8381 Tilst');
select heli_saet_mod(57, 358, 155, 1000);   -- DOC03 21.54 syd for Ikast: kun "signal tabt på vej mod nord"
select heli_saet_mod(59, 169, 84, 625);     -- DOC03 22.51: Billund-basen 3,4 km fremme
update heli_begivenheder set sted_type = 'base' where id = 59;

-- By-gættet fra helikopter5.sql er droppet: bylisten slettes
drop table if exists heli_byer;
