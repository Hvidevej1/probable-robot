-- Fotovagt 15.44: rigtigt postdistrikt til postnummeret.
-- Nominatim kender kun postnummeret for landsbyer og falder tilbage til kommunen ("Lånum, 7850 Viborg").
-- Nu slås postdistriktet op i tabellen postnumre (postnumre-data.sql): "Lånum, 7850 Stoholm Jyll".
create or replace function postdistrikt(nr text) returns text
language sql stable set search_path = public as $$ select navn from postnumre where postnumre.nr = postdistrikt.nr $$;

do $do$ declare def text; begin
  def := pg_get_functiondef('public.omraade_behandl()'::regprocedure);
  if position('postdistrikt' in def) = 0 then
    def := replace(def, $a$pby := coalesce(substring(h.adresse from '\m\d{4}\s+([^,]+)$'), a->>'town'$a$,
                        $a$pby := coalesce(postdistrikt(pn), substring(h.adresse from '\m\d{4}\s+([^,]+)$'), a->>'town'$a$);
    -- "Stoholm, 7850 Stoholm Jyll" -> "7850 Stoholm Jyll"
    def := replace(def, $a$case when lokal is not null and lower(lokal) <> lower(coalesce(pby, '')) then lokal end$a$,
                        $a$case when lokal is not null and lower(coalesce(pby, '')) not like lower(lokal) || '%' then lokal end$a$);
    execute def;
  end if;
end $do$;

-- Ret de gemte områder: "X, 7850 Viborg" -> "X, 7850 Stoholm Jyll", "4220 Halsskov" -> "Halsskov, 4220 Korsør"
update haendelser h set omraade = concat_ws(', ',
    case when lower(p.navn) not like lower(coalesce(m.lokal, m.by)) || '%' then coalesce(m.lokal, m.by) end, m.nr || ' ' || p.navn)
  from (select id, nullif(trim(substring(omraade from '^(.*?),\s*\d{4}\s')), '') lokal, substring(omraade from '\m(\d{4})\s+[^,]+$') nr,
               trim(substring(omraade from '\m\d{4}\s+([^,]+)$')) by from haendelser where omraade ~ '\m\d{4}\s+[^,]+$') m
  join postnumre p on p.nr = m.nr
 where h.id = m.id and m.by is distinct from p.navn;
