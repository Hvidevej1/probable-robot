-- Fotovagt 15.45: "Styrker sendt"-listen (fx fra 112Meldinger) tælles som enheder.
-- "ISL - Viborg - 1 ISL", "Stige - Viborg - 2 brandmænd", "Tankvogn Stoholm - 2 brandmænd"
-- Før talte kun enhedskoder (fx "SK-M1"), så hændelsen stod med 0 enheder, og stor-hændelse-tjekket virkede ikke.
create or replace function tael_enheder(t text) returns integer
language sql immutable set search_path = public as $$
  select greatest(
    (select count(distinct regexp_replace(upper(m[1]), '[\s-]', '', 'g'))::int
       from regexp_matches(coalesce(t, ''), '\m([A-ZÆØÅ]{2,3}[\s-]?(?:MR|[MVSRBTKH])[\s-]?\d{1,2}|ISL\s+[A-ZÆØÅ]{2,3}|OC)\M', 'g') as m),
    (select count(*)::int from unnest(string_to_array(coalesce(substring(t from '(?i)styrker\s+sendt\s*:(.*)$'), ''), E'\n')) l
      where trim(l) ~ '^.+\s-\s\d+\s*\S*'));
$$;
update haendelser set antal_enheder = tael_enheder(tekst) where tekst ~* 'styrker\s+sendt' and antal_enheder is distinct from tael_enheder(tekst);
