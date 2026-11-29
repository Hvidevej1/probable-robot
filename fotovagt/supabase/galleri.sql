-- Fotovagt 15.48: billederne fra stedet. Indlæg i kategorien "112" på hrc-fotos.dk (fx "Skorstensbrand i Lånum ved
-- Stoholm") kobles automatisk til hændelsen og vises med link i døgnrapporten (vagt.hrc-fotos.dk/doegn.html og
-- dagssiderne på hrc-fotos.dk/doegnrapport/). Kontoret kan også sætte/rette linket i hånden (Ret hændelse).
-- haendelser.galleri = { url, titel, wp_id, manuel }
alter table haendelser add column if not exists galleri jsonb;
create table if not exists galleri_koe (id int primary key default 1, req_id bigint, sendt timestamptz, fejl text, sidst_ok timestamptz);
alter table galleri_koe enable row level security;

create or replace function galleri_hent() returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into galleri_koe (id, req_id, sendt)
  values (1, net.http_get('https://hrc-fotos.dk/wp-json/wp/v2/posts?categories=10&per_page=15&_fields=id,date,link,title', timeout_milliseconds := 20000), now())
  on conflict (id) do update set req_id = excluded.req_id, sendt = now();
end $$;

-- Point for at indlægget handler om hændelsen: stednavne i titlen, samme slags hændelse, fotograf på stedet, tid
create or replace function galleri_point(h haendelser, titel text, udgivet timestamptz) returns int
language plpgsql stable set search_path = public as $$
declare p int := 0; w text; t text := lower(titel); sted text := lower(concat_ws(' ', h.omraade, h.adresse, h.offentlig_titel));
begin
  foreach w in array regexp_split_to_array(t, '[^[:alpha:]æøå]+') loop
    continue when length(w) < 4 or w ~ '(brand|udrykning|uheld|ulykke|trafik|redning|januar|februar|marts|april|juni|juli|august|september|oktober|november|december)$'
      or w in ('ved', 'mellem', 'efter', 'nær', 'over', 'under', 'hvor', 'stor', 'større', 'mindre', 'flere', 'fra', 'til');
    if sted like '%' || w || '%' then p := p + 5; end if;
  end loop;
  if t ~ 'skorsten' and h.titel ~* 'skorst' then p := p + 4;
  elsif t ~ 'husbrand|villabrand|bygningsbrand|brand i (hus|villa|lejlighed)|gårdbrand|landbrug' and h.titel ~* 'bygn|villa|hus|lejlighed|landbrug|gård|stald' then p := p + 4;
  elsif t ~ 'bilbrand|bil i brand' and h.titel ~* 'bil' then p := p + 4;
  elsif t ~ 'naturbrand|markbrand|skovbrand|halm' and h.titel ~* 'natur|mark|skov|halm' then p := p + 4;
  elsif t ~ 'trafik|uheld|ulykke|færdsel|fastklemt|påkørsel' and (h.kategori = 'Trafik' or h.titel ~* 'fuh|færdsel|trafik|fastklemt') then p := p + 4;
  elsif t ~ 'brand' and h.kategori = 'Brand' then p := p + 1;
  end if;
  if h.ankommet_tid is not null then p := p + 3; end if;
  if h.oprettet > udgivet then p := p - 3; end if;   -- indlægget før hændelsen: usandsynligt
  return p;
end $$;

create or replace function galleri_saml() returns int
language plpgsql security definer set search_path = public as $$
declare r record; e jsonb; wp_titel text; udgivet timestamptz; bedst record; n int := 0;
begin
  select q.req_id, s.status_code, s.content into r from galleri_koe q join net._http_response s on s.id = q.req_id where q.id = 1;
  if r.req_id is null then return 0; end if;
  if r.status_code is distinct from 200 then update galleri_koe set req_id = null, fejl = 'HTTP ' || coalesce(r.status_code::text, '?') where id = 1; return 0; end if;
  begin
    for e in select * from jsonb_array_elements(r.content::jsonb) loop
      continue when exists (select 1 from haendelser where galleri->>'wp_id' = e->>'id' or galleri->>'url' = e->>'link');
      wp_titel := rens_xml_tekst(e->'title'->>'rendered');
      udgivet := (e->>'date')::timestamp at time zone 'Europe/Copenhagen';
      select h.id, h.oprettet, galleri_point(h, wp_titel, udgivet) p into bedst
        from haendelser h
       where h.oprettet between udgivet - interval '3 days' and udgivet + interval '2 hours'
         and h.status <> 'annulleret' and h.galleri is null
       order by galleri_point(h, wp_titel, udgivet) desc, abs(extract(epoch from udgivet - h.oprettet)) limit 1;
      continue when bedst.id is null or bedst.p < 8;
      update haendelser set galleri = jsonb_build_object('url', e->>'link', 'titel', wp_titel, 'wp_id', (e->>'id')::int, 'manuel', false) where id = bedst.id;
      -- dagssiden på hrc-fotos.dk skrives om med linket
      perform net.http_post(url := 'https://uhhfqojbbslfcivykcxx.supabase.co/functions/v1/doegn-wp',
        body := jsonb_build_object('dag', to_char(bedst.oprettet at time zone 'Europe/Copenhagen', 'YYYY-MM-DD')),
        headers := intern_headers(), timeout_milliseconds := 60000);
      n := n + 1;
    end loop;
    update galleri_koe set req_id = null, fejl = null, sidst_ok = now() where id = 1;
  exception when others then
    update galleri_koe set req_id = null, fejl = left(sqlerrm, 200) where id = 1;
  end;
  return n;
end $$;
revoke execute on function galleri_hent(), galleri_saml() from public, anon, authenticated;

select cron.unschedule(jobname) from cron.job where jobname in ('fotovagt-galleri-hent', 'fotovagt-galleri-saml');
select cron.schedule('fotovagt-galleri-hent', '*/10 * * * *', $$select galleri_hent();$$);
select cron.schedule('fotovagt-galleri-saml', '* * * * *', $$select galleri_saml();$$);

-- Døgnrapporten får linket med
do $do$ declare def text; begin
  def := pg_get_functiondef('public.doegnrapport(date)'::regprocedure);
  if position('galleri' in def) = 0 then
    def := replace(def, $a$'kommentarer', coalesce(($a$,
      $a$'galleri', case when h.galleri->>'url' ~ '^https://' then jsonb_build_object('url', h.galleri->>'url', 'titel', h.galleri->>'titel') end,
        'kommentarer', coalesce(($a$);
    execute def;
  end if;
end $do$;
