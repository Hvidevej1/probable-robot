-- Fotovagt 15.84, rettet i 15.86: en nyhed om knivstik, skyderi eller drab opretter selv en hændelse.
-- Baggrund: knivstikkeriet i Skive Anlæg 28/12-2026. DR's nyhed blev hentet kl. 01.51, men blev kun vist i
-- nyhedslisten. Hændelsen kom først ind kl. 06.15 via 112Meldinger.
--
-- Sådan behandles en ny nyhed (nyhed_behandl):
--  1. Har kontoret selv koblet, fjernet eller afvist nyheden, røres den ikke igen.
--  2. Handler overskriften ikke om grov vold, kobles den som før (nyhed_kobl_auto).
--  3. Handler den om grov vold, må den kun kobles til en voldssag i samme by:
--     en sag fra de seneste 36 timer, også en afsluttet, eller en frisk 112-melding, der ligner (i storbyer højst 90 minutter før nyheden, eller i samme gade). Det giver ingen ny push.
--  4. Findes der ingen, oprettes en hændelse, når nyheden er højst 6 timer gammel, stedet er dansk, og overskriften ikke
--     er en opfølgning. En annulleret voldssag i samme by spærrer i 6 timer (3 i storbyer).
-- Kør efter nyhedsfeed.sql og nyhed-handlinger.sql. Kan køres flere gange, men er alarmen slået fra, slås den til igen. Køres nyhedsfeed.sql igen, skal denne køres bagefter. Slå fra igen: se nederst i filen.

begin;

-- Funktionerne fra 15.84 skrives helt om herunder. Er de ændret af andre siden 29/12-2026, stoppes der, så intet går tabt.
do $do$ declare r record; begin
  for r in select p.oid::regprocedure navn, p.prosrc from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname in ('nyhed_by', 'er_grov_vold', 'nyhed_alvor_auto') loop
    if md5(r.prosrc) not in ('c5969c78b91ae81861a8ee67dc5d96c6', '9da2d4822608ab4dded95deaf234e92f', '8ad6c1497bb157508c334cf8605b381b')   -- i drift 29/12-2026
       and position('Fotovagt 15.86' in r.prosrc) = 0 and r.prosrc !~ '^\s*select false\s*$' then
      raise exception '% er ændret siden 29/12-2026 – intet er ændret. Flet ændringen ind i nyhed-alvorlig.sql først', r.navn;
    end if;
  end loop;
end $do$;

-- ---------- Handler teksten om vold? ----------

-- Ord, der i sig selv betyder grov vold
create or replace function nyhed_staerkt_ord(t text) returns boolean
language sql immutable set search_path = public as $$
  select lower(coalesce(t, '')) ~ '(knivstik|knivstukket|skudveksling|knivoverfald|knivdrab|knivangreb|skyderi|skudepisode|skuddrab|skudoffer|dobbeltdrab|ramt af (et |flere )?skud\M|\mskud affyret|affyret skud|\mskudt? mod (en |et |to )?(bil|hus|villa|lejlighed|bolig|mand|person|politi|dør|vindue|butik|café)|\mdrab(et)? (på|i|ved|nær)\M|\mdrabsforsøg|\mstukket (ned|ihjel|med kniv)\M|\mmyrdet\M|\m(kniv|skud)dræbt\M|(overfald|angreb)\w* .{0,20}\mkniv)'
$$;

-- Ulykke, brand eller andet, hvor nogen er dræbt uden at det er vold. Bruges på overskrifter
create or replace function nyhed_ulykke(titel text) returns boolean
language sql immutable set search_path = public as $$
  select lower(coalesce(titel, '')) ~ '(ulykke|uheld|påkør|kollision|sammenstød|stød(te)? sammen|brand(en)?\M|brænd|\mild(en)?\M|eksplo|drukn|styrt|klemt|væltet|\mramt af\M(?! (et |flere )?skud)|\mkørt (ned|over|ihjel)\M|trafik|motorvej|\me\d{2}\M|\mrute \d|lastbil|varevogn|\maf (en )?(bil|taxa|bus)\M|bilist|cyklist|cykel|motorcykel|knallert|fodgænger|gående|traktor|\mtog(et)?\M|letbane|\mfly(et)?\M|kulilte|forgift|lavine|jordskred|\mlyn(et)?\M|\mtræ(et)?\M|arbejds|byggeplads|maskine|jordskælv|\mkrig|soldat|luftangreb|bombe)'
$$;

-- Fælles for alle regler herunder, så de ikke kan glide fra hinanden. "dræbt" er vold, når der hverken står ulykke, brand eller lignende.
create or replace function nyhed_voldsord(t text) returns boolean
language sql immutable set search_path = public as $$
  select nyhed_staerkt_ord(x.t)
      or x.t ~ '(\mstukket\M.*(\mned\M|kniv|bryst|hals|mave|ryg|slagsmål)|\mstukket i (?!(brand|af|øjnene))|\mskudt (og|på|ved)\M|\mskudt i\M(?! (gang|vejret|sænk|knæ|test)\M))'
      or x.t ~ '\m(person|personer|mand|mænd|kvinde|kvinder|dreng|pige|betjent|[0-9]{1,3}-årig|unge?|to|tre|fire) (er |blev |er blevet |bliver )?(skudt\M(?! i test)|stukket\M(?! (af|i brand)\M))'
      or (x.t ~ '\mdræbt\M' and (x.t ~ '(\mkniv|\mskud(t|det)?\M|\mstukket\M|overfald|\mvold(en|elig|eligt|elige|smand|smanden|smandens|smænd|smændene|smændenes)?\M|gerningsm[aæ]nd|\mmord)'
                                or not nyhed_ulykke(x.t)))
    -- Gader som "på Volden" og "Nørre Vold" fjernes, mens der stadig er forskel på store og små bogstaver
    from (select lower(regexp_replace(regexp_replace(coalesce(t, ''),
            '\m([Pp]å|[Ii]|[Vv]ed|[Ff]ra|[Nn]ær|[Oo]mkring)\s+Volden\M', ' ', 'g'),
            '\m(Nørre|Nørr|Øster|Vester|Sønder|Gammel)\s+Vold\M', ' ', 'g')) t) x
$$;

-- Bruger overskriften ordene om noget andet: fyrværkeri, film, billedsprog, dyr og insekter?
-- "på jagt efter gerningsmanden", "politi med hund" og "stukket ned på festival" er ikke noget andet. Bruges kun på overskrifter.
create or replace function nyhed_ikke_vold(titel text) returns boolean
language sql immutable set search_path = public as $$
  select (x.t ~ 'fyrværkeri' and x.t !~ '(skyderi|knivstik)')
      or x.t ~ '(bomberør|kanonslag|raket|skudt i (gang|vejret)|\mfilm(en)?\M.{0,15}\mskudt|musikvideo|tv-serie|hveps|\mbi(er)?\M|fjæsing|stukket af (en |flere )?brandm)'
      or x.t ~ '(?<!politiet på )\mjagt(en)?\M(?! (på|efter)\M)|\mjæger(s|en|ens|e|es|ne|nes)?\M'
      or x.t ~ '(?<!med )(?<!med sin )\m(ulv(e|en|ene)?|ræv(e|en)?|vildsvin(et|ene)?|krondyr(et)?|kronhjort(e|en)?|rådyr(et)?|dådyr(et)?|hjort(e|en)?|råbuk(ke|ken)?|sæl(er|en|erne)?|svane(r|n|rne)?|mårhund(e|en)?|hund(e|en|ene)?|hest(e|en|ene)?|ko(en)?|køer(ne)?|tyr(e|en)?|kat(te|ten)?|dyr(et|ene)?)\M.{0,20}\m(skudt|dræbt|stukket)\M'
      or x.t ~ '\m((skudt|dræbt|stukket)( af)?|drab på) (en |et |sin |sit )?(ulv(e|en|ene)?|ræv(e|en)?|vildsvin(et|ene)?|krondyr(et)?|kronhjort(e|en)?|rådyr(et)?|dådyr(et)?|hjort(e|en)?|råbuk(ke|ken)?|sæl(er|en|erne)?|svane(r|n|rne)?|mårhund(e|en)?|hund(e|en|ene)?|hest(e|en|ene)?|ko(en)?|køer(ne)?|tyr(e|en)?|kat(te|ten)?|dyr(et|ene)?)\M'
    from (select lower(coalesce(titel, '')) t) x
$$;

-- Overskriften er en ny, grov voldshændelse, som må oprette en sag. Kun overskriften afgør emnet.
create or replace function er_grov_vold(titel text) returns boolean   -- "slå fra" nederst i filen skifter kun denne ud
language sql immutable set search_path = public as $$
  -- Fotovagt 15.86
  select nyhed_voldsord(titel) and not nyhed_ikke_vold(titel)
    -- Retssager og gamle sager
    and lower(coalesce(titel, '')) !~ '(grundlovsforhør|varetægt|\msigtet|\mtiltal|\mdømt|\midømt|\midømmes|\mdømmes|domfæld|\mskyldig|frikend|frifund|frifind|livstid|\manklag|forvaring|tilstå|erkend|retsmøde|forsøgt dræbt|rystede|drabssag|genoptag|genåbn|uopklaret|årsdag|\mår (siden|efter)|\mi (19|20)\d\d)'
    -- Baggrund, opfølgning, tal og omtale
    and lower(coalesce(titel, '')) !~ '(dokumentar|fortæller|ruster|færre|flere (drab|skyderier|knivstikkerier)|antallet af|statistik|stigning|bandeopgør|uagtsomt|frigiver billeder|\mløsladt|ny bog|\mbog om|\møver\M|øvelse|fakkeltog|mindehøjtidelighed|\mmindes\M|begravet|begraves|demonstration(er)? (mod|efter)|visitationszone)'
    -- Afkræftet: "Politiet afviser skyderi", "Falsk alarm", "skyderi var fyrværkeri"
    and lower(coalesce(titel, '')) !~ '(falsk alarm|\mafvis(er|te) (skyderi|skud|knivstik|drab)|\m(intet|ikke|ingen) (skyderi|skud|knivstik|drab)|(skyderi|skud|knivstik)\w* .{0,30}\mvar (bare |blot |kun )?(fyrværkeri|en øvelse|falsk))'
$$;

-- Nyheden handler om vold (også retssager og opfølgning) og må derfor kun kobles til en voldssag.
-- "dræbt" alene er ikke vold, når resuméet fortæller om en ulykke.
create or replace function nyhed_om_vold(titel text, resume text) returns boolean
language sql immutable set search_path = public as $$
  select not nyhed_ikke_vold(titel)
     and (nyhed_voldsord(titel) or lower(coalesce(titel, '')) ~ '(\mstukket\M(?! af\M)|\mskudt\M|\mdrab(et|ene|s\w*)?\M)')
     and not (lower(titel) ~ '\mdræbt\M' and not nyhed_staerkt_ord(titel)
              -- står der en ulykke i resuméet, vinder den, også når politiet efterforsker eller har sigtet nogen
              and lower(coalesce(resume, '')) ~ '(ulykke|uheld|påkør|kollision|sammenstød|stødte sammen|(kørt|kørte) (sammen|galt|ned|over)|herredømmet|grøft|\mramt af (en |et )?(bil|lastbil|tog|bus|varevogn|træ)|\w*brand(en)?\M|\mild(en)?\M|flammer|kulilte|drukn|eksplo|styrt|gående|cyklist|arbejdstilsyn|(fik|fået) en .{0,30} over sig)'
              and lower(resume) !~ '(\mdrab|gerningsm|overfald|\mvold(en|elig|eligt)?\M|\mkniv|\mskud|stukket)')
$$;

-- Er hændelsen en voldssag? Overskriften, teksten eller en nyhed, der allerede er koblet på, skal handle om vold.
-- Teksten må gerne nævne fyrværkeri eller en hund; det er kun overskriften, der kan gøre sagen til noget andet.
create or replace function nyhed_voldssag(h haendelser) returns boolean
language sql stable set search_path = public as $$
  select nyhed_staerkt_ord(h.titel) or lower(h.titel) ~ '(^skud\M|\mskud hørt|hørt skud)'
      or (not nyhed_ikke_vold(h.titel) and (nyhed_om_vold(h.titel, h.tekst) or nyhed_staerkt_ord(h.tekst)
            or lower(coalesce(h.tekst, '')) ~ '(\mstukket\M(?! af\M)|\mskudt\M(?! i (gang|vejret)\M)|\mdrab(et)?\M)'))
      or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(h.nyheder) = 'array' then h.nyheder else '[]' end) n where nyhed_om_vold(n->>'titel', null))
$$;

-- 112-meldinger, der måske er den samme sag: "Overfald", "Person med kniv", "Slagsmål", "Person tilskadekommen". Røveri og indbrud er andre sager.
-- Bruges kun på friske, åbne sager, for ellers kan et gammelt overfald skjule et skyderi.
create or replace function nyhed_maaske_vold(h haendelser) returns boolean
language sql stable set search_path = public as $$
  select x.t ~ '(\mkniv|\mskud|overfald|\mvold(en|elig|eligt|sepisode)?\M|slagsmål|politiaktion|politiopbud|politiforretning|tilskadekom|livløs|mistænkeligt dødsfald|sårede?\M)' and x.t !~ '(røveri|indbrud|ulykke|uheld|brand)'
     and not nyhed_ikke_vold(h.titel)
     and h.oprettet > now() - case when h.status in ('taget', 'ankommet') then interval '12 hours' else interval '2 hours' end
    from (select lower(concat_ws(' ', h.titel, h.tekst)) t) x
$$;

-- ---------- Hvor er det sket? ----------

-- Byen skrives på flere måder: Århus/Aarhus, Åbenrå/Aabenraa ... Navnet laves om til et mønster, der passer på dem alle (små bogstaver).
create or replace function nyhed_by_re(navn text) returns text
language sql immutable set search_path = public as $$
  select case navn
    when 'Kongens Lyngby' then '\m(kongens |kgs\.? )?lyngby\M'
    when 'Taastrup' then '\m(høje[- ])?(taa|tå)strup\M'
    when 'Nykøbing' then '\mnykøbing\M'
    when 'Nykøbing F' then '\mnykøbing f(\.|alster)?\M'
    when 'Nykøbing M' then '\mnykøbing m(\.|ors)?\M'
    when 'Nykøbing Sj' then '\mnykøbing sj(\.|ælland)?\M'
    else '\m' || replace(regexp_replace(lower(navn), '([.()*+?\[\]\\^$|])', '\\\1', 'g'), 'aa', '(aa|å)') || '\M' end
$$;

-- Byen i teksten: "i Skive", "ved Nysted", "på Holmen", "i det centrale Odense", "Skive: ..." (postdistrikter uden "K", "C", "NV" osv.)
-- Stort begyndelsesbogstav kræves, så "i give" ikke bliver til byen Give.
create or replace function nyhed_by(t text) returns text
language sql stable set search_path = public as $$
  -- Fotovagt 15.86
  with x as materialized (
    select regexp_replace(regexp_replace(t, '\mNr\.\s', 'Nørre ', 'g'), '\mSdr\.\s', 'Sønder ', 'g') t),
  -- Først en hurtig sortering, så de tunge mønstre kun prøves på navne, der står i teksten
  b as materialized (
    select n.navn, nyhed_by_re(n.navn) re from x,
      (select distinct case when navn like 'Nykøbing %' then navn else regexp_replace(navn, '\s+[A-ZÆØÅ]{1,2}$', '') end navn from postnumre union select 'Nykøbing') n
     where length(n.navn) >= 2
       and position(case when n.navn = 'Kongens Lyngby' then 'lyngby' else replace(lower(split_part(n.navn, ' ', 1)), 'å', 'aa') end in replace(lower(x.t), 'å', 'aa')) > 0)
  select b.navn from b, x
   where (lower(x.t) ~ ('\m(i|ved|på|nær|omkring|for)\s+((det|den)\s+)?((centrale|indre|ydre|nordlige|sydlige|østlige|vestlige)\s+)?' || b.re)
          or lower(x.t) ~ ('^' || b.re || '\s*:'))
     -- Stedet skal være skrevet med stort, så "stukket i hals" ikke bliver til byen Hals
     and substr(x.t, regexp_instr(lower(x.t), b.re), 1) = upper(substr(x.t, regexp_instr(lower(x.t), b.re), 1))
   order by regexp_instr(lower(x.t), b.re), length(b.navn) desc limit 1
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
      || 'Sverige|[Ss]verige|Malm[øö]|Stockholm|G[øö]teborg|Helsingborg|Landskrona|Uppsala|Sk[åa]ne|[Ss]kåne|[ÖO]rebro|Link[öø]ping|Norrk[öø]ping|V[äæ]ster[åa]s|Kristianstad|Trelleborg|Ystad|Halmstad|Varberg|Lund(?! ved)|V[äæ]xj[öø]|Bor[åa]s|Eskilstuna|S[öø]dert[äæ]lje|Kalmar|Karlstad|'
      || 'Norge|[Nn]orge|Oslo|Bergen|Trondheim|Stavanger|Kristiansand|Finland|Helsinki|Helsingfors|Island|Reykjavik|'
      || 'Tyskland|[Tt]yskland|Berlin|Hamborg|Hamburg|Flensborg|Kiel|Lübeck|Bremen|Hannover|München|Køln|Frankfurt|Leipzig|Dresden|Slesvig-Holsten|'
      -- Resten af Europa
      || 'Europa|Holland|Nederlandene|Amsterdam|Rotterdam|Belgien|Bruxelles|Antwerpen|Luxembourg|Frankrig|Paris|Marseille|Lyon|Nice|Storbritannien|England|Skotland|Wales|London|Manchester|Liverpool|Birmingham|Irland|Dublin|'
      || 'Spanien|Madrid|Barcelona|Sevilla|Valencia|Mallorca|Malaga|Marbella|Gran Canaria|Tenerife|Lanzarote|Portugal|Lissabon|Italien|Rom|Milano|Napoli|Schweiz|Zürich|Østrig|Wien|Graz|Polen|Warszawa|Tjekkiet|Prag|Praha|Slovakiet|Ungarn|Budapest|Rumænien|Bulgarien|Grækenland|Athen|Kreta|Rhodos|Cypern|Malta|Tyrkiet|Istanbul|'
      || 'Serbien|Beograd|Kroatien|Bosnien|Kosovo|Montenegro|Albanien|Estland|Letland|Litauen|Ukraine|Kyiv|Rusland|Moskva|Belarus|'
      -- Resten af verden
      || 'USA|New York|Chicago|Texas|Florida|Californien|Los Angeles|Washington|Minneapolis|Atlanta|Boston|Houston|Philadelphia|Canada|Cuba|Mexico|Brasilien|Argentina|Colombia|Peru|Ecuador|Haiti|Israel|Gaza|Jerusalem|Vestbredden|Libanon|Syrien|Irak|Iran|Afghanistan|Pakistan|Indien|Kina|Japan|Thailand|Bali|Vietnam|Dubai|Qatar|Filippinerne|'
      || 'Australien|Sydney|New Zealand|Egypten|Marokko|Tunesien|Nigeria|Kenya|Somalia|Sudan|Sydafrika|Congo|Grønland|Nuuk|Færøerne)\M')
      or lower(coalesce(t, '')) ~ '(\mudlandet\M|\mi (en |et )?(svensk|norsk|tysk|fransk|engelsk|britisk|skotsk|irsk|amerikansk|canadisk|spansk|italiensk|polsk|hollandsk|belgisk|finsk|russisk|ukrainsk|tyrkisk|australsk)e?t?\M)'
$$;

-- Den del af overskriften, der fortæller, hvor volden skete. "Skyderi i København: Mand anholdt i Malmø" → "Skyderi i København".
-- Hvor nogen er anholdt eller eftersøgt, siger ikke, hvor det skete.
create or replace function nyhed_gerningsdel(titel text, kun_vold boolean) returns text
language sql immutable set search_path = public as $$
  select coalesce(string_agg(regexp_replace(d.del, '\m([Aa]nholdt|[Pp]ågrebet|[Ff]anget|[Tt]ilbageholdt|[Ff]ængslet|[Ee]fterlyst|[Ee]ftersøgt|[Uu]dleveret|[Ff]lygtet|[Pp]olitiet)( (nu|også|nær))? (i|ved|på|til|fra) [A-ZÆØÅÖÄ][[:alpha:]]+', '\1', 'g'), '. ' order by d.nr), '')
    from regexp_split_to_table(coalesce(titel, ''), '(:|\s[-–—]\s|[.!?;]\s|,\s)') with ordinality d(del, nr)
   where not kun_vold or nyhed_om_vold(d.del, null) or lower(d.del) ~ '\mdræbt\M'
$$;

-- Det første sted i en tekst: en dansk by, '' for udlandet eller null, når der ikke står noget sted
create or replace function nyhed_foerste_sted(t text) returns text
language sql stable set search_path = public as $$
  select case when d.navn is null then case when nyhed_udland(t) then '' end
              -- udlandet før den danske by
              when nyhed_udland(left(t, greatest(coalesce(nullif(regexp_instr(lower(t), nyhed_by_re(d.navn)), 0), length(t)) - 1, 0))) then ''
              else d.navn end
    from (select coalesce(nyhed_by(t), nyhed_bydel(t, true)) navn) d
$$;

-- Den danske by, sagen skal ligge i. '' = udlandet, null = ukendt sted.
-- Rækkefølge: stedet efter voldsordet ("Dansker fra Odense skudt i Malmø"), resten af overskriften, resuméet.
create or replace function nyhed_sted(titel text, resume text) returns text
language sql stable set search_path = public as $$
  select coalesce(
    nyhed_foerste_sted(substring(d.vold from '(?i)((?:kniv|skyderi|skud|stukket|dræbt|drab|overfald|myrdet).*)$')),
    nyhed_foerste_sted(d.vold),
    (select nyhed_by(titel) where lower(titel) ~ ('^' || nyhed_by_re(nyhed_by(titel)) || '\s*:')),
    nyhed_foerste_sted(d.alt),
    nyhed_foerste_sted(nyhed_gerningsdel(resume, false)),
    nyhed_by(coalesce(resume, '')), nyhed_bydel(titel, false), nyhed_bydel(resume, false), nyhed_by(titel))
  from (select nyhed_gerningsdel(titel, true) vold, nyhed_gerningsdel(titel, false) alt) d
$$;

-- ---------- Kobl eller opret ----------

-- Returnerer hændelsen, eller null når nyheden kun skal stå i nyhedslisten.
create or replace function nyhed_alvor_auto(a_id bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler; hid uuid; by_navn text; by_re text; gade_re text; storby text; tid timestamptz; ny boolean := false;
begin   -- Fotovagt 15.86
  select * into a from nyhedsartikler where id = a_id;
  if a.id is null or a.haendelse_id is not null or a.koblet is not null or a.koblet_af is not null then return a.haendelse_id; end if;
  if not nyhed_om_vold(a.titel, a.resume) then return null; end if;
  tid := coalesce(a.udgivet, a.hentet);
  by_navn := nyhed_sted(a.titel, a.resume);
  if by_navn = '' then return null; end if;   -- udlandet
  by_re := nyhed_by_re(by_navn);
  -- I de store byer kan 112-sagen stå med bydelen ("2500 Valby"), som kun resuméet nævner
  storby := case by_navn when 'København' then '\m[12]\d{3}\M' when 'Aarhus' then '\m8\d{3}\M' when 'Odense' then '\m5\d{3}\M' when 'Aalborg' then '\m9\d{3}\M' end;   -- postnumre
  if storby is not null and nyhed_by(a.resume) <> by_navn then
    by_re := by_re || '|' || nyhed_by_re(nyhed_by(a.resume));
  end if;
  -- En gade må gerne finde en sag, men opretter ingen
  select '\m(' || string_agg(distinct lower(g[1]), '|') || ')\M' into gade_re
    from regexp_matches(concat_ws(' ', a.titel, a.resume), '\m([A-ZÆØÅ][a-zæøå]{2,}(?:vej|gade|allé|alle|stræde|torv|plads|parken))\M', 'g') g;
  if by_re is null and gade_re is null then return null; end if;
  perform pg_advisory_xact_lock(hashtext('nyhed_alvor'));

  -- Samme sag, i den rækkefølge:
  --  1. en voldssag fra de seneste 36 timer. Også en afsluttet, for luk_gamle() lukker selv efter en time, og sagen omtales igen dagen efter
  --  2. en frisk 112-melding (åben eller lukket automatisk), der måske er den samme (nyhed_maaske_vold).
  --     I storbyer kun i samme gade, eller når 112-meldingen er højst 90 minutter ældre
  --     og højst 45 minutter nyere end nyheden (Hans' valg 31/12-2026:
  --     hellere en overset push end to om samme sag)
  -- Står der en by i nyheden, skal den passe. En gade alene tæller kun uden by og inden for samme storby.
  select h.id into hid from haendelser h,
    lateral (select lower(concat_ws(' ', h.adresse, h.omraade, h.titel)) sted) x,
    lateral (select coalesce(x.sted ~ gade_re and (by_re is null or x.sted ~ by_re or x.sted ~ storby), false) gade) g
   where h.oprettet > now() - interval '36 hours' and h.status <> 'annulleret'
     and (x.sted ~ by_re or g.gade)
     and case when nyhed_voldssag(h) then true
              else (h.status <> 'afsluttet' or h.auto_lukket) and (storby is null or g.gade or h.oprettet between least(tid, now()) - interval '90 minutes' and tid + interval '45 minutes') and nyhed_maaske_vold(h) end
   order by g.gade desc, nyhed_voldssag(h) desc, (h.status = 'afsluttet'), h.oprettet desc limit 1;

  if hid is null then
    if by_navn is null or not er_grov_vold(a.titel) or tid < now() - interval '6 hours' then return null; end if;
    -- Kontoret har annulleret sagen. Der regnes fra nyhedens tid, så den samme nyhed ikke slipper igennem senere
    if exists (select 1 from haendelser h
                where h.status = 'annulleret' and h.oprettet > least(tid, now()) - case when storby is null then interval '6 hours' else interval '3 hours' end   -- i en storby kan det være en anden sag
                  and nyhed_voldssag(h) and lower(concat_ws(' ', h.adresse, h.omraade, h.titel)) ~ by_re) then return null; end if;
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
  if nyhed_om_vold(a.titel, a.resume) then return nyhed_alvor_auto(a_id); end if;
  return nyhed_kobl_auto(a_id);
end $$;

revoke execute on function nyhed_staerkt_ord(text), nyhed_ulykke(text), nyhed_voldsord(text), nyhed_ikke_vold(text), er_grov_vold(text), nyhed_om_vold(text, text),
  nyhed_voldssag(haendelser), nyhed_maaske_vold(haendelser), nyhed_by_re(text), nyhed_by(text), nyhed_bydel(text, boolean), nyhed_udland(text),
  nyhed_gerningsdel(text, boolean), nyhed_foerste_sted(text), nyhed_sted(text, text), nyhed_alvor_auto(bigint), nyhed_behandl(bigint) from public, anon, authenticated;

-- Kobl på nyhedshentningen. Kun kaldene skiftes ud, så kilder, der er lagt til siden (fx Skive Folkeblad), bliver stående.
do $do$ declare def text; ny text; begin
  def := pg_get_functiondef('public.nyheder_saml()'::regprocedure);
  ny := replace(def, 'if nyhed_kobl_auto(nyt) is null then perform nyhed_alvor_auto(nyt); end if;', 'perform nyhed_behandl(nyt);');  -- 15.84
  ny := replace(ny, 'perform nyhed_kobl_auto(nyt);', 'perform nyhed_behandl(nyt);');                                               -- før 15.84
  ny := replace(ny, 'perform nyhed_kobl_auto(id) from', 'perform nyhed_behandl(id) from');
  -- er_112_nyhed kender ikke fx "skudepisode", "dobbeltdrab" og "stukket ihjel"
  ny := replace(ny, 'continue when not er_112_nyhed(titel || '' '' || coalesce(resume, ''''));',
                    'continue when not er_112_nyhed(titel || '' '' || coalesce(resume, '''')) and not (nyhed_staerkt_ord(titel) and er_grov_vold(titel));');
  if position('nyhed_staerkt_ord' in ny) = 0 then raise exception 'nyheder_saml(): filteret ser anderledes ud end ventet – intet er ændret'; end if;
  if ny ~ 'nyhed_(kobl|alvor)_auto' or position('nyhed_behandl(nyt)' in ny) = 0 or position('nyhed_behandl(id)' in ny) = 0 then
    raise exception 'nyheder_saml() ser anderledes ud end ventet – intet er ændret';
  end if;
  if ny is distinct from def then execute ny; end if;
end $do$;

commit;

-- Slå fra igen (de oprettede hændelser bliver liggende):
--   create or replace function er_grov_vold(titel text) returns boolean language sql immutable as $$ select false $$;
