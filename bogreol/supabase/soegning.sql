-- Hyldest: stavefejl-tolerant søgning i kataloget og baggrundskø med Din Boghandel (2026-11-29).
-- Lydlig normalisering, så Jacob/Jakob, Christoffer/Kristoffer, Philip/Filip osv. findes ens
create or replace function public.katalog_lyd(t text) returns text language sql immutable parallel safe set search_path to 'public' as $$
  select regexp_replace(
    replace(replace(replace(replace(replace(replace(replace(replace(coalesce(t, ''),
      'ph', 'f'), 'th', 't'), 'ch', 'k'), 'c', 'k'), 'q', 'k'), 'w', 'v'), 'z', 's'), 'x', 'ks'),
    '(.)\1+', '\1', 'g')
$$;

-- Serienavne ("Afdeling Q") står ikke i titlen, men i beskrivelsen: hele frasen (mindst 2 ord) i en udgaves beskrivelse tæller som træf.
create or replace function public.katalog_soeg(q text, antal integer default 8)
 returns table(vaerk_id uuid, titel text, originaltitel text, serie text, serie_nr text, forfattere text[], isbn text, forlag text, udgivet text, udgave text, format text, cover text, verificeret boolean, score real)
 language sql stable set search_path to 'public', 'extensions'
as $function$
  with ord as (select distinct katalog_lyd(w) w from unnest(string_to_array(katalog_norm(q), ' ')) w where length(w) >= 2),
  frase as (select katalog_norm(q) f where position(' ' in katalog_norm(q)) > 0 and length(katalog_norm(q)) >= 6),
  hit as (
    select v.id, avg(m)::real as score, min(m) as svagest
    from vaerker v
    cross join lateral (select o.w, word_similarity(o.w, katalog_lyd(v.soegetekst)) as m from ord o) x
    group by v.id
    union all
    select distinct u.vaerk_id, 0.6::real, 1::real
    from udgaver u, frase
    where u.vaerk_id is not null and u.beskrivelse is not null and position(frase.f in katalog_norm(u.beskrivelse)) > 0
  ),
  bedst as (select id, max(score) score, max(svagest) svagest from hit group by id)
  select v.id, v.titel, v.originaltitel, v.serie, v.serie_nr,
    coalesce((select array_agg(f.navn order by f.navn) from vaerk_forfatter vf join forfattere f on f.id = vf.forfatter_id where vf.vaerk_id = v.id), '{}'),
    u.isbn, u.forlag, u.udgivet, u.udgave, u.format, u.cover, v.verificeret, h.score
  from bedst h join vaerker v on v.id = h.id
  left join lateral (select * from udgaver u where u.vaerk_id = v.id order by u.verificeret desc, (u.cover is not null) desc, u.opdateret desc limit 1) u on true
  where h.svagest >= 0.4
  order by h.score desc, v.verificeret desc
  limit least(greatest(antal, 1), 25);
$function$;

-- Baggrundskøen: bøger uden bekræftede danske data (Bog & idé eller Din Boghandel) sættes i kø
create or replace function public.berig_tilfoej() returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if new.isbn ~ '^97[89][0-9]{10}$' and (new.cover is null or new.forlag is null)
     and not exists (select 1 from udgaver u where u.isbn = new.isbn and u.verificeret and u.kilde ~ 'Bog & idé|Din Boghandel') then
    insert into berig_koe (isbn) values (new.isbn) on conflict (isbn) do nothing;
  end if;
  return new;
exception when others then
  return new;  -- køen må aldrig spærre for at gemme bogen
end $function$;
