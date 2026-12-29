-- Fotovagt 15.84: en nyhed om knivstik, skyderi eller drab opretter selv en hændelse.
-- Baggrund: knivstikkeriet i Skive Anlæg 28/12-2026. DR's nyhed blev hentet kl. 01.51, men blev kun vist i
-- nyhedslisten. Hændelsen kom først ind kl. 06.15 via 112Meldinger.
-- Kræver: overskriften handler om grov vold, der står en dansk by, og nyheden er højst 6 timer gammel.
-- Findes der allerede en voldshændelse i samme by (36 timer), kobles nyheden til den i stedet.
-- Slå fra igen: se nederst i filen.

-- Byen i teksten: "i Skive", "ved Nysted", "på Holmen" ... (postdistrikter uden "K", "C", "NV" osv.)
create or replace function nyhed_by(t text) returns text
language sql stable set search_path = public as $$
  select b.navn from (
      select distinct regexp_replace(navn, '\s+[A-ZÆØÅ]{1,2}$', '') navn from postnumre
      union select 'Århus') b
   where length(b.navn) >= 2
     and t ~ ('\m(I|i|Ved|ved|På|på|Nær|nær|Omkring|omkring|for)\s+' || regexp_replace(b.navn, '([.()*+?\[\]\\^$|])', '\\\1', 'g') || '\M')
   order by position(b.navn in t), length(b.navn) desc limit 1
$$;

-- Er det en ny, grov voldshændelse? Kun overskriften afgør emnet, så en bisætning i resuméet ikke tæller.
create or replace function er_grov_vold(titel text) returns boolean
language sql immutable set search_path = public as $$
  select lower(coalesce(titel, '')) ~ '(knivstik|knivoverfald|knivdrab|\mstukket\M.*(ned|kniv|bryst|hals|mave|ryg|slagsmål)|skyderi|skudepisode|skuddrab|\m(person|mand|kvinde|dreng|pige|-årig) (er |blev |er blevet )?(skudt|dræbt)\M|\mskudt (og|i) |\mdrab(et)? (på|i)\M|\mdrabsforsøg)'
    -- Fyrværkeri, billedsprog og dyr
    and lower(coalesce(titel, '')) !~ '(fyrværkeri|bomberør|kanonslag|raket|skudt i (gang|vejret)|\mhund|\mulv|\mdyr\M|\mjagt|jæger)'
    -- Retssager, gamle sager og baggrundshistorier
    and lower(coalesce(titel, '')) !~ '(grundlovsforhør|varetægt|\msigtet|\mtiltal|\mdømt|\midømmes|skyldig|drabssag|genoptag|genåbn|uopklaret|dokumentar|årsdag|\mår (siden|efter)|\mi (19|20)\d\d|fortæller|ruster|færre|flere (drab|skyderier)|bandeopgør|uagtsomt)'
$$;

create or replace function nyhed_alvor_auto(a_id bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler; hid uuid; by_navn text; ny boolean := false;
begin
  select * into a from nyhedsartikler where id = a_id;
  if a.id is null or a.haendelse_id is not null or a.koblet is not null then return a.haendelse_id; end if;
  if not er_grov_vold(a.titel) or coalesce(a.udgivet, a.hentet) < now() - interval '6 hours' then return null; end if;
  by_navn := coalesce(nyhed_by(a.titel), nyhed_by(coalesce(a.resume, '')));
  if by_navn is null then return null; end if;   -- udland eller ukendt sted: kun i nyhedslisten
  perform pg_advisory_xact_lock(hashtext('nyhed_alvor'));

  select h.id into hid from haendelser h
   where h.status <> 'annulleret' and h.oprettet > now() - interval '36 hours'
     and coalesce(h.titel, '') || ' ' || coalesce(h.tekst, '') ~* '(knivstik|stukket|skyderi|skudepisode|\mskudt\M|\mdrab)'
     and concat_ws(' ', h.adresse, h.omraade, h.titel) ~* ('\m' || regexp_replace(by_navn, '([.()*+?\[\]\\^$|])', '\\\1', 'g') || '\M')
   order by h.oprettet desc limit 1;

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

revoke execute on function nyhed_by(text), er_grov_vold(text), nyhed_alvor_auto(bigint) from public, anon, authenticated;

-- Kobl på nyhedshentningen: kun helt nye artikler, og først når den almindelige kobling ikke fandt noget.
do $do$ declare def text; ny text; begin
  def := pg_get_functiondef('public.nyheder_saml()'::regprocedure);
  if position('nyhed_alvor_auto' in def) = 0 then
    ny := replace(def, 'if nyt is not null then perform nyhed_kobl_auto(nyt);',
                       'if nyt is not null then if nyhed_kobl_auto(nyt) is null then perform nyhed_alvor_auto(nyt); end if;');
    if ny = def then raise exception 'nyheder_saml() ser anderledes ud end ventet – intet er ændret'; end if;
    execute ny;
  end if;
end $do$;

-- Slå fra igen (de oprettede hændelser bliver liggende):
--   create or replace function er_grov_vold(titel text) returns boolean language sql immutable as $$ select false $$;
