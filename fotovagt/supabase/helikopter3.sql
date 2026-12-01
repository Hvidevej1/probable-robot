-- Fotovagt 15.52: push når en lægehelikopter letter, og eskalering af hændelser i nærheden af en landing.
--  1. "Lettet": push til kontoret og ledige fotografer inden for 60 km (sendes, når stedet er slået op).
--     En helikopter, der ikke er set i 6 timer (stået på jorden), registreres også, når den letter igen.
--  2. Landet (ikke ved hospital/lufthavn): aktive hændelser inden for 10 km fra 90 min før til 60 min efter
--     landingen får "Stor hændelse?" (samme eskalering som mange enheder/assistancer, med push til kontoret).
alter table heli_begivenheder add column if not exists push_sendt boolean not null default false;

do $do$ declare def text; begin
  def := pg_get_functiondef('public.heli_saml()'::regprocedure);
  def := replace(def, $a$gl.hex is not null and (not gl.luft or gl.set < t - interval '30 minutes')$a$,
                      $a$(gl.hex is null or not gl.luft or gl.set < t - interval '30 minutes')$a$);
  execute def;
  -- Push for "lettet", når stedet er klar (eller opslaget fejlede)
  def := pg_get_functiondef('public.heli_sted_saml()'::regprocedure);
  if position('push' in def) = 0 then
    def := replace(def, $a$      n := n + 1;
    exception$a$, $a$      perform net.http_post(url := 'https://uhhfqojbbslfcivykcxx.supabase.co/functions/v1/push',
        body := jsonb_build_object('heli', r.id), headers := intern_headers())
        from heli_begivenheder where id = r.id and type = 'lettet' and not push_sendt;
      n := n + 1;
    exception$a$);
    execute def;
  end if;
end $do$;

create or replace function heli_naer_tjek() returns int
language plpgsql security definer set search_path = public as $$
declare b record; h record; n int := 0; km numeric;
begin
  for b in select * from heli_begivenheder where type = 'landet' and lat is not null and tid > now() - interval '60 minutes'
             and coalesce(sted, '') !~* 'hospital|sygehus|heliport|helipad|lufthavn|airport' loop
    for h in select x.* from haendelser x
              where x.status in ('ny', 'taget', 'ankommet') and x.lat is not null
                and x.oprettet between b.tid - interval '90 minutes' and b.tid + interval '60 minutes'
                and x.titel !~* 'helikopter' and x.eskalering_forslag is null and not x.eskaleret and not x.eskalering_afvist loop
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
revoke execute on function heli_naer_tjek() from public, anon, authenticated;
select cron.unschedule(jobname) from cron.job where jobname = 'fotovagt-heli-naer';
select cron.schedule('fotovagt-heli-naer', '* * * * *', $$select heli_naer_tjek();$$);

-- 15.53: "Helikopter-push altid" (Min profil): fotografen får push, når en lægehelikopter letter,
-- uanset status og afstand. Uden indstillingen: kun ledige fotografer inden for 60 km.
alter table profiles add column if not exists heli_push boolean not null default false;
create or replace function saet_heli_push(ja boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_bruger() then raise exception 'Du er ikke logget ind.'; end if;
  update profiles set heli_push = coalesce(ja, false) where id = auth.uid();
end $$;
revoke execute on function saet_heli_push(boolean) from public, anon;
grant execute on function saet_heli_push(boolean) to authenticated;

-- 15.56: en landing kobles kun til en hændelse inden for 5 km (før 15 km – landingen i Holsted blev koblet til et
-- eftersyn i Agerbæk 11 km væk). En lægehelikopter lander tæt på stedet.
do $do$ declare def text; f text; begin
  foreach f in array array['public.heli_begivenhed(text, text, text, text, timestamptz, double precision, double precision, boolean)', 'public.heli_landing_fra_tekst(text, timestamptz, text)'] loop
    def := pg_get_functiondef(f::regprocedure);
    def := replace(def, ', 2)) < 15', ', 2)) < 5');
    execute def;
  end loop;
end $do$;
