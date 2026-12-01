-- Fotovagt 15.57: sekundære hændelser – forsyningsbrud (vand, varme, el – ikke gas fra beredskabet) og nødalarmer
-- ("Mød på brandstationen"). Kontoret vurderer selv nyhedsværdien: de står i deres egen liste på kontoret,
-- giver ingen push til fotograferne, ingen tilbud og tæller ikke med i "Nye". Samme regel i faelles.js (erSekundær).
create or replace function er_sekundaer(h haendelser) returns boolean
language sql immutable set search_path = public as $$
  select (coalesce(h.kategori, '') = 'Forsyning' and coalesce(h.titel, '') !~* 'gas')
      or coalesce(h.titel, '') ~* '\mnødalarm\M|mød på (brand)?station'
$$;

do $do$ declare def text; begin
  def := pg_get_functiondef('public.push_kald()'::regprocedure);
  if position('er_sekundaer' in def) = 0 then
    def := replace(def, $a$if new.status = 'ny' then slags := 'ny'; end if;$a$, $a$if new.status = 'ny' and not er_sekundaer(new) then slags := 'ny'; end if;$a$);
    execute def;
  end if;
  def := pg_get_functiondef('public.tilbud_start()'::regprocedure);
  if position('er_sekundaer' in def) = 0 then
    def := replace(def, $a$and not hviler(new)$a$, $a$and not hviler(new) and not er_sekundaer(new)$a$);
    execute def;
  end if;
end $do$;
-- Helikopter-landing nær en sekundær hændelse giver ingen "Stor hændelse?"
do $do$ declare def text; begin
  def := pg_get_functiondef('public.heli_naer_tjek()'::regprocedure);
  if position('er_sekundaer' in def) = 0 then
    def := replace(def, $a$and x.titel !~* 'helikopter'$a$, $a$and x.titel !~* 'helikopter' and not er_sekundaer(x)$a$);
    execute def;
  end if;
end $do$;
