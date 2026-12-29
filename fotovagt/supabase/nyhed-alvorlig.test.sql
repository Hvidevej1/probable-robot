-- Kør mod en tom testdatabase: psql -v ON_ERROR_STOP=1 -f nyhed-alvorlig.test.sql  (aldrig mod produktion)
\set QUIET on
create role anon; create role authenticated;
create table haendelser (id uuid primary key default gen_random_uuid(), oprettet timestamptz default now(), kilde text, titel text, tekst text,
  adresse text, omraade text, kategori text, url text, app text, cirka boolean, status text default 'ny', offentlig boolean default true, nyheder jsonb default '[]');
create table nyhedsartikler (id bigserial primary key, kilde text, titel text, resume text, url text unique, udgivet timestamptz default now(),
  hentet timestamptz default now(), kategori text, sted text, haendelse_id uuid, koblet text, koblet_af uuid);
create table logbog (id bigserial, haendelse_id uuid, handling text);
\ir postnumre-data.sql
create function nyhed_kobl_auto(b bigint) returns uuid language sql as $$ select null::uuid $$;
create function nyheder_saml() returns int language plpgsql as $$
declare nyt bigint; n int := 0;
begin
  for nyt in select id from nyhedsartikler where haendelse_id is null order by id loop
    if nyt is not null then perform nyhed_kobl_auto(nyt); n := n + 1; nyt := null; end if;
  end loop;
  return n;
end $$;
\ir nyhed-alvorlig.sql
\ir nyhed-alvorlig.sql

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
 ('Politiet rykkede ud til mulig kniv på Frederiks Allé', 'Natten til mandag i Aarhus', 'Aarhus', false);
do $$ declare s sag; b text; v boolean; begin
  for s in select * from sag loop
    b := coalesce(nyhed_by(s.titel), nyhed_by(coalesce(s.resume, ''))); v := er_grov_vold(s.titel) and b is not null;
    if v is distinct from s.skal then raise exception 'FEJL % «%»: fik %, by %', s.nr, s.titel, v, b; end if;
    if s.by_navn is distinct from b then raise exception 'FEJL by «%»: fik %, ventede %', s.titel, b, s.by_navn; end if;
  end loop;
end $$;

-- To artikler om samme sag giver én hændelse med to nyheder; en gammel og en afvist artikel giver ingen
insert into nyhedsartikler (kilde, titel, resume, url, udgivet, koblet) values
 ('DR', 'Mand er fløjet til hospital efter knivstikkeri i park i Skive', null, 'https://dr.dk/a', now(), null),
 ('TV Midtvest', 'Knivstikkeri i Skive', 'Følg udviklingen her.', 'https://tvmidtvest.dk/b', now(), null),
 ('DR', 'Knivstikkeri i Nysted', null, 'https://dr.dk/c', now() - interval '7 hours', null),
 ('DR', 'Knivstikkeri i Ribe', null, 'https://dr.dk/d', now(), 'afvist');
select nyheder_saml() \g /dev/null
do $$ begin
  assert (select count(*) from haendelser) = 1, 'der skal være præcis én hændelse';
  assert (select jsonb_array_length(nyheder) from haendelser) = 2, 'begge nyheder skal være koblet';
  assert (select adresse = 'Skive' and cirka and not offentlig and kategori = 'Politi' and status = 'ny' from haendelser), 'felter';
  assert (select count(*) from logbog) = 2, 'logbog';
  assert not has_function_privilege('authenticated', 'nyhed_alvor_auto(bigint)', 'execute'), 'adgang';
end $$;
\echo 'OK: alle test bestået'
