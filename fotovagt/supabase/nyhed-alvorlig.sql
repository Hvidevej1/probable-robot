-- Fotovagt 15.84: en nyhed om knivstik, skyderi eller drab opretter selv en hændelse.
-- Baggrund: knivstikkeriet i Skive Anlæg 28/12-2026. DR's nyhed blev hentet kl. 01.51, men blev kun vist i
-- nyhedslisten. Hændelsen kom først ind kl. 06.15 via 112Meldinger.
-- Kræver: overskriften handler om grov vold, der står en dansk by, og nyheden er højst 6 timer gammel.
-- Findes der allerede en åben voldshændelse i samme by (36 timer), kobles nyheden til den i stedet.
-- En annulleret hændelse om samme sag oprettes ikke igen. En afsluttet sag eller en anden slags sag sluger den ikke.
-- Slå fra igen: se nederst i filen.

-- Århus og Aarhus er samme by.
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

-- Overskriften nævner et sted med stort begyndelsesbogstav, som ikke er en dansk by i teksten.
-- Så må byen ikke hentes fra resuméet. "i park" med lille begyndelsesbogstav tæller ikke.
create or replace function nyhed_titel_andet_sted(titel text) returns boolean
language sql stable set search_path = public as $$
  select coalesce(titel, '') ~ '\m([Ii]|[Vv]ed|[Pp]å|[Nn]ær|[Oo]mkring)\s+[A-ZÆØÅ]'
     and nyhed_by(titel) is null
$$;

-- Er det en ny, grov voldshændelse? Kun overskriften afgør emnet, så en bisætning i resuméet ikke tæller.
-- "dræbt" tæller kun sammen med et voldsord. Trafik og brand opretter ikke en voldshændelse.
create or replace function er_grov_vold(titel text) returns boolean
language sql immutable set search_path = public as $$
  select (
      lower(coalesce(titel, '')) ~ '(knivstik|knivoverfald|knivdrab|\mstukket\M.*(ned|kniv|bryst|hals|mave|ryg|slagsmål)|skyderi|skudepisode|skuddrab|\m(person|mand|kvinde|dreng|pige|[0-9]{1,3}-årig) (er |blev |er blevet )?skudt\M|\mskudt (og|i) |\mdrab(et)? (på|i)\M|\mdrabsforsøg)'
      or (
        lower(coalesce(titel, '')) ~ '\mdræbt\M'
        and (
          lower(coalesce(titel, '')) ~ '(kniv|skyderi|skudepisode|\mskudt?\M|stukket|\mdrab|\mvold\M|\mvold(elig|eligt|elige)\M|\mvoldsmand(en|ens)?\M|\mvoldsmænd(ene|enes)?\M|overfald)'
          or (lower(coalesce(titel, '')) ~ '\m(efter|af|grov) volden\M' and lower(coalesce(titel, '')) !~ '\m(på|i|ved|fra) volden\M')
        )
      )
    )
    -- Fyrværkeri, billedsprog og dyr. Hele ord, så "Jægerspris", "jagten" og "hunden" ikke spærrer en rigtig sag.
    and lower(coalesce(titel, '')) !~ '(fyrværkeri|bomberør|kanonslag|raket|skudt i (gang|vejret)|\mhund\M|\mulv\M|\mdyr\M|\mjagt\M|\mjæger(s|en|ens|e|es|ne|nes)?\M)'
    -- Retssager, gamle sager, baggrund, opfølgning og omtale
    and lower(coalesce(titel, '')) !~ '(grundlovsforhør|varetægt|\msigtet|\mtiltal|\mdømt|\midømmes|skyldig|drabssag|genoptag|genåbn|uopklaret|dokumentar|årsdag|\mår (siden|efter)|\mi (19|20)\d\d|fortæller|ruster|færre|flere (drab|skyderier)|bandeopgør|uagtsomt|frigiver billeder|\mløsladt|ny bog|\mbog om|\møver\M|øvelse)'
$$;

create or replace function nyhed_alvor_auto(a_id bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler; hid uuid; by_navn text; ny boolean := false; by_re text;
begin
  select * into a from nyhedsartikler where id = a_id;
  if a.id is null or a.haendelse_id is not null or a.koblet is not null then return a.haendelse_id; end if;
  if not er_grov_vold(a.titel) or coalesce(a.udgivet, a.hentet) < now() - interval '6 hours' then return null; end if;
  by_navn := nyhed_by(a.titel);
  if by_navn is null and not nyhed_titel_andet_sted(a.titel) then
    by_navn := nyhed_by(coalesce(a.resume, ''));
  end if;
  if by_navn is null then return null; end if;   -- udland, andet sted i overskriften, eller ukendt sted
  by_re := case when nyhed_by_noegle(by_navn) = 'aarhus' then '(aarhus|århus)'
                else regexp_replace(by_navn, '([.()*+?\[\]\\^$|])', '\\\1', 'g') end;
  perform pg_advisory_xact_lock(hashtext('nyhed_alvor'));

  -- Kun en åben voldssag i samme by. Afsluttet og andre slags sager tæller ikke.
  select h.id into hid from haendelser h
   where h.status in ('ny', 'taget', 'ankommet') and h.oprettet > now() - interval '36 hours'
     and nyhed_voldsspor(coalesce(h.titel, '') || ' ' || coalesce(h.tekst, ''))
     and concat_ws(' ', h.adresse, h.omraade, h.titel) ~* ('\m' || by_re || '\M')
   order by h.oprettet desc limit 1;

  -- Samme sag er annulleret: opret den ikke igen, og lad ikke nyhed_kobl_auto hænge den på en anden sag.
  -- Returværdien er kun et signal til nyheder_saml. Nyheden bliver ikke koblet.
  if hid is null then
    select h.id into hid from haendelser h
     where h.status = 'annulleret' and h.oprettet > now() - interval '36 hours'
       and nyhed_voldsspor(coalesce(h.titel, '') || ' ' || coalesce(h.tekst, ''))
       and concat_ws(' ', h.adresse, h.omraade, h.titel) ~* ('\m' || by_re || '\M')
     order by h.oprettet desc limit 1;
    if hid is not null then return hid; end if;
  end if;

  if hid is null then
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

-- Samme ord, som kan oprette sagen, så en senere nyhed kobles og en annulleret sag ikke oprettes igen.
create or replace function nyhed_voldsspor(t text) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(t, '') ~* '(knivstik|knivoverfald|knivdrab|stukket|skyderi|skudepisode|skuddrab|\mskudt\M|\mdrab)'
      or (coalesce(t, '') ~* '\mdræbt\M'
          and (
            coalesce(t, '') ~* '(\mvold\M|\mvold(elig|eligt|elige)\M|\mvoldsmand(en|ens)?\M|\mvoldsmænd(ene|enes)?\M|\moverfald|kniv|\mskudt\M|stukket)'
            or (coalesce(t, '') ~* '\m(efter|af|grov) volden\M' and coalesce(t, '') !~* '\m(på|i|ved|fra) volden\M')
          ))
$$;

revoke execute on function nyhed_by_noegle(text), nyhed_by(text), nyhed_titel_andet_sted(text), er_grov_vold(text), nyhed_voldsspor(text), nyhed_alvor_auto(bigint) from public, anon, authenticated;

-- Kobl på nyhedshentningen. Voldsalarmen kører først, så nyhed_kobl_auto ikke sluger sagen
-- i en afsluttet hændelse eller i en anden slags sag. Kan køres igen oven på 15.84.
do $do$ declare def text; ny text; begin
  def := pg_get_functiondef('public.nyheder_saml()'::regprocedure);
  ny := def;
  ny := replace(ny,
    'if nyt is not null then if nyhed_kobl_auto(nyt) is null then perform nyhed_alvor_auto(nyt); end if;',
    'if nyt is not null then if nyhed_alvor_auto(nyt) is null then perform nyhed_kobl_auto(nyt); end if;');
  ny := replace(ny,
    'if nyt is not null then perform nyhed_kobl_auto(nyt);',
    'if nyt is not null then if nyhed_alvor_auto(nyt) is null then perform nyhed_kobl_auto(nyt); end if;');
  ny := replace(ny,
    'perform nyhed_kobl_auto(id) from nyhedsartikler where haendelse_id is null and hentet > now() - interval ''3 hours'';',
    'perform case when nyhed_alvor_auto(id) is null then nyhed_kobl_auto(id) end from nyhedsartikler where haendelse_id is null and hentet > now() - interval ''3 hours'';');
  if position('nyhed_alvor_auto(nyt) is null then perform nyhed_kobl_auto(nyt)' in ny) = 0 then
    raise exception 'nyheder_saml() ser anderledes ud end ventet – intet er ændret';
  end if;
  if ny is distinct from def then execute ny; end if;
end $do$;

-- Slå fra igen (de oprettede hændelser bliver liggende):
--   create or replace function er_grov_vold(titel text) returns boolean language sql immutable as $$ select false $$;
