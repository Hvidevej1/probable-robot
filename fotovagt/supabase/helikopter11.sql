-- Fotovagt 15.75: airplanes.live er fjernet helt som kilde (aldrig aktiv i heli_kilder).
-- Kør efter helikopter10.sql. Kan køres flere gange.
do $do$
declare f text;
begin
  f := pg_get_functiondef('heli_hent'::regproc);
  f := replace(f, $a$'api.adsb.lol', 'opendata.adsb.fi', 'api.flyitalyadsb.com', 'api.airplanes.live'$a$,
                  $b$'api.adsb.lol', 'opendata.adsb.fi', 'api.flyitalyadsb.com'$b$);
  if f ilike '%airplanes%' then raise exception 'heli_hent: mønster ikke fundet'; end if;
  execute f;
  f := pg_get_functiondef('heli_klassificer'::regproc);
  f := replace(f, $a$('adsb.lol', 'adsb.fi', 'airplanes.live', 'FlyItalyADSB')$a$, $b$('adsb.lol', 'adsb.fi', 'FlyItalyADSB')$b$);
  if f ilike '%airplanes%' then raise exception 'heli_klassificer: mønster ikke fundet'; end if;
  execute f;
end $do$;
delete from heli_kilder where base_url ilike '%airplanes.live%' or navn ilike 'airplanes%';
revoke execute on function heli_hent(), heli_klassificer() from public, anon, authenticated;
