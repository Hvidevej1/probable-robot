-- Kør mod en tom testdatabase: psql -v ON_ERROR_STOP=1 -f nyhed-alvorlig.test.sql  (aldrig mod produktion)
\set QUIET on
create role anon; create role authenticated;
create table haendelser (id uuid primary key default gen_random_uuid(), oprettet timestamptz default now(), kilde text, titel text, tekst text,
  adresse text, omraade text, kategori text, url text, app text, cirka boolean, status text default 'ny', offentlig boolean default true, nyheder jsonb default '[]');
create table nyhedsartikler (id bigserial primary key, kilde text, titel text, resume text, url text unique, udgivet timestamptz default now(),
  hentet timestamptz default now(), kategori text, sted text, haendelse_id uuid, koblet text, koblet_af uuid, koblet_point int);
create table logbog (id bigserial, haendelse_id uuid, handling text);
\ir postnumre-data.sql

-- Samme funktioner som i nyhedsfeed.sql. Ikke tomme erstatninger.
create or replace function by_af(adresse text, omraade text) returns text
language sql immutable set search_path = public as $$
  select nullif(lower(trim(coalesce(
    substring(coalesce(omraade, '') from '([A-ZÆØÅ][A-Za-zÆØÅæøå\- ]+)$'),
    substring(coalesce(adresse, '') from '\d{4}\s+([^,]+?)(?:\s+[A-Z]{1,2})?$'),
    case when coalesce(adresse, '') !~ '\d' then split_part(adresse, ',', array_length(string_to_array(adresse, ','), 1)) end))), '')
$$;
create or replace function nyhed_kobl_auto(a_id bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler; t text; best record;
begin
  select * into a from nyhedsartikler where id = a_id;
  if a.id is null or a.haendelse_id is not null then return a.haendelse_id; end if;
  t := lower(a.titel || ' ' || coalesce(a.resume, ''));
  select h.id, s.p into best
  from haendelser h,
  lateral (select
      (case when by_af(h.adresse, h.omraade) is not null and length(by_af(h.adresse, h.omraade)) >= 4
              and t ~ ('\m' || regexp_replace(by_af(h.adresse, h.omraade), '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || '\M') then 3 else 0 end)
    + (case when exists (select 1 from regexp_matches(lower(coalesce(h.adresse, '') || ' ' || h.titel), '\m([a-zæøå]{4,}(?:vej|gade|allé|alle|stræde|vænget|parken|torv|højen|toften))\M', 'g') g
                        where t ~ ('\m' || g[1] || '\M')) then 3 else 0 end)
    + (case when exists (select 1 from regexp_matches(lower(coalesce(h.adresse, '') || ' ' || h.titel || ' ' || left(coalesce(h.tekst, ''), 400)), '\m(e\d{2}|rute \d{1,3})\M', 'g') v
                        where t ~ ('\m' || v[1] || '\M')) then 2 else 0 end)
    + (case when coalesce(h.kategori, 'Andet') = coalesce(a.kategori, '') then 2
            when h.kategori = 'Brand' and t ~ '(brand|brænd|ild)' then 2 else 0 end)
    + (case when a.udgivet between h.oprettet - interval '30 minutes' and h.oprettet + interval '3 hours' then 1 else 0 end) p) s
  where h.status <> 'annulleret' and h.oprettet between coalesce(a.udgivet, a.hentet) - interval '8 hours' and coalesce(a.udgivet, a.hentet) + interval '1 hour'
  order by s.p desc, abs(extract(epoch from coalesce(a.udgivet, a.hentet) - h.oprettet)) limit 1;
  if best.id is null or best.p < 5 then return null; end if;
  update nyhedsartikler set haendelse_id = best.id, koblet = 'auto', koblet_point = best.p where id = a.id;
  update haendelser set nyheder = coalesce(nyheder, '[]') || jsonb_build_array(jsonb_build_object('url', a.url, 'titel', a.titel, 'tid', coalesce(a.udgivet, now())))
   where id = best.id and not coalesce(nyheder, '[]') @> jsonb_build_array(jsonb_build_object('url', a.url));
  insert into logbog (haendelse_id, handling) values (best.id, 'nyhed koblet automatisk: ' || left(a.kilde || ' – ' || a.titel, 200));
  return best.id;
end $$;

-- Samme kald som nyheder_saml() i drift, før 15.84.
create function nyheder_saml() returns int language plpgsql as $$
declare nyt bigint; n int := 0;
begin
  for nyt in select id from nyhedsartikler where haendelse_id is null order by id loop
    if nyt is not null then perform nyhed_kobl_auto(nyt); n := n + 1; nyt := null; end if;
  end loop;
  perform nyhed_kobl_auto(id) from nyhedsartikler where haendelse_id is null and hentet > now() - interval '3 hours';
  return n;
end $$;

-- Først den gamle 15.84-kobling, derefter den rettede fil ovenpå. Sådan ligger den i en database, der allerede har 15.84.
do $do$ declare def text; begin
  def := pg_get_functiondef('public.nyheder_saml()'::regprocedure);
  def := replace(def, 'if nyt is not null then perform nyhed_kobl_auto(nyt);',
                      'if nyt is not null then if nyhed_kobl_auto(nyt) is null then perform nyhed_alvor_auto(nyt); end if;');
  execute def;
end $do$;
-- Den gamle funktion skal findes, før den nye fil køres. Opret en skal, som den gamle fil gjorde.
create function nyhed_alvor_auto(bigint) returns uuid language sql as $$ select null::uuid $$;
\ir nyhed-alvorlig.sql
\ir nyhed-alvorlig.sql

do $$ begin
  assert position('nyhed_alvor_auto(nyt) is null then perform nyhed_kobl_auto(nyt)' in pg_get_functiondef('public.nyheder_saml()'::regprocedure)) > 0,
    'voldsalarmen skal køre før nyhed_kobl_auto';
end $$;

create table sag (nr serial, titel text, resume text, by_navn text, skal boolean);
insert into sag (titel, resume, by_navn, skal) values
 ('Mand er fløjet til hospital efter knivstikkeri i park i Skive', null, 'Skive', true),
 ('Knivstikkeri i park: Politiet leder efter flere gerningsmænd', 'Mandag aften blev en 35-årig mand stukket ned ved Skive Anlæg.', 'Skive', true),
 ('Knivstikkeri i Nysted på Lolland', null, 'Nysted', true),
 ('Politi efterlyser videoer efter skudepisode i Fredericia', null, 'Fredericia', true),
 ('Fire mænd anholdt efter knivstik - en person er kørt til OUH', 'Fyns Politi rykkede ud til et knivstik ved Hjallese Station i Odense.', 'Odense', true),
 ('Mand fundet med dybt knivstik i København', null, 'København', true),
 ('To dræbt i skyderi i Stockholm', null, null, false),
 ('Mand i kritisk tilstand efter skyderi i tysk kurbad', null, null, false),
 ('Færre skyderier i Sverige', null, null, false),
 ('16-årig dansk dreng sigtet for drabsforsøg i København', null, 'København', false),
 ('Eksmand har hele tiden nægtet sig skyldig i drab i Give', null, 'Give', false),
 ('17-årig anholdt efter at have skudt efter politiet med bomberør', 'Det skete i Odense', 'Odense', false),
 ('Fyrværkerisalget er skudt i gang i Vejle', null, 'Vejle', false),
 ('Nu fortæller Tullberg om tiden efter knivstikkeri', 'Han var i Herning', 'Herning', false),
 ('Drab, skyderier og bandeopgør: Nu ruster politiet sig til nye trusler', 'Drabet på en mand i Nørresundby', 'Nørresundby', false),
 ('75-årig anholdt for drab på 15-årig cheerleader i 1970', null, null, false),
 ('Politiet rykkede ud til mulig kniv på Frederiks Allé', 'Natten til mandag i Aarhus', 'Aarhus', false),
 ('Mand dræbt i trafikulykke i Vejle', null, 'Vejle', false),
 ('En person dræbt ved brand i Odense', null, 'Odense', false),
 ('Politiet frigiver billeder efter knivstikkeri i Skive', null, 'Skive', false),
 ('Mand løsladt efter skyderi i Fredericia', null, 'Fredericia', false),
 ('Ny bog om drabet i København', null, 'København', false),
 ('Politiet øver efter knivstikkeri i Skive', null, 'Skive', false),
 ('Dansk mand dræbt i skyderi i Malmø', 'Familien bor i København.', 'København', false),
 ('Mand stukket ned under jagten på en gerningsmand i Skive', null, 'Skive', true),
 ('16-årig skudt i Aarhus', null, 'Aarhus', true),
 ('Knivstikkeri i Århus', null, 'Aarhus', true),
 ('Knivstikkeri i Jægerspris', null, 'Jægerspris', true),
 ('Mand dræbt i voldsom brand i Odense', null, 'Odense', false),
 ('Mand dræbt efter vold i Skive', null, 'Skive', true),
 ('Jæger skudt under jagt i Skive', null, 'Skive', false),
 ('Kvinde dræbt af voldsmand i Odense', null, 'Odense', true),
 ('Mand skudt af jægers våben i Skive', null, 'Skive', false),
 ('Kvinde dræbt af voldsmanden i Odense', null, 'Odense', true),
 ('Mand dræbt på Volden i Aarhus', null, 'Aarhus', false),
 ('Mand dræbt efter volden i Skive', null, 'Skive', true);
do $$ declare s sag; b text; v boolean; begin
  for s in select * from sag loop
    b := nyhed_by(s.titel);
    if b is null and not nyhed_titel_andet_sted(s.titel) then b := nyhed_by(coalesce(s.resume, '')); end if;
    v := er_grov_vold(s.titel) and b is not null;
    if v is distinct from s.skal then raise exception 'FEJL % «%»: fik %, by %', s.nr, s.titel, v, b; end if;
    if s.skal and s.by_navn is distinct from b then raise exception 'FEJL by «%»: fik %, ventede %', s.titel, b, s.by_navn; end if;
    if not s.skal and s.titel like '%Malmø%' and b is not null then raise exception 'FEJL Malmø blev %', b; end if;
  end loop;
end $$;

-- To artikler om samme sag giver én hændelse med to nyheder; en gammel og en afvist artikel giver ingen
insert into nyhedsartikler (kilde, titel, resume, url, udgivet, koblet, kategori) values
 ('DR', 'Mand er fløjet til hospital efter knivstikkeri i park i Skive', null, 'https://dr.dk/a', now(), null, 'Politi'),
 ('TV Midtvest', 'Knivstikkeri i Skive', 'Følg udviklingen her.', 'https://tvmidtvest.dk/b', now(), null, 'Politi'),
 ('DR', 'Knivstikkeri i Nysted', null, 'https://dr.dk/c', now() - interval '7 hours', null, 'Politi'),
 ('DR', 'Knivstikkeri i Ribe', null, 'https://dr.dk/d', now(), 'afvist', 'Politi');
select nyheder_saml() \g /dev/null
do $$ begin
  assert (select count(*) from haendelser) = 1, 'der skal være præcis én hændelse';
  assert (select jsonb_array_length(nyheder) from haendelser) = 2, 'begge nyheder skal være koblet';
  assert (select adresse = 'Skive' and cirka and not offentlig and kategori = 'Politi' and status = 'ny' from haendelser), 'felter';
  assert (select count(*) from logbog) = 2, 'logbog';
  assert not has_function_privilege('authenticated', 'nyhed_alvor_auto(bigint)', 'execute'), 'adgang';
end $$;

-- Århus og Aarhus er samme sag
insert into nyhedsartikler (kilde, titel, url, kategori) values
 ('DR', 'Knivstikkeri i Århus', 'https://dr.dk/aarhus1', 'Politi'),
 ('DR', 'Knivstikkeri i Aarhus', 'https://dr.dk/aarhus2', 'Politi');
select nyheder_saml() \g /dev/null
do $$ begin
  assert (select count(*) from haendelser where adresse = 'Aarhus') = 1, 'Århus og Aarhus skal give én hændelse';
end $$;

-- Annulleret sag oprettes ikke igen, og nyheden kobles ikke til et indbrud i samme by
insert into haendelser (kilde, titel, tekst, adresse, kategori, status) values
 ('nyhed', 'Knivstikkeri i Vejle', 'knivstik', 'Vejle', 'Politi', 'annulleret'),
 ('112', 'Indbrud i Vejle', 'indbrud', 'Vejle', 'Politi', 'ny');
insert into nyhedsartikler (kilde, titel, url, kategori) values ('DR', 'Knivstikkeri i Vejle', 'https://dr.dk/vejle', 'Politi');
select nyheder_saml() \g /dev/null
do $$ begin
  assert (select count(*) from haendelser where adresse = 'Vejle' and titel like 'Knivstikkeri%') = 1, 'annulleret sag må ikke oprettes igen';
  assert (select haendelse_id is null from nyhedsartikler where url = 'https://dr.dk/vejle'), 'annulleret sag kobles ikke';
end $$;

-- Knivoverfald og drab efter vold skal også samles og ikke genopstå efter annullering
insert into nyhedsartikler (kilde, titel, url, kategori) values
 ('DR', 'Knivoverfald i Holstebro', 'https://dr.dk/holstebro1', 'Politi'),
 ('DR', 'Nyt om knivoverfald i Holstebro', 'https://dr.dk/holstebro2', 'Politi');
select nyheder_saml() \g /dev/null
do $$ begin
  assert (select count(*) from haendelser where adresse = 'Holstebro') = 1, 'knivoverfald skal give én hændelse';
  assert (select count(*) from nyhedsartikler where url like 'https://dr.dk/holstebro%' and haendelse_id is not null) = 2, 'begge knivoverfald skal kobles';
end $$;
insert into haendelser (kilde, titel, tekst, adresse, kategori, status)
values ('nyhed', 'Mand dræbt efter vold i Haderslev', 'vold', 'Haderslev', 'Politi', 'annulleret');
insert into nyhedsartikler (kilde, titel, url, kategori) values ('DR', 'Mand dræbt efter vold i Haderslev', 'https://dr.dk/haderslev', 'Politi');
select nyheder_saml() \g /dev/null
do $$ begin
  assert (select count(*) from haendelser where adresse = 'Haderslev') = 1, 'annulleret voldssag må ikke oprettes igen';
  assert (select haendelse_id is null from nyhedsartikler where url = 'https://dr.dk/haderslev'), 'annulleret voldssag kobles ikke';
end $$;

-- Afsluttet voldssag og indbrud i samme by sluger ikke en ny voldssag
insert into haendelser (kilde, titel, tekst, adresse, kategori, status) values
 ('112', 'Knivstik i Odense', 'stukket', 'Odense', 'Politi', 'afsluttet'),
 ('112', 'Indbrud i Odense', 'indbrud', 'Odense', 'Politi', 'ny');
insert into nyhedsartikler (kilde, titel, url, kategori) values ('DR', 'Knivstikkeri i Odense', 'https://dr.dk/odense', 'Politi');
select nyheder_saml() \g /dev/null
do $$ declare koblet uuid; begin
  select haendelse_id into koblet from nyhedsartikler where url = 'https://dr.dk/odense';
  assert koblet is not null, 'ny voldssag skal have en hændelse';
  assert (select status = 'ny' and titel like 'Knivstikkeri%' from haendelser where id = koblet), 'ny voldssag må ikke forsvinde i afsluttet sag eller indbrud';
  assert (select count(*) from haendelser where adresse = 'Odense' and status = 'ny' and titel like 'Knivstikkeri%') = 1, 'egen hændelse';
end $$;

-- Røveri med vold er ikke samme sag som et knivstikkeri
insert into haendelser (kilde, titel, tekst, adresse, kategori, status)
values ('112', 'Røveri med vold i Randers', 'overfald og vold', 'Randers', 'Politi', 'ny');
insert into nyhedsartikler (kilde, titel, url, kategori) values ('DR', 'Knivstikkeri i Randers', 'https://dr.dk/randers', 'Politi');
select nyheder_saml() \g /dev/null
do $$ declare koblet uuid; begin
  select haendelse_id into koblet from nyhedsartikler where url = 'https://dr.dk/randers';
  assert koblet is not null, 'knivstikkeri skal have en hændelse';
  assert (select titel like 'Knivstikkeri%' from haendelser where id = koblet), 'røveri må ikke sluge knivstikkeri';
end $$;

-- Malmø i overskriften må ikke blive København fra resuméet
insert into nyhedsartikler (kilde, titel, resume, url, kategori)
values ('DR', 'Dansk mand dræbt i skyderi i Malmø', 'Familien bor i København.', 'https://dr.dk/malmo', 'Politi');
select nyheder_saml() \g /dev/null
do $$ begin
  assert (select haendelse_id is null from nyhedsartikler where url = 'https://dr.dk/malmo'), 'Malmø må ikke oprette en dansk hændelse';
  assert (select count(*) from haendelser where adresse = 'København') = 0, 'København må ikke komme fra resuméet';
end $$;

\echo 'OK: alle test bestået'
