-- Fotovagt 15.84, rettet i 15.86: en nyhed om knivstik, skyderi eller drab opretter selv en hændelse.
-- Baggrund: knivstikkeriet i Skive Anlæg 28/12-2026. DR's nyhed blev hentet kl. 01.51, men blev kun vist i
-- nyhedslisten. Hændelsen kom først ind kl. 06.15 via 112Meldinger.
--
-- Sådan behandles en ny nyhed (nyhed_behandl):
--  1. Har kontoret selv koblet, fjernet eller afvist nyheden, røres den ikke igen.
--  2. Handler overskriften ikke om grov vold, kobles den som før (nyhed_kobl_auto).
--  3. Handler den om grov vold, må den kun kobles til en voldssag i samme by:
--     en åben sag (36 timer) eller en afsluttet sag, der er oprettet for under 12 timer siden. Det giver ingen ny push.
--  4. Findes der ingen, oprettes en hændelse, når nyheden er højst 6 timer gammel, stedet er dansk, og overskriften ikke
--     er en opfølgning. En annulleret voldssag i samme by spærrer i 6 timer.
-- Kør efter nyhedsfeed.sql og nyhed-handlinger.sql. Kan køres flere gange. Slå fra igen: se nederst i filen.

begin;

-- ---------- Handler teksten om vold? ----------

-- Fælles for alle regler herunder, så de ikke kan glide fra hinanden.
-- Gader som "på Volden" og "Nørre Vold" fjernes, mens der stadig er forskel på store og små bogstaver.
create or replace function nyhed_voldsord(t text) returns boolean
language sql immutable set search_path = public as $$
  select x.t ~ '(knivstik|knivoverfald|knivdrab|knivangreb|skyderi|skudepisode|skuddrab|skudoffer|\mdrab(et)? (på|i|ved|nær)\M|\mdrabsforsøg|\mstukket\M.*(\mned\M|kniv|bryst|hals|mave|ryg|slagsmål)|\mskudt (og|på|ved|af)\M|\mskudt i\M(?! (gang|vejret)\M)|\m(person|personer|mand|mænd|kvinde|kvinder|dreng|pige|[0-9]{1,3}-årig|unge?|to|tre|fire) (er |blev |er blevet |bliver )?skudt\M)'
      or (x.t ~ '\mdræbt\M' and (
            -- et voldsord. "voldsom" er ikke vold
            x.t ~ '(\mkniv|\mskud(t|det)?\M|\mstukket\M|overfald|\mvold(en|elig|eligt|elige|smand|smanden|smandens|smænd|smændene|smændenes)?\M|gerningsm[aæ]nd|\mmyrdet\M|\mmord)'
            -- eller dræbt i et hjem, når det ikke er en ulykke eller brand
         or (x.t ~ '(\mfundet dræbt|lejlighed|\mhjem(met)?\M|\mvilla(en)?\M|\mbolig(en)?\M|\mopgang(en)?\M|rækkehus|parcelhus|sommerhus)'
             and x.t !~ '(ulykke|uheld|påkør|kollision|sammenstød|brand|brænd|\mild(en)?\M|eksplo|drukn|styrt|klemt|væltet|\mramt af\M)')))
    from (select lower(regexp_replace(regexp_replace(coalesce(t, ''),
            '\m([Pp]å|[Ii]|[Vv]ed|[Ff]ra|[Nn]ær|[Oo]mkring)\s+Volden\M', ' ', 'g'),
            '\m(Nørre|Nørr|Øster|Vester|Sønder|Gammel)\s+Vold\M', ' ', 'g')) t) x
$$;

-- Overskriften er en ny, grov voldshændelse, som må oprette en sag. Kun overskriften afgør emnet.
create or replace function er_grov_vold(titel text) returns boolean
language sql immutable set search_path = public as $$
  select nyhed_voldsord(titel)
    -- Fyrværkeri, billedsprog og dyr. Hele ord, så "Jægerspris", "jagten" og "hunden" ikke spærrer en rigtig sag
    and lower(coalesce(titel, '')) !~ '(fyrværkeri|bomberør|kanonslag|raket|skudt i (gang|vejret)|\mhund\M|\mulv\M|\mdyr\M|\mjagt\M|\mjæger(s|en|ens|e|es|ne|nes)?\M)'
    -- Retssager, gamle sager, baggrund, opfølgning og omtale
    and lower(coalesce(titel, '')) !~ '(grundlovsforhør|varetægt|\msigtet|\mtiltal|\mdømt|\midømmes|skyldig|drabssag|genoptag|genåbn|uopklaret|dokumentar|årsdag|\mår (siden|efter)|\mi (19|20)\d\d|fortæller|ruster|færre|flere (drab|skyderier)|bandeopgør|uagtsomt|frigiver billeder|\mløsladt|ny bog|\mbog om|\møver\M|øvelse)'
$$;

-- Er det en voldssag? Bruges på hændelser og på nyheder, der kun må kobles til en voldssag.
-- Dækker altid det, nyhed_voldsord siger ja til. "stukket af" og fyrværkeri er ikke vold.
create or replace function nyhed_voldsspor(t text) returns boolean
language sql immutable set search_path = public as $$
  select nyhed_voldsord(t)
      or (lower(coalesce(t, '')) ~ '(\mstukket\M(?! af\M)|\mskudt\M(?! i (gang|vejret)\M)|\mdrab(et|ene|s\w*)?\M)'
          and lower(coalesce(t, '')) !~ '(fyrværkeri|bomberør|kanonslag|raket)')
$$;

-- ---------- Hvor er det sket? ----------

-- Århus og Aarhus er samme by
create or replace function nyhed_by_noegle(navn text) returns text
language sql immutable set search_path = public as $$
  select case lower(coalesce(navn, '')) when 'århus' then 'aarhus' else lower(navn) end
$$;

-- Byen i teksten: "i Skive", "ved Nysted", "på Holmen" ... (postdistrikter uden "K", "C", "NV" osv.)
create or replace function nyhed_by(t text) returns text
language sql stable set search_path = public as $$
  select case when nyhed_by_noegle(b.navn) = 'aarhus' then 'Aarhus' else b.navn end
    from (
      select distinct regexp_replace(navn, '\s+[A-ZÆØÅ]{1,2}$', '') navn from postnumre
      union select 'Århus') b
   where length(b.navn) >= 2
     and t ~ ('\m(I|i|Ved|ved|På|på|Nær|nær|Omkring|omkring|for)\s+' || regexp_replace(b.navn, '([.()*+?\[\]\\^$|])', '\\\1', 'g') || '\M')
   order by position(b.navn in t), length(b.navn) desc limit 1
$$;

-- Kendte bydele, der ikke er postdistrikter. Vesterbro findes i flere byer og afgøres af resuméet, hvis det kan.
create or replace function nyhed_bydel(t text, sikker boolean) returns text
language sql immutable set search_path = public as $$
  select v.by_navn from (values
      ('Vollsmose', 'Odense', true),
      ('(Nørrebro|Østerbro|Amager|Amagerbro|Christianshavn|Christiania|Tingbjerg|Mjølnerparken|Sydhavnen|Nordvestkvarteret|Refshaleøen|Islands Brygge)', 'København', true),
      ('(Gellerup|Gellerupparken|Bispehaven|Toveshøj|Trøjborg|Frederiksbjerg)', 'Aarhus', true),
      ('Vesterbro', 'København', false)) v(navn, by_navn, er_sikker)
   where v.er_sikker = sikker
     and coalesce(t, '') ~ ('\m(I|i|Ved|ved|På|på|Nær|nær|Omkring|omkring)\s+' || v.navn || '\M')
   limit 1
$$;

-- Kendte steder i udlandet. "Mand fra Malmø skudt i København" er en dansk sag, så "fra" tæller ikke.
create or replace function nyhed_udland(t text) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(t, '') ~ ('\m([Ii]|[Vv]ed|[Pp]å|[Nn]ær|[Oo]mkring|[Uu]den for)\s+(det |den )?((nord|syd|øst|vest|Nord|Syd|Øst|Vest)(lige )?)?('
      -- Sverige, Norge, Finland og Tyskland
      || 'Sverige|[Ss]verige|Malm[øö]|Stockholm|G[øö]teborg|Helsingborg|Landskrona|Uppsala|Sk[åa]ne|[Ss]kåne|[ÖO]rebro|Link[öø]ping|Norrk[öø]ping|V[äæ]ster[åa]s|Kristianstad|Trelleborg|Ystad|Halmstad|Varberg|'
      || 'Norge|[Nn]orge|Oslo|Bergen|Trondheim|Stavanger|Kristiansand|Finland|Helsinki|Helsingfors|Island|Reykjavik|'
      || 'Tyskland|[Tt]yskland|Berlin|Hamborg|Hamburg|Flensborg|Kiel|Lübeck|Bremen|Hannover|München|Køln|Frankfurt|Leipzig|Dresden|Slesvig-Holsten|'
      -- Resten af Europa
      || 'Europa|Holland|Nederlandene|Amsterdam|Rotterdam|Belgien|Bruxelles|Antwerpen|Luxembourg|Frankrig|Paris|Marseille|Lyon|Nice|Storbritannien|England|Skotland|Wales|London|Manchester|Liverpool|Birmingham|Irland|Dublin|'
      || 'Spanien|Madrid|Barcelona|Mallorca|Malaga|Portugal|Lissabon|Italien|Rom|Milano|Napoli|Schweiz|Zürich|Østrig|Wien|Graz|Polen|Warszawa|Tjekkiet|Prag|Slovakiet|Ungarn|Budapest|Rumænien|Bulgarien|Grækenland|Athen|Tyrkiet|Istanbul|'
      || 'Serbien|Beograd|Kroatien|Bosnien|Kosovo|Montenegro|Albanien|Estland|Letland|Litauen|Ukraine|Kyiv|Rusland|Moskva|Belarus|'
      -- Resten af verden
      || 'USA|New York|Chicago|Texas|Florida|Californien|Los Angeles|Washington|Minneapolis|Canada|Mexico|Brasilien|Argentina|Colombia|Peru|Ecuador|Haiti|Israel|Gaza|Jerusalem|Vestbredden|Libanon|Syrien|Irak|Iran|Afghanistan|Pakistan|Indien|Kina|Japan|Thailand|Filippinerne|'
      || 'Australien|Sydney|New Zealand|Egypten|Marokko|Tunesien|Nigeria|Kenya|Somalia|Sudan|Sydafrika|Congo|Grønland|Nuuk|Færøerne)\M')
      or lower(coalesce(t, '')) ~ '(\mudlandet\M|\mi (en |et )?(svensk|norsk|tysk|fransk|engelsk|britisk|skotsk|irsk|amerikansk|canadisk|spansk|italiensk|polsk|hollandsk|belgisk|finsk|russisk|ukrainsk|tyrkisk|australsk)e?t?\M)'
$$;

-- Den danske by, sagen skal ligge i. null = udlandet eller ukendt sted.
create or replace function nyhed_sted(titel text, resume text) returns text
language sql stable set search_path = public as $$
  select case
    when nyhed_udland(titel) then null
    when nyhed_by(titel) is not null then nyhed_by(titel)
    when nyhed_bydel(titel, true) is not null then nyhed_bydel(titel, true)
    when nyhed_udland(resume) then null
    else coalesce(nyhed_by(coalesce(resume, '')), nyhed_bydel(resume, true), nyhed_bydel(titel, false), nyhed_bydel(resume, false)) end
$$;

-- ---------- Kobl eller opret ----------

-- Returnerer hændelsen, eller null når nyheden kun skal stå i nyhedslisten.
create or replace function nyhed_alvor_auto(a_id bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler; hid uuid; by_navn text; by_re text; tid timestamptz; ny boolean := false;
begin
  select * into a from nyhedsartikler where id = a_id;
  if a.id is null or a.haendelse_id is not null or a.koblet is not null or a.koblet_af is not null then return a.haendelse_id; end if;
  if not nyhed_voldsspor(a.titel) then return null; end if;
  by_navn := nyhed_sted(a.titel, a.resume);
  if by_navn is null then return null; end if;
  tid := coalesce(a.udgivet, a.hentet);
  by_re := '\m' || case when by_navn = 'Aarhus' then '(aarhus|århus)'
                        else regexp_replace(by_navn, '([.()*+?\[\]\\^$|])', '\\\1', 'g') end || '\M';
  perform pg_advisory_xact_lock(hashtext('nyhed_alvor'));

  -- Samme sag: en åben voldssag i byen, ellers en afsluttet fra de seneste 12 timer (luk_gamle() lukker selv efter en time)
  select h.id into hid from haendelser h
   where (h.status in ('ny', 'taget', 'ankommet') and h.oprettet > now() - interval '36 hours'
          or h.status = 'afsluttet' and h.oprettet > now() - interval '12 hours')
     and nyhed_voldsspor(concat_ws(E'\n', h.titel, h.tekst))
     and concat_ws(' ', h.adresse, h.omraade, h.titel) ~* by_re
   order by (h.status = 'afsluttet'), h.oprettet desc limit 1;

  if hid is null then
    if not er_grov_vold(a.titel) or tid < now() - interval '6 hours' then return null; end if;
    -- Kontoret har annulleret sagen
    if exists (select 1 from haendelser h
                where h.status = 'annulleret' and h.oprettet > now() - interval '6 hours'
                  and nyhed_voldsspor(concat_ws(E'\n', h.titel, h.tekst))
                  and concat_ws(' ', h.adresse, h.omraade, h.titel) ~* by_re) then return null; end if;
    ny := true;
    insert into haendelser (kilde, titel, tekst, adresse, kategori, url, app, cirka, status, offentlig)
    values ('nyhed', left(a.titel, 200),
            trim(both E'\n' from coalesce(a.resume, '') || E'\n\nLæs mere: ' || a.url),
            by_navn, 'Politi', a.url, a.kilde, true, 'ny', false)   -- kontoret afgør, om den skal på døgnrapporten
    returning id into hid;
  end if;
  update nyhedsartikler set haendelse_id = hid, koblet = 'auto', sted = coalesce(sted, by_navn) where id = a.id;
  update haendelser set nyheder = coalesce(nyheder, '[]') || jsonb_build_array(jsonb_build_object('url', a.url, 'titel', a.titel, 'tid', coalesce(a.udgivet, now())))
   where id = hid and not coalesce(nyheder, '[]') @> jsonb_build_array(jsonb_build_object('url', a.url));
  insert into logbog (haendelse_id, handling)
  values (hid, case when ny then 'oprettet automatisk fra nyhed: ' else 'nyhed koblet automatisk: ' end || left(a.kilde || ' – ' || a.titel, 200));
  return hid;
exception when others then   -- en fejl her må aldrig stoppe hentningen af nyheder
  raise warning 'nyhed_alvor_auto(%): %', a_id, sqlerrm;
  return null;
end $$;

-- Én indgang for hver nyhed. En voldsnyhed går aldrig videre til nyhed_kobl_auto, for den kan hænge den på et indbrud i samme by.
create or replace function nyhed_behandl(a_id bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler;
begin
  select * into a from nyhedsartikler where id = a_id;
  if a.id is null or a.haendelse_id is not null or a.koblet is not null or a.koblet_af is not null then return a.haendelse_id; end if;
  if nyhed_voldsspor(a.titel) then return nyhed_alvor_auto(a_id); end if;
  return nyhed_kobl_auto(a_id);
end $$;

revoke execute on function nyhed_voldsord(text), er_grov_vold(text), nyhed_voldsspor(text), nyhed_by_noegle(text), nyhed_by(text), nyhed_bydel(text, boolean),
  nyhed_udland(text), nyhed_sted(text, text), nyhed_alvor_auto(bigint), nyhed_behandl(bigint) from public, anon, authenticated;

-- Kobl på nyhedshentningen. Kun kaldene skiftes ud, så kilder, der er lagt til siden (fx Skive Folkeblad), bliver stående.
do $do$ declare def text; ny text; begin
  def := pg_get_functiondef('public.nyheder_saml()'::regprocedure);
  ny := replace(def, 'if nyhed_kobl_auto(nyt) is null then perform nyhed_alvor_auto(nyt); end if;', 'perform nyhed_behandl(nyt);');  -- 15.84
  ny := replace(ny, 'perform nyhed_kobl_auto(nyt);', 'perform nyhed_behandl(nyt);');                                               -- før 15.84
  ny := replace(ny, 'perform nyhed_kobl_auto(id) from', 'perform nyhed_behandl(id) from');
  if ny ~ 'nyhed_(kobl|alvor)_auto' or position('nyhed_behandl(nyt)' in ny) = 0 or position('nyhed_behandl(id)' in ny) = 0 then
    raise exception 'nyheder_saml() ser anderledes ud end ventet – intet er ændret';
  end if;
  if ny is distinct from def then execute ny; end if;
end $do$;

commit;

-- Slå fra igen (de oprettede hændelser bliver liggende):
--   create or replace function er_grov_vold(titel text) returns boolean language sql immutable as $$ select false $$;
