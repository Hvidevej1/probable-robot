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
-- Kør efter nyhedsfeed.sql og nyhed-handlinger.sql. Kan køres flere gange. Køres nyhedsfeed.sql igen, skal denne køres bagefter. Slå fra igen: se nederst i filen.

begin;

-- ---------- Handler teksten om vold? ----------

-- Fælles for alle regler herunder, så de ikke kan glide fra hinanden.
-- Gader som "på Volden" og "Nørre Vold" fjernes, mens der stadig er forskel på store og små bogstaver.
create or replace function nyhed_voldsord(t text) returns boolean
language sql immutable set search_path = public as $$
  select x.t ~ '(knivstik|knivoverfald|knivdrab|knivangreb|skyderi|skudepisode|skuddrab|skudoffer|ramt af (et |flere )?skud\M|\mskud affyret|affyret skud|\mdrab(et)? (på|i|ved|nær)\M|\mdrabsforsøg)'
      or x.t ~ '(\mstukket\M.*(\mned\M|kniv|bryst|hals|mave|ryg|slagsmål)|\mstukket i (?!(brand|af|øjnene))|\mskudt (og|på|ved)\M|\mskudt i\M(?! (gang|vejret|sænk|knæ)\M))'
      or x.t ~ '\m(person|personer|mand|mænd|kvinde|kvinder|dreng|pige|[0-9]{1,3}-årig|unge?|to|tre|fire) (er |blev |er blevet |bliver )?(skudt\M|stukket\M(?! (af|i brand)\M))'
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

-- Handler det om noget andet, der bruger de samme ord: fyrværkeri, film, billedsprog og dyr?
-- "på jagt efter gerningsmanden" og "politi med hund" er ikke jagt og dyr.
create or replace function nyhed_ikke_vold(t text) returns boolean
language sql immutable set search_path = public as $$
  select x.t ~ '(fyrværkeri|bomberør|kanonslag|raket|skudt i (gang|vejret)|\mfilm(en)?\M|musikvideo|tv-serie|festival)'
      or x.t ~ '\mjagt(en)?\M(?! (på|efter)\M)|\mjæger(s|en|ens|e|es|ne|nes)?\M'
      or x.t ~ '(?<!med )\m(ulv|ræv|vildsvin|krondyr|kronhjort|rådyr|dådyr|hjort|råbuk|sæl|svane|mårhund|hund|hest|ko|kø|tyr|kat|dyr)(e|en|et|ene|er|erne|n|ne)?\M.{0,20}\m(skudt|dræbt|stukket)\M'
      or x.t ~ '\m(skudt|dræbt|stukket) (af )?(en |et |sin |sit )?(ulv|ræv|vildsvin|krondyr|kronhjort|rådyr|dådyr|hjort|råbuk|sæl|svane|mårhund|hund|hest|ko|tyr|kat|dyr)(e|en|et|ene|er|erne|n|ne)?\M'
    from (select lower(coalesce(t, '')) t) x
$$;

-- Overskriften er en ny, grov voldshændelse, som må oprette en sag. Kun overskriften afgør emnet.
create or replace function er_grov_vold(titel text) returns boolean
language sql immutable set search_path = public as $$
  select nyhed_voldsord(titel) and not nyhed_ikke_vold(titel)
    -- Retssager og gamle sager
    and lower(coalesce(titel, '')) !~ '(grundlovsforhør|varetægt|\msigtet|\mtiltal|\mdømt|\midømt|\midømmes|\mdømmes|domfæld|\mskyldig|frikend|frifund|frifind|livstid|\manklag|forvaring|drabssag|genoptag|genåbn|uopklaret|årsdag|\mår (siden|efter)|\mi (19|20)\d\d)'
    -- Baggrund, opfølgning, tal og omtale
    and lower(coalesce(titel, '')) !~ '(dokumentar|fortæller|ruster|færre|flere (drab|skyderier|knivstikkerier)|antallet af|statistik|stigning|bandeopgør|uagtsomt|frigiver billeder|\mløsladt|ny bog|\mbog om|\møver\M|øvelse|fakkeltog|mindehøjtidelighed|\mmindes\M|begravelse|demonstration|visitationszone)'
$$;

-- Nyheden handler om vold (også retssager og opfølgning) og må derfor kun kobles til en voldssag.
-- Dækker altid det, nyhed_voldsord siger ja til. "stukket af" og fyrværkeri er ikke vold.
create or replace function nyhed_voldsspor(t text) returns boolean
language sql immutable set search_path = public as $$
  select (nyhed_voldsord(t) or lower(coalesce(t, '')) ~ '(\mstukket\M(?! af\M)|\mskudt\M(?! i (gang|vejret)\M)|\mdrab(et|ene|s\w*)?\M)')
     and not nyhed_ikke_vold(t)
$$;

-- Er hændelsen en voldssag? 112-meldinger skriver fx "Overfald med kniv". Røveri og indbrud er andre sager.
create or replace function nyhed_voldssag(t text) returns boolean
language sql immutable set search_path = public as $$
  select nyhed_voldsspor(t)
      or (lower(coalesce(t, '')) ~ '(\mkniv|overfald)' and lower(coalesce(t, '')) !~ '(røveri|indbrud)' and not nyhed_ikke_vold(t))
$$;

-- ---------- Hvor er det sket? ----------

-- Byen skrives på flere måder: Århus/Aarhus, Åbenrå/Aabenraa ... Navnet laves om til et mønster, der passer på dem alle (små bogstaver).
create or replace function nyhed_by_re(navn text) returns text
language sql immutable set search_path = public as $$
  select case navn
    when 'Kongens Lyngby' then '\m(kongens |kgs\.? )?lyngby\M'
    when 'Taastrup' then '\m(høje[- ])?(taa|tå)strup\M'
    when 'Nykøbing F' then '\mnykøbing f(\.|alster)?\M'
    when 'Nykøbing M' then '\mnykøbing m(\.|ors)?\M'
    when 'Nykøbing Sj' then '\mnykøbing sj(\.|ælland)?\M'
    else '\m' || replace(regexp_replace(lower(navn), '([.()*+?\[\]\\^$|])', '\\\1', 'g'), 'aa', '(aa|å)') || '\M' end
$$;

-- Byen i teksten: "i Skive", "ved Nysted", "på Holmen", "i det centrale Odense", "Skive: ..." (postdistrikter uden "K", "C", "NV" osv.)
-- Stort begyndelsesbogstav kræves, så "i give" ikke bliver til byen Give.
create or replace function nyhed_by(t text) returns text
language sql stable set search_path = public as $$
  select b.navn
    from (select distinct case when navn like 'Nykøbing %' then navn else regexp_replace(navn, '\s+[A-ZÆØÅ]{1,2}$', '') end navn from postnumre) b,
    lateral (select nyhed_by_re(b.navn) re) m,
    lateral (select regexp_instr(lower(t), '(^|\m(i|ved|på|nær|omkring|for)\s+((det|den)\s+)?((centrale|indre|ydre|nordlige|sydlige|østlige|vestlige)\s+)?)' || m.re, 1, 1, 1) slut,
                    regexp_instr(lower(t), m.re) pos) p
   where length(b.navn) >= 2 and t is not null
     and lower(t) ~ m.re
     and p.slut > 0
     and (lower(t) ~ ('\m(i|ved|på|nær|omkring|for)\s+((det|den)\s+)?((centrale|indre|ydre|nordlige|sydlige|østlige|vestlige)\s+)?' || m.re)
          or lower(t) ~ ('^' || m.re || '\s*:'))
     -- samme sted i den oprindelige tekst skal være skrevet med stort
     and t ~ ('\m' || left(b.navn, 1) || case when b.navn like 'Aa%' then '|\mÅ' when b.navn = 'Kongens Lyngby' then '|\mLyngby' when b.navn = 'Taastrup' then '|\mHøje' else '' end)
   order by p.pos, length(b.navn) desc limit 1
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
      || 'Sverige|[Ss]verige|Malm[øö]|Stockholm|G[øö]teborg|Helsingborg|Landskrona|Uppsala|Sk[åa]ne|[Ss]kåne|[ÖO]rebro|Link[öø]ping|Norrk[öø]ping|V[äæ]ster[åa]s|Kristianstad|Trelleborg|Ystad|Halmstad|Varberg|Lund|V[äæ]xj[öø]|Bor[åa]s|Eskilstuna|S[öø]dert[äæ]lje|Kalmar|Karlstad|'
      || 'Norge|[Nn]orge|Oslo|Bergen|Trondheim|Stavanger|Kristiansand|Finland|Helsinki|Helsingfors|Island|Reykjavik|'
      || 'Tyskland|[Tt]yskland|Berlin|Hamborg|Hamburg|Flensborg|Kiel|Lübeck|Bremen|Hannover|München|Køln|Frankfurt|Leipzig|Dresden|Slesvig-Holsten|'
      -- Resten af Europa
      || 'Europa|Holland|Nederlandene|Amsterdam|Rotterdam|Belgien|Bruxelles|Antwerpen|Luxembourg|Frankrig|Paris|Marseille|Lyon|Nice|Storbritannien|England|Skotland|Wales|London|Manchester|Liverpool|Birmingham|Irland|Dublin|'
      || 'Spanien|Madrid|Barcelona|Sevilla|Valencia|Mallorca|Malaga|Portugal|Lissabon|Italien|Rom|Milano|Napoli|Schweiz|Zürich|Østrig|Wien|Graz|Polen|Warszawa|Tjekkiet|Prag|Slovakiet|Ungarn|Budapest|Rumænien|Bulgarien|Grækenland|Athen|Tyrkiet|Istanbul|'
      || 'Serbien|Beograd|Kroatien|Bosnien|Kosovo|Montenegro|Albanien|Estland|Letland|Litauen|Ukraine|Kyiv|Rusland|Moskva|Belarus|'
      -- Resten af verden
      || 'USA|New York|Chicago|Texas|Florida|Californien|Los Angeles|Washington|Minneapolis|Atlanta|Boston|Houston|Philadelphia|Canada|Mexico|Brasilien|Argentina|Colombia|Peru|Ecuador|Haiti|Israel|Gaza|Jerusalem|Vestbredden|Libanon|Syrien|Irak|Iran|Afghanistan|Pakistan|Indien|Kina|Japan|Thailand|Filippinerne|'
      || 'Australien|Sydney|New Zealand|Egypten|Marokko|Tunesien|Nigeria|Kenya|Somalia|Sudan|Sydafrika|Congo|Grønland|Nuuk|Færøerne)\M')
      or lower(coalesce(t, '')) ~ '(\mudlandet\M|\mi (en |et )?(svensk|norsk|tysk|fransk|engelsk|britisk|skotsk|irsk|amerikansk|canadisk|spansk|italiensk|polsk|hollandsk|belgisk|finsk|russisk|ukrainsk|tyrkisk|australsk)e?t?\M)'
$$;

-- Den del af overskriften, der fortæller, hvor volden skete. "Skyderi i København: Mand anholdt i Malmø" → "Skyderi i København".
-- Hvor nogen er anholdt eller eftersøgt, siger ikke, hvor det skete.
create or replace function nyhed_gerningsdel(titel text, kun_vold boolean) returns text
language sql immutable set search_path = public as $$
  select coalesce(string_agg(regexp_replace(d.del, '\m([Aa]nholdt|[Pp]ågrebet|[Ff]anget|[Tt]ilbageholdt|[Ff]ængslet|[Ee]fterlyst|[Ee]ftersøgt|[Uu]dleveret|[Ff]lygtet|[Pp]olitiet)( (nu|også|nær))? (i|ved|på|til|fra) [A-ZÆØÅÖÄ][[:alpha:]]+', '\1', 'g'), '. ' order by d.nr), '')
    from regexp_split_to_table(coalesce(titel, ''), '(:|\s[-–—]\s|[.!?;]\s|,\s)') with ordinality d(del, nr)
   where not kun_vold or nyhed_voldsspor(d.del) or lower(d.del) ~ '\mdræbt\M'
$$;

-- Den danske by, sagen skal ligge i. null = udlandet eller ukendt sted.
create or replace function nyhed_sted(titel text, resume text) returns text
language sql stable set search_path = public as $$
  select case
    when nyhed_udland(d.vold) then null
    when coalesce(nyhed_by(d.vold), nyhed_bydel(d.vold, true)) is not null then coalesce(nyhed_by(d.vold), nyhed_bydel(d.vold, true))
    when nyhed_by(titel) is not null and titel ~ '^[^:]{2,30}:' and lower(titel) ~ ('^' || nyhed_by_re(nyhed_by(titel)) || '\s*:') then nyhed_by(titel)
    when nyhed_udland(d.alt) then null
    when coalesce(nyhed_by(d.alt), nyhed_bydel(d.alt, true)) is not null then coalesce(nyhed_by(d.alt), nyhed_bydel(d.alt, true))
    when nyhed_udland(nyhed_gerningsdel(resume, false)) then null
    else coalesce(nyhed_by(coalesce(resume, '')), nyhed_bydel(resume, true), nyhed_bydel(titel, false), nyhed_bydel(resume, false), nyhed_by(titel)) end
  from (select nyhed_gerningsdel(titel, true) vold, nyhed_gerningsdel(titel, false) alt) d
$$;

-- ---------- Kobl eller opret ----------

-- Returnerer hændelsen, eller null når nyheden kun skal stå i nyhedslisten.
create or replace function nyhed_alvor_auto(a_id bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler; hid uuid; by_navn text; sted_re text; tid timestamptz; ny boolean := false;
begin
  select * into a from nyhedsartikler where id = a_id;
  if a.id is null or a.haendelse_id is not null or a.koblet is not null or a.koblet_af is not null then return a.haendelse_id; end if;
  if not nyhed_voldsspor(a.titel) then return null; end if;
  tid := coalesce(a.udgivet, a.hentet);
  by_navn := nyhed_sted(a.titel, a.resume);
  if by_navn is not null then
    sted_re := nyhed_by_re(by_navn);
  else
    -- Ingen by: en gade i overskriften eller resuméet må gerne finde en sag, men der oprettes ingen
    if nyhed_udland(nyhed_gerningsdel(a.titel, false)) then return null; end if;
    select '\m(' || string_agg(distinct lower(g[1]), '|') || ')\M' into sted_re
      from regexp_matches(concat_ws(' ', a.titel, a.resume), '\m([A-ZÆØÅ][a-zæøå]{2,}(?:vej|gade|allé|alle|stræde|torv|plads|parken))\M', 'g') g;
    if sted_re is null then return null; end if;
  end if;
  perform pg_advisory_xact_lock(hashtext('nyhed_alvor'));

  -- Samme sag: en åben voldssag i byen, ellers en afsluttet fra de seneste 12 timer (luk_gamle() lukker selv efter en time)
  select h.id into hid from haendelser h
   where (h.status in ('ny', 'taget', 'ankommet') and h.oprettet > now() - interval '36 hours'
          or h.status = 'afsluttet' and h.oprettet > now() - interval '12 hours')
     and (nyhed_voldsspor(concat_ws(E'\n', h.titel, h.tekst))
          or h.oprettet > now() - interval '12 hours' and nyhed_voldssag(concat_ws(E'\n', h.titel, h.tekst)))
     and lower(concat_ws(' ', h.adresse, h.omraade, h.titel)) ~ sted_re
   order by (h.status = 'afsluttet'), h.oprettet desc limit 1;

  if hid is null then
    if by_navn is null or not er_grov_vold(a.titel) or tid < now() - interval '6 hours' then return null; end if;
    -- Kontoret har annulleret sagen. Der regnes fra nyhedens tid, så den samme nyhed ikke slipper igennem senere
    if exists (select 1 from haendelser h
                where h.status = 'annulleret' and h.oprettet > least(tid, now()) - interval '6 hours'
                  and nyhed_voldssag(concat_ws(E'\n', h.titel, h.tekst))
                  and lower(concat_ws(' ', h.adresse, h.omraade, h.titel)) ~ sted_re) then return null; end if;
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

revoke execute on function nyhed_voldsord(text), er_grov_vold(text), nyhed_ikke_vold(text), nyhed_voldsspor(text), nyhed_voldssag(text), nyhed_by_re(text), nyhed_by(text), nyhed_gerningsdel(text, boolean), nyhed_bydel(text, boolean),
  nyhed_udland(text), nyhed_sted(text, text), nyhed_alvor_auto(bigint), nyhed_behandl(bigint) from public, anon, authenticated;

-- Kobl på nyhedshentningen. Kun kaldene skiftes ud, så kilder, der er lagt til siden (fx Skive Folkeblad), bliver stående.
do $do$ declare def text; ny text; begin
  def := pg_get_functiondef('public.nyheder_saml()'::regprocedure);
  ny := replace(def, 'if nyhed_kobl_auto(nyt) is null then perform nyhed_alvor_auto(nyt); end if;', 'perform nyhed_behandl(nyt);');  -- 15.84
  ny := replace(ny, 'perform nyhed_kobl_auto(nyt);', 'perform nyhed_behandl(nyt);');                                               -- før 15.84
  ny := replace(ny, 'perform nyhed_kobl_auto(id) from', 'perform nyhed_behandl(id) from');
  -- er_112_nyhed kender ikke "skudepisode", "knivdrab" og "knivangreb"
  ny := replace(ny, 'continue when not er_112_nyhed(titel || '' '' || coalesce(resume, ''''));',
                    'continue when not er_112_nyhed(titel || '' '' || coalesce(resume, '''')) and not (titel ~* ''(skudepisode|knivdrab|knivangreb|skudoffer)'' and er_grov_vold(titel));');
  if position('skudepisode' in ny) = 0 then raise exception 'nyheder_saml(): filteret ser anderledes ud end ventet – intet er ændret'; end if;
  if ny ~ 'nyhed_(kobl|alvor)_auto' or position('nyhed_behandl(nyt)' in ny) = 0 or position('nyhed_behandl(id)' in ny) = 0 then
    raise exception 'nyheder_saml() ser anderledes ud end ventet – intet er ændret';
  end if;
  if ny is distinct from def then execute ny; end if;
end $do$;

commit;

-- Slå fra igen (de oprettede hændelser bliver liggende):
--   create or replace function er_grov_vold(titel text) returns boolean language sql immutable as $$ select false $$;
