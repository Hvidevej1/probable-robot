-- Kør mod en tom testdatabase: psql -v ON_ERROR_STOP=1 -f nyhed-alvorlig.test.sql  (aldrig mod produktion)
-- Artiklerne går gennem den nyheder_saml(), der kører i drift, og sagerne lukkes af den rigtige luk_gamle().
\set QUIET on
set client_min_messages = warning;
\ir test/drift-nyhed.sql
\ir nyhed-alvorlig.sql
\ir nyhed-alvorlig.sql

-- ---------- Overskrift for overskrift ----------
create table sag (nr serial, titel text, resume text, by_navn text, skal boolean);
insert into sag (titel, resume, by_navn, skal) values
 ('Mand er fløjet til hospital efter knivstikkeri i park i Skive', null, 'Skive', true),
 ('Knivstikkeri i park: Politiet leder efter flere gerningsmænd', 'Mandag aften blev en 35-årig mand stukket ned ved Skive Anlæg.', 'Skive', true),
 ('Knivstikkeri i Nysted på Lolland', null, 'Nysted', true),
 ('Politi efterlyser videoer efter skudepisode i Fredericia', null, 'Fredericia', true),
 ('Fire mænd anholdt efter knivstik - en person er kørt til OUH', 'Fyns Politi rykkede ud til et knivstik ved Hjallese Station i Odense.', 'Odense', true),
 ('Mand fundet med dybt knivstik i København', null, 'København', true),
 ('Mand stukket ned under jagten på en gerningsmand i Skive', null, 'Skive', true),
 ('16-årig skudt i Aarhus', null, 'Aarhus', true),
 ('Knivstikkeri i Århus', null, 'Aarhus', true),
 ('Knivstikkeri i Jægerspris', null, 'Jægerspris', true),
 ('Mand dræbt efter vold i Skive', null, 'Skive', true),
 ('Mand dræbt efter volden i Skive', null, 'Skive', true),
 ('Mand dræbt under volden i Horsens', null, 'Horsens', true),
 ('Kvinde dræbt i volden i Odense', null, 'Odense', true),
 ('Mand dræbt da volden eskalerede i Skive', null, 'Skive', true),
 ('Mand dræbt efter volden på Volden i Aarhus', null, 'Aarhus', true),
 ('Kvinde dræbt af voldsmand i Odense', null, 'Odense', true),
 ('Kvinde dræbt af voldsmanden i Odense', null, 'Odense', true),
 ('Mand dræbt af voldsmændene i Odense', null, 'Odense', true),
 ('Mand dræbt af skud i Odense', null, 'Odense', true),
 ('Mand dræbt ved gadeoverfald i Odense', null, 'Odense', true),
 ('Kvinde dræbt i lejlighed i Odense', null, 'Odense', true),
 ('Mand fundet dræbt i Vejle', null, 'Vejle', true),
 -- bydele og svenskere i Danmark
 ('Skyderi i Vollsmose', null, 'Odense', true),
 ('Skyderi på Nørrebro', null, 'København', true),
 ('Mand skudt på Vesterbro', null, 'København', true),
 ('Mand skudt på Vesterbro', 'Det skete ved midnat i Aalborg.', 'Aalborg', true),
 ('Knivstikkeri i Gellerupparken', null, 'Aarhus', true),
 ('Knivstikkeri i Anlægget', 'Politiet er til stede i Skive.', 'Skive', true),
 ('Mand fra Malmø skudt i København', null, 'København', true),
 -- ord, som en for bred spærring ville stoppe
 ('Kvinde dræbt i Odense', null, 'Odense', true),
 ('Kvinde dræbt i Holstebro - mand anholdt', null, 'Holstebro', true),
 ('Mand dræbt i Holstebro: Politiet efterforsker sagen som drab', null, 'Holstebro', true),
 ('Person dræbt i Vejle natten til søndag', 'En 24-årig mand er anholdt. Politiet mistænker drab.', 'Vejle', true),
 ('Mor og barn dræbt i Skive', null, 'Skive', true),
 ('Mand dræbt på Volden i Aarhus', null, 'Aarhus', true),
 ('Mand stukket ned på festival i Roskilde', null, 'Roskilde', true),
 ('Knivstikkeri på Roskilde Festival', 'Det skete i Roskilde.', 'Roskilde', true),
 ('Mand stukket ned under demonstration i København', null, 'København', true),
 ('Skyderi ved begravelse i København', null, 'København', true),
 ('Mand anholdt efter at have stukket sin kone med kniv i Odense', null, 'Odense', true),
 ('Skyderi i København kædes sammen med drab i Sverige', null, 'København', true),
 ('Politiet leder efter bil i Tyskland efter skyderi i Padborg', null, 'Padborg', true),
 ('Skyderi i Lund ved Horsens', null, 'Horsens', true),
 ('Knivstikkeri i Nykøbing', null, 'Nykøbing', true),
 ('Knivstikkeri i Nr. Aaby', null, 'Nørre Aaby', true),
 ('Knivstikkeri i Sdr. Omme', null, 'Sønder Omme', true),
 ('Dobbeltdrab i Herning', null, 'Herning', true),
 ('Mand myrdet i Skive', null, 'Skive', true),
 ('Mand overfaldet med kniv i Skive', null, 'Skive', true),
 ('Skud mod bil i Ishøj', null, 'Ishøj', true),
 ('Kvinde dræbt i Køge', 'Politiet eftersøger en hvid varevogn.', 'Køge', true),
 ('Kvinde dræbt i Odense', 'En 45-årig mand er sigtet. Han kørte selv til politiet.', 'Odense', true),
 ('Mand dræbt i Sønderborg', 'En bil er set køre fra stedet.', 'Sønderborg', true),
 ('Mand dræbt i Odense natten til søndag', 'Han døde efter et voldsomt overfald. Trafikken er omlagt.', 'Odense', true),
 ('Mand dræbt i bil i Køge', null, 'Køge', true),
 ('Mand dræbt i Kolding, brandvæsnet fandt ham', null, 'Kolding', true),
 ('Brandmand stukket ned i Odense', null, 'Odense', true),
 ('Skyderi i Odense: Politiet på jagt', null, 'Odense', true),
 ('Skyderi nytårsaften i Odense: Naboer troede det var fyrværkeri', null, 'Odense', true),
 ('Mand knivdræbt i Odense', null, 'Odense', true),
 ('Mand stukket med kniv i hals i Herning', null, 'Herning', true),
 -- dansk sag, der også nævner udlandet
 ('Skyderi i København: Mand anholdt i Malmø', null, 'København', true),
 ('Knivstikkeri i Aarhus - gerningsmand anholdt i Tyskland', null, 'Aarhus', true),
 ('Knivstikkeri i Frederikssund, politiet i Skåne hjælper', null, 'Frederikssund', true),
 ('Mand stukket ned', 'Det skete i Odense. En mand er anholdt i Malmø.', 'Odense', true),
 ('Politiet på jagt efter gerningsmand efter knivstikkeri i Odense', null, 'Odense', true),
 ('Politi med hund leder efter gerningsmand efter knivstikkeri i Vejle', null, 'Vejle', true),
 ('Uskyldig mand skudt i København', null, 'København', true),
 ('Kvinde med hund stukket ned i Vejle', null, 'Vejle', true),
 ('Mand ramt af skud i Odense', null, 'Odense', true),
 ('Skud affyret mod lejlighed i Odense', null, 'Odense', true),
 ('Mand stukket i Odense', null, 'Odense', true),
 ('Skudepisode i Fredericia', null, 'Fredericia', true),
 ('Knivstikkeri i Åbenrå', null, 'Aabenraa', true),
 ('Knivstikkeri i Ålborg', null, 'Aalborg', true),
 ('Knivstikkeri i Tåstrup', null, 'Taastrup', true),
 ('Knivstikkeri i Høje-Taastrup', null, 'Taastrup', true),
 ('Knivstikkeri i Grenå', null, 'Grenaa', true),
 ('Knivstikkeri i Lyngby', null, 'Kongens Lyngby', true),
 ('Knivstikkeri i Nykøbing Falster', null, 'Nykøbing F', true),
 ('Knivstikkeri i Nykøbing Mors', null, 'Nykøbing M', true),
 ('Knivstikkeri i det centrale Odense', null, 'Odense', true),
 ('Skive: Mand stukket ned', null, 'Skive', true),
 -- udlandet
 ('To dræbt i skyderi i Stockholm', null, null, false),
 ('Mand i kritisk tilstand efter skyderi i tysk kurbad', null, null, false),
 ('Færre skyderier i Sverige', null, null, false),
 ('Dansk mand dræbt i skyderi i Malmø', 'Familien bor i København.', null, false),
 ('Dansker fra gruppe i Odense skudt i Malmø', null, null, false),
 ('To dræbt i skyderi', 'Det skete i Berlin. Den ene boede i København.', null, false),
 ('Skyderi i Malmø: Mand fra København anholdt i København', null, null, false),
 ('Skyderi i Lund', 'Offeret boede i København.', null, false),
 ('Skyderi i Växjö', 'En dansker fra gruppe i Odense er såret.', null, false),
 -- ikke vold
 ('Ulven skudt i Oksbøl', null, 'Oksbøl', false),
 ('Hunde skudt i Skive', null, 'Skive', false),
 ('Vildsvin skudt ved Padborg', null, 'Padborg', false),
 ('Krondyr skudt i Skive', null, 'Skive', false),
 ('Festivalen er skudt af i Skive', null, 'Skive', false),
 ('Ny dansk film skudt i Svendborg', null, 'Svendborg', false),
 ('Mand dræbt i trafikulykke i Vejle', null, 'Vejle', false),
 ('En person dræbt ved brand i Odense', null, 'Odense', false),
 ('Mand dræbt i voldsom brand i Odense', null, 'Odense', false),
 ('En dræbt i voldsom ulykke ved Vejle', null, 'Vejle', false),
 ('Mand dræbt i lejlighedsbrand i Odense', null, 'Odense', false),
 ('Kvinde dræbt ved brand i lejlighed i Odense', null, 'Odense', false),
 ('Mand dræbt i brand på Nørre Vold i København', null, 'København', false),
 ('Fyrværkerisalget er skudt i gang i Vejle', null, 'Vejle', false),
 ('Jæger skudt under jagt i Skive', null, 'Skive', false),
 ('Mand skudt af jægers våben i Skive', null, 'Skive', false),
 ('Bilist stukket af fra politiet i Vejle', null, 'Vejle', false),
 ('Politiet rykkede ud til mulig kniv på Frederiks Allé', 'Natten til mandag i Aarhus', 'Aarhus', false),
 ('17-årig anholdt efter at have skudt efter politiet med bomberør', 'Det skete i Odense', 'Odense', false),
 ('Cyklist dræbt på vej hjem i Odense', null, 'Odense', false),
 ('To dræbt i nat i hjem i Aalborg efter kulilteforgiftning', null, 'Aalborg', false),
 ('Mand dræbt i Vejle', 'Han blev påkørt i en trafikulykke.', 'Vejle', false),
 ('Kvinde dræbt af lastbil ved Vejle', null, 'Vejle', false),
 ('Drab på svaner i Odense', null, 'Odense', false),
 ('Mand stukket af hveps i halsen i Odense', null, 'Odense', false),
 ('Mand dræbt af tog på vej hjem i Odense', null, 'Odense', false),
 ('Tre skudt i test af våben i Odense', null, 'Odense', false),
 ('Person dræbt i Vejle', 'To køretøjer stødte sammen på Horsensvej.', 'Vejle', false),
 ('En dræbt på E45 ved Vejle', null, 'Vejle', false),
 ('Gående dræbt i Herning', null, 'Herning', false),
 ('75-årig dræbt i Herning', 'Han var gående.', 'Herning', false),
 ('Dansker dræbt på Cypern', 'Manden boede i Vejle.', null, false),
 ('Dansker dræbt på Gran Canaria', 'Manden boede i Vejle.', null, false),
 ('Person dræbt ved Vejle', 'Politiet efterforsker trafikulykken.', 'Vejle', false),
 ('Mand dræbt i Vejle', 'Ulykken skete mandag. Politiet leder efter vidner.', 'Vejle', false),
 ('19-årig dræbt ved Vejle', 'Han mistede herredømmet over bilen.', 'Vejle', false),
 ('To mænd dræbt ved Vejle', 'En bil og en lastbil er kørt sammen.', 'Vejle', false),
 ('Barn dræbt i Vejle', 'Barnet blev ramt af en bil.', 'Vejle', false),
 ('Person dræbt i Vejle', 'Der var ild i en villa, oplyser politiet.', 'Vejle', false),
 ('Mand dræbt på byggeplads i Vejle', 'Han fik en jernplade over sig.', 'Vejle', false),
 -- opfølgning, retssager og omtale
 ('17-årig tilstår farligt angreb med kniv midt i København', null, 'København', false),
 ('Eddies drab rystede Nordjylland, men det var ikke første gang, han blev forsøgt dræbt', 'Manden blev fundet i Frederikshavn.', 'Frederikshavn', false),
 ('21-årig anholdt efter skyderi natten til onsdag', 'Han blev anholdt i København. Skyderiet skete i Fredericia.', 'Fredericia', true),
 ('Mand idømt 12 år for drab i Skive', null, 'Skive', false),
 ('Mand frikendt for drab i Odense', null, 'Odense', false),
 ('Mand frifundet for skyderi i Odense', null, 'Odense', false),
 ('Livstid for drab i Vejle', null, 'Vejle', false),
 ('Mand anklaget for drab i Vejle', null, 'Vejle', false),
 ('Anklager kræver forvaring for drab i Vejle', null, 'Vejle', false),
 ('Antallet af knivstikkerier i Aarhus stiger', null, 'Aarhus', false),
 ('Fakkeltog efter drab i Skive', null, 'Skive', false),
 ('Visitationszone efter skyderi i Odense', null, 'Odense', false),
 ('16-årig dansk dreng sigtet for drabsforsøg i København', null, 'København', false),
 ('Eksmand har hele tiden nægtet sig skyldig i drab i Give', null, 'Give', false),
 ('Nu fortæller Tullberg om tiden efter knivstikkeri', 'Han var i Herning', 'Herning', false),
 ('Drab, skyderier og bandeopgør: Nu ruster politiet sig til nye trusler', 'Drabet på en mand i Nørresundby', 'Nørresundby', false),
 ('75-årig anholdt for drab på 15-årig cheerleader i 1970', null, null, false),
 ('Politiet frigiver billeder efter knivstikkeri i Skive', null, 'Skive', false),
 ('Mand løsladt efter skyderi i Fredericia', null, 'Fredericia', false),
 ('Ny bog om drabet i København', null, 'København', false),
 ('Politiet øver efter knivstikkeri i Skive', null, 'Skive', false),
 ('Mand knivstukket i Odense', null, 'Odense', true),
 ('Skudveksling i Odense', null, 'Odense', true),
 ('Der blev skudt mod en bil i Odense', null, 'Odense', true),
 ('Politiet afviser bandekonflikt efter skyderi i Odense', null, 'Odense', true),
 ('Skudt mod mål i Odense', null, 'Odense', false),
 ('Politiet afviser skyderi i Odense', null, 'Odense', false),
 ('Falsk alarm: Intet skyderi i Odense', null, 'Odense', false),
 ('Formodet skyderi i Odense var fyrværkeri', null, 'Odense', false);
do $$ declare s sag; b text; v boolean; begin
  for s in select * from sag order by nr loop
    b := nullif(nyhed_sted(s.titel, s.resume), '');
    v := er_grov_vold(s.titel) and nyhed_om_vold(s.titel, s.resume) and b is not null;
    if v is distinct from s.skal then raise exception 'FEJL «%»: fik %, by %', s.titel, v, b; end if;
    if b is distinct from s.by_navn then raise exception 'FEJL by «%»: fik %, ventede %', s.titel, b, s.by_navn; end if;
    if er_grov_vold(s.titel) and not nyhed_om_vold(s.titel, s.resume) and s.skal then raise exception 'FEJL voldsspor «%»', s.titel; end if;
  end loop;
  -- Ingen dansk by må stå på listen over udlandet
  assert not exists (select 1 from postnumre where nyhed_udland('Knivstikkeri i ' || regexp_replace(navn, '\s+[A-ZÆØÅ]{1,2}$', ''))),
    'dansk by regnes som udland: ' || (select string_agg(navn, ', ') from postnumre where nyhed_udland('Knivstikkeri i ' || regexp_replace(navn, '\s+[A-ZÆØÅ]{1,2}$', '')));
end $$;

-- ---------- Gennem nyheder_saml() ----------
insert into nyhedsfeeds (navn, url) values ('DR', 'https://dr.dk/rss'), ('Skive Folkeblad', 'https://skivefolkeblad.dk/');
create sequence nr;
-- Henter én artikel, præcis som når feedet svarer
create function hent(p_titel text, p_resume text default null, p_alder interval default '0', p_feed int default 1) returns bigint language plpgsql as $$
declare r bigint := nextval('nr'); u text := 'https://dr.dk/' || r; begin
  insert into net._http_response values (r, 200, case when p_feed = 2 then jsonb_build_array(jsonb_build_object('titel', p_titel, 'url', u, 'resume', p_resume))::text else
    format('<rss><channel><item><title>%s</title><link>%s</link><description>%s</description><pubDate>%s</pubDate></item></channel></rss>',
      p_titel, u, coalesce(p_resume, ''), to_char((now() - p_alder) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS+00')) end);
  insert into nyheds_koe values (p_feed, r, now());
  perform nyheder_saml();
  if (select fejl from nyhedsfeeds where id = p_feed) is not null then raise exception 'feed: %', (select fejl from nyhedsfeeds where id = p_feed); end if;
  return (select id from nyhedsartikler where url = u);
end $$;
create function sag_af(bigint) returns uuid language sql as $$ select haendelse_id from nyhedsartikler where id = $1 $$;
create function i_by(text) returns bigint language sql as $$ select count(*) from haendelser where adresse = $1 $$;
create function push_i(text) returns bigint language sql as $$ select count(*) from push_ny p join haendelser h on h.id = p.haendelse_id where h.adresse = $1 $$;
create function nulstil() returns void language sql as $$ truncate haendelser, nyhedsartikler, logbog, push_ny $$;

do $$ declare a bigint; b bigint; c bigint; t text; begin
  assert pg_get_functiondef('public.nyheder_saml()'::regprocedure) like '%skive_112_poster%', 'Skive Folkeblad er stadig med';

  -- To artikler om samme sag: én hændelse, én push
  a := hent('Mand er fløjet til hospital efter knivstikkeri i park i Skive');
  b := hent('Knivstikkeri i Skive', 'Følg udviklingen her.', '0', 2);
  assert sag_af(a) is not null and sag_af(a) = sag_af(b) and i_by('Skive') = 1 and push_i('Skive') = 1, 'én sag, én push';
  assert (select adresse = 'Skive' and cirka and not offentlig and kategori = 'Politi' and status = 'ny' and jsonb_array_length(nyheder) = 2 from haendelser), 'felter';

  -- Lukket automatisk af luk_gamle(): næste artikel kobles på uden ny sag og uden ny push
  update haendelser set sidst_aktiv = now() - interval '2 hours', oprettet = now() - interval '2 hours';
  perform luk_gamle();
  assert (select status = 'afsluttet' and auto_lukket from haendelser), 'luk_gamle lukkede';
  truncate push_ny;
  c := hent('Nyt om knivstikkeriet i Skive: Knivstikkeri i Skive');
  assert sag_af(c) = sag_af(a) and i_by('Skive') = 1 and push_i('Skive') = 0 and (select status from haendelser) = 'afsluttet', 'afsluttet sag oprettes ikke igen';
  -- Ældre end 36 timer: ny sag
  update haendelser set oprettet = now() - interval '37 hours';
  assert sag_af(hent('Mand stukket ned med kniv i Skive')) <> sag_af(a) and i_by('Skive') = 2, 'ny sag efter 36 timer';
  perform nulstil();

  -- Samme ord i begge led: ingen dubletter, heller ikke når resuméet siger "i volden"
  a := hent('Mand dræbt efter volden i Skive', 'Flere personer var involveret i volden.');
  b := hent('En mand dræbt efter volden i Skive');
  assert sag_af(a) = sag_af(b) and i_by('Skive') = 1, 'volden i resuméet';
  a := hent('Mand dræbt af skud i Odense'); b := hent('Politiet: Mand dræbt af skud i Odense');
  assert sag_af(a) = sag_af(b) and i_by('Odense') = 1, 'dræbt af skud';
  a := hent('Kvinde dræbt i lejlighed i Vejle'); b := hent('Nyt: Kvinde dræbt i lejlighed i Vejle');
  assert sag_af(a) = sag_af(b) and i_by('Vejle') = 1, 'dræbt i lejlighed';
  a := hent('Knivstikkeri i Århus'); b := hent('Knivstikkeri i Aarhus');
  assert sag_af(a) = sag_af(b) and i_by('Aarhus') = 1, 'Århus og Aarhus';
  perform nulstil();

  -- Annulleret: ikke igen i 6 timer og ikke over på et indbrud. Efter 6 timer må der oprettes en ny.
  a := hent('Mand dræbt efter volden i Vejle', 'Flere var i volden.');
  update haendelser set status = 'annulleret';
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Indbrud i Vejle', 'Vejle', 'Politi');
  assert sag_af(hent('En mand dræbt efter volden i Vejle')) is null and i_by('Vejle') = 2, 'annulleret sag';
  update haendelser set oprettet = now() - interval '7 hours' where status = 'annulleret';
  assert sag_af(hent('Knivstikkeri i Vejle')) is not null and i_by('Vejle') = 3, 'ny sag efter 6 timer';
  perform nulstil();

  -- Den samme nyhed slipper ikke igennem, når den annullerede sag passerer 6 timer
  a := hent('Knivstikkeri i Ribe'); update haendelser set status = 'annulleret', oprettet = now() - interval '5 hours 55 minutes'; b := hent('Mand stukket ned i Ribe');
  update haendelser set oprettet = now() - interval '6 hours 5 minutes'; update nyhedsartikler set udgivet = now() - interval '10 minutes' where id = b;
  perform nyheder_saml(); assert sag_af(b) is null and i_by('Ribe') = 1, 'annulleret passerer 6 timer';
  perform nulstil();

  -- 112-sag uden voldsord, og nyhed med gade i stedet for by
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Overfald med kniv', 'Skive', 'Politi'), ('112', 'Knivstik', 'Blågårdsgade 5, 2200 København N', 'Politi'), ('112', 'Røveri med vold', 'Randers', 'Politi');
  assert sag_af(hent('Knivstikkeri i Skive')) = (select id from haendelser where titel = 'Overfald med kniv'), 'overfald med kniv';
  assert sag_af(hent('Knivstikkeri på Blågårdsgade: To er kørt på hospitalet')) = (select id from haendelser where titel = 'Knivstik'), 'gadenavn';
  assert sag_af(hent('Knivstikkeri på Nørregade')) is null, 'ukendt gade opretter intet';
  a := hent('Knivstikkeri i Randers'); assert sag_af(a) <> (select id from haendelser where titel = 'Røveri med vold'), 'røveri sluger ikke knivstikkeri';
  perform nulstil();
  -- Et gammelt, afsluttet eller annulleret overfald i samme by skjuler ikke et skyderi
  insert into haendelser (kilde, titel, adresse, kategori, oprettet, status) values
   ('112', 'Overfald', '2200 København N', 'Politi', now() - interval '3 hours', 'ny'), ('112', 'Overfald', '2300 København S', 'Politi', now() - interval '1 hour', 'afsluttet'),
   ('112', 'Person med kniv', '2100 København Ø', 'Politi', now() - interval '1 hour', 'annulleret');
  a := hent('Skyderi på Amager i København');
  assert (select titel like 'Skyderi%' from haendelser where id = sag_af(a)) and (select count(*) from push_ny where haendelse_id = sag_af(a)) = 1, 'overfald skjuler ikke skyderi';
  perform nulstil();
  -- Resuméet eller 112-teksten nævner fyrværkeri, film, festival eller en hund: stadig samme sag
  foreach t in array array['Naboer troede først, at det var fyrværkeri.', 'Politiet beder vidner om billeder og film.', 'Det skete efter en musikfestival.', 'En hund blev også stukket.'] loop
    a := hent('Skyderi i Odense', t); b := hent('Mand anholdt efter skyderi i Odense');
    assert sag_af(a) = sag_af(b) and i_by('Odense') = 1 and push_i('Odense') = 1, 'resumé: ' || t;
    perform nulstil();
  end loop;
  insert into haendelser (kilde, titel, tekst, adresse, kategori) values ('112', 'Skyderi', 'skud eller fyrværkeri', 'Odense', 'Politi');
  assert sag_af(hent('Skyderi i Odense')) is not null and (select count(*) from haendelser) = 1, '112-tekst med fyrværkeri';
  perform nulstil();
  -- 112-sagen står med bydel, overskriften med hovedbyen
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Knivstik', 'Valby Langgade 1, 2500 Valby', 'Politi');
  assert sag_af(hent('Mand stukket ned i København', 'Det skete på Valby Langgade i Valby.')) is not null and (select count(*) from haendelser) = 1, 'Valby og København';
  perform nulstil();
  -- "dræbt" hænges ikke på et indbrud
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Indbrud', 'Odense', 'Politi');
  a := hent('Kvinde dræbt i Odense', 'Politiet er til stede.'); assert (select titel like 'Kvinde%' from haendelser where id = sag_af(a)), 'dræbt ikke på indbrud';
  perform nulstil();

  -- Næste dags opfølgning kobles på den lukkede sag uden ny push
  foreach t in array array['35-årig mand stukket ned i Skive Anlæg', 'Knivstikkeri i Skive: 35-årig er død', 'Efterforskning af knivstikkeri i Skive fortsætter', 'Politiet søger vidner til knivstikkeri i Skive', 'Mand anholdt efter knivstikkeri i Skive', 'Offer for knivstikkeri i Skive er uden for livsfare'] loop
    a := hent('Mand stukket ned i Skive');
    update haendelser set sidst_aktiv = now() - interval '30 hours', oprettet = now() - interval '30 hours'; perform luk_gamle(); truncate push_ny;
    assert sag_af(hent(t)) = sag_af(a) and i_by('Skive') = 1 and push_i('Skive') = 0, 'næste dag: ' || t;
    perform nulstil();
  end loop;
  -- Frisk 112-melding uden voldsord i en mindre by: samme sag. I en storby se nedenfor
  foreach t in array array['Skud', 'Skud hørt', 'Slagsmål', 'Grov vold', 'Politiaktion', 'Stort politiopbud', 'Person tilskadekommen', 'Livløs person', 'Mistænkeligt dødsfald'] loop
    insert into haendelser (kilde, titel, adresse, kategori, oprettet) values ('112', t, 'Skive', 'Politi', now() - interval '20 minutes');
    assert sag_af(hent('Skyderi i Skive')) is not null and i_by('Skive') = 1, '112-melding: ' || t;
    perform nulstil();
  end loop;
  -- (storby) højst 90 minutter gammel: samme sag uden ny push, også uden gade. Ældre: kun i samme gade
  foreach t in array array['København', 'Aarhus', 'Odense', 'Aalborg'] loop
    insert into haendelser (kilde, titel, adresse, kategori, oprettet) values ('112', 'Overfald', t, 'Politi', now() - interval '80 minutes'); truncate push_ny;
    a := hent('Knivstikkeri i ' || t);
    assert (select titel = 'Overfald' from haendelser where id = sag_af(a)) and i_by(t) = 1 and push_i(t) = 0, 'storby inden for 90 minutter: ' || t;
    perform nulstil();
    insert into haendelser (kilde, titel, adresse, kategori, oprettet) values ('112', 'Overfald', t, 'Politi', now() - interval '100 minutes'); truncate push_ny;
    a := hent('Knivstikkeri i ' || t);
    assert (select titel like 'Knivstikkeri%' from haendelser where id = sag_af(a)) and i_by(t) = 2 and push_i(t) = 1, 'storby efter 90 minutter: ' || t;
    perform nulstil();
    -- Tiden regnes fra nyheden, ikke fra hvornår den blev hentet
    insert into haendelser (kilde, titel, adresse, kategori, oprettet) values ('112', 'Overfald', t, 'Politi', now() - interval '110 minutes'); truncate push_ny;
    assert sag_af(hent('Knivstikkeri i ' || t, null, '30 minutes')) is not null and i_by(t) = 1 and push_i(t) = 0, 'regnet fra nyhedens tid: ' || t;
    perform nulstil();
  end loop;
  -- En 112-melding, der er meget nyere end nyheden, er ikke samme sag
  insert into haendelser (kilde, titel, adresse, kategori, oprettet) values ('112', 'Overfald', 'Odense', 'Politi', now() - interval '10 minutes'); truncate push_ny;
  a := hent('Skyderi i Odense', null, '5 hours'); assert (select titel like 'Skyderi%' from haendelser where id = sag_af(a)) and push_i('Odense') = 1, '112-melding nyere end nyheden';
  perform nulstil();
  assert sag_af(hent('Mand knivstukket i Odense')) is not null and push_i('Odense') = 1, 'knivstukket når frem';
  perform nulstil();
  insert into haendelser (kilde, titel, adresse, kategori, oprettet) values ('112', 'Person tilskadekommen', 'Nørrebrogade 5, 2200 København N', 'Politi', now() - interval '100 minutes');
  a := hent('Skyderi på Amager i København'); b := hent('Knivstikkeri på Nørrebrogade i København');
  assert (select titel like 'Skyderi%' from haendelser where id = sag_af(a)) and (select titel = 'Person tilskadekommen' from haendelser where id = sag_af(b)), 'storby, samme gade';
  -- Et indbrud eller røveri sluger stadig ikke nyheden
  perform nulstil();
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Røveri med kniv', 'Odense', 'Politi'), ('112', 'Indbrud', 'Odense', 'Politi');
  a := hent('Knivstikkeri i Odense');
  assert (select titel like 'Knivstikkeri%' from haendelser where id = sag_af(a)) and push_i('Odense') = 3, 'røveri i storby';
  perform nulstil();
  -- 112-meldingen er lukket automatisk efter en time: stadig samme sag
  insert into haendelser (kilde, titel, adresse, kategori, oprettet, sidst_aktiv) values ('112', 'Person tilskadekommen', '7800 Skive', 'Politi', now() - interval '70 minutes', now() - interval '70 minutes');
  perform luk_gamle(); truncate push_ny;
  assert sag_af(hent('Knivstikkeri i Skive')) is not null and (select count(*) from haendelser) = 1 and push_i('7800 Skive') = 0, 'lukket 112-melding';
  perform nulstil();
  assert sag_af(hent('Dobbeltdrab på Østerbro')) is not null and sag_af(hent('Kvinde stukket ihjel i Haslev')) is not null, 'når frem gennem filteret';
  perform nulstil();
  -- Samme gadenavn i to byer
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Knivstik', 'Nørregade, 7500 Holstebro', 'Politi');
  a := hent('Mand skudt på Nørregade i Odense'); assert (select adresse = 'Odense' from haendelser where id = sag_af(a)), 'gade i anden by';
  perform nulstil();
  -- Trafikulykke: "dræbt" kobles til ulykken og giver ikke en voldssag
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Trafikulykke', 'Vejle', 'Trafik');
  a := hent('Person dræbt i Vejle', 'To køretøjer stødte sammen på Horsensvej i Vejle.'); assert (select count(*) from haendelser) = 1, 'dræbt i trafikulykke';
  perform nulstil();

  -- To byer med samme navn, og en overskrift som er_112_nyhed ikke kender
  a := hent('Knivstikkeri i Nykøbing Falster'); b := hent('Knivstikkeri i Nykøbing Mors'); assert sag_af(a) <> sag_af(b), 'to gange Nykøbing';
  assert sag_af(hent('Skudepisode i Fredericia')) is not null, 'skudepisode når frem';
  a := hent('Skyderi i Odense: Mand anholdt i Malmø'); assert sag_af(a) is not null and push_i('Odense') = 1, 'anholdt i Malmø';
  perform nulstil();

  -- Kontoret har fjernet eller afvist nyheden: hverken ny sag eller ny kobling, når nyhederne hentes igen
  a := hent('Knivstikkeri i Ribe');
  perform nyhed_fjern(a); delete from haendelser;
  perform nyheder_saml(); assert sag_af(a) is null and i_by('Ribe') = 0, 'fjernet nyhed';
  b := hent('Indbrud i Ribe'); insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Indbrud i Ribe', 'Ribe', 'Politi');
  perform nyhed_afvis(b);
  perform nyheder_saml(); assert sag_af(b) is null, 'afvist nyhed';
  b := hent('Politiet søger vidner til indbrud i Ribe'); assert sag_af(b) is not null, 'almindelig nyhed kobles';
  perform nyhed_fjern(b);
  perform nyheder_saml(); assert sag_af(b) is null, 'fjernet almindelig nyhed kobles ikke igen';
  perform nulstil();

  -- Voldsnyheder, der afvises, hænges ikke på en tilfældig sag i byen
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Indbrud i København', 'København', 'Politi'), ('112', 'Indbrud i Skive', 'Skive', 'Politi');
  assert sag_af(hent('Dansk mand dræbt i skyderi i Malmø', 'Familien bor i København. Politiet efterforsker.')) is null, 'Malmø';
  assert sag_af(hent('Politiet frigiver billeder efter knivstikkeri i Skive')) is null, 'opfølgning uden sag';
  assert sag_af(hent('Knivstikkeri i Skive', null, '7 hours')) is null, 'for gammel';
  assert (select count(*) from haendelser) = 2, 'intet oprettet';
  -- Opfølgning og ældre nyhed må gerne på en rigtig voldssag
  insert into haendelser (kilde, titel, adresse, kategori) values ('112', 'Person stukket', 'Skive', 'Politi');
  assert sag_af(hent('Politiet frigiver billeder efter knivstikkeri i Skive ')) = (select id from haendelser where titel = 'Person stukket'), 'opfølgning på sag';
  assert sag_af(hent('Knivstikkeri i Skive ')) = (select id from haendelser where titel = 'Person stukket'), 'knivstik ikke på indbrud';
  -- Almindelige nyheder kobles som før
  a := hent('Politiet efterlyser vidner til indbrud i København');
  assert sag_af(a) = (select id from haendelser where titel = 'Indbrud i København'), 'almindelig kobling';

  assert not has_function_privilege('authenticated', 'nyhed_behandl(bigint)', 'execute') and not has_function_privilege('anon', 'nyhed_alvor_auto(bigint)', 'execute'), 'adgang';
end $$;
\echo 'OK: alle test bestået'
