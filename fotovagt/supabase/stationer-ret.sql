-- Fotovagt 15.60: rettelser til stationerne på kortet, som OpenStreetMap har forkert eller mangler.
-- Gemmes i stationer_rettelser og lægges oven på OSM-data efter hver genindlæsning (stationer_indlaes).
create table if not exists stationer_rettelser (
  id text primary key,              -- OSM-id der rettes (fx "node/2109473691") eller "manuel/…" for en ny station
  t text check (t in ('brand', 'politi', 'ambulance')), n text, a text, op text,
  lat double precision, lon double precision,
  skjul boolean not null default false, note text, oprettet timestamptz not null default now()
);
alter table stationer_rettelser enable row level security;

insert into stationer_rettelser (id, t, n, a, op, lat, lon, note) values
  ('node/2109473691', 'ambulance', 'Falck Viborg (ambulance og autohjælp)', null, 'Falck', null, null, 'Ikke brandstation (oplyst af HRC-Fotos 1/12-2026)'),
  ('manuel/stoholm', 'brand', 'Midtjysk Brand & Redning – Station Stoholm', 'Højlundsvej 2, 7850 Stoholm', 'Midtjysk Brand & Redning', 56.482187, 9.14862, 'Mangler i OpenStreetMap'),
  ('manuel/karup', 'brand', 'Midtjysk Brand & Redning – Station Karup', 'Materielvej 1, 7470 Karup J', 'Midtjysk Brand & Redning', 56.316786, 9.176624, 'Mangler i OpenStreetMap')
on conflict (id) do update set t = excluded.t, n = excluded.n, a = excluded.a, op = excluded.op, lat = excluded.lat, lon = excluded.lon, note = excluded.note;

create or replace function stationer_ret_anvend() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from stationer s using stationer_rettelser r where r.id = s.id and r.skjul;
  update stationer s set t = coalesce(r.t, s.t), n = coalesce(r.n, s.n), a = coalesce(r.a, s.a), op = coalesce(r.op, s.op),
         lat = coalesce(r.lat, s.lat), lon = coalesce(r.lon, s.lon)
    from stationer_rettelser r where r.id = s.id and not r.skjul;
  insert into stationer (id, t, n, a, op, lat, lon)
  select r.id, r.t, r.n, r.a, r.op, r.lat, r.lon from stationer_rettelser r
   where not r.skjul and r.id like 'manuel/%' and r.t is not null and r.lat is not null
  on conflict (id) do update set t = excluded.t, n = excluded.n, a = excluded.a, op = excluded.op, lat = excluded.lat, lon = excluded.lon;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function stationer_ret_anvend() from public, anon, authenticated;

do $do$ declare def text; begin
  def := pg_get_functiondef('public.stationer_indlaes(bigint, text)'::regprocedure);
  if position('stationer_ret_anvend' in def) = 0 then
    def := replace(def, 'perform stationer_ryd_udland();', 'perform stationer_ryd_udland();
  perform stationer_ret_anvend();   -- rettelser (fx manglende/forkerte stationer) lægges oven på');
    execute def;
  end if;
  -- Lær kun en station fra OpenStreetMap, når navnet passer (før: nærmeste brandstation – gav fx "Stoholm" = Falck i Skive)
  def := pg_get_functiondef('public.stedviden_laer()'::regprocedure);
  if position('navn passer' in def) = 0 then
    def := replace(def, $a$    if nst.lat is not null and km_mellem(new.lat, new.lon, nst.lat, nst.lon) < 12 then$a$,
      $a$    -- navn passer: stationens navn skal indeholde stationsnavnet fra meldingen
    if nst.lat is not null and km_mellem(new.lat, new.lon, nst.lat, nst.lon) < 12
       and coalesce(nst.n, '') ilike '%' || split_part(regexp_replace(st, '^(St\.|Station)\s+', '', 'i'), ' ', 1) || '%' then$a$);
    def := replace(def, 'select s.lat, s.lon, s.n into nst from stationer s where s.t = ''brand''',
                        'select s.lat, s.lon, s.n into nst from stationer s where s.t = ''brand'' and length(st) >= 3 and st !~ ''^\d''');
    execute def;
  end if;
end $do$;

select stationer_ret_anvend();

-- Ryd op i lærte stationer fra OSM, der peger på en station i en anden by (eller hvor "stationen" er et klokkeslæt).
-- Generiske navne ("Falck", "Brandstation" …) beholdes – Falck driver mange brandstationer.
delete from stedviden s where s.type = 'station' and s.kilde = 'osm' and s.navn <> 'Mørkøv/Holbæk' and (
  s.navn ~ '^\d' or s.navn = 'Stoholm' or exists (select 1 from stationer st where st.t = 'brand'
     and abs(st.lat - s.lat) < 0.0005 and abs(st.lon - s.lon) < 0.0005 and st.n is not null
     and st.n !~* '^(falck|brandstation|midtjysk brand & redning|nordjyllands beredskab|beredskab fyn)$'
     and st.n not ilike '%' || split_part(regexp_replace(s.navn, '^(St\.|Station)\s+', '', 'i'), ' ', 1) || '%'));
-- De rigtige placeringer
select laer_sted('station', 'Stoholm', null, 56.482187, 9.14862, 'kontor');
select laer_sted('station', 'Karup', null, 56.316786, 9.176624, 'kontor');
