-- Hyldest – fælles katalog over forfattere, værker og udgaver (kør efter opsaetning.sql).
-- Kun bogdata – ingen persondata. Alle indloggede kan læse; kun databasen selv skriver
-- (via triggeren på boeger og funktionen katalog_gem, som serverens bogopslag også bruger).
-- Data fra registre (Bog & idé, Google Books, Open Library) er "bekræftet" og vinder over manuelt indtastet.
create extension if not exists pg_trgm with schema extensions;

create or replace function katalog_norm(t text) returns text
language sql immutable parallel safe set search_path = public as $$
  select btrim(regexp_replace(regexp_replace(lower(coalesce(t, '')), '[^[:alnum:]æøåäöüé ]+', ' ', 'g'), '\s+', ' ', 'g'));
$$;

create table if not exists forfattere (
  id uuid primary key default gen_random_uuid(),
  navn text not null check (length(navn) between 1 and 300),
  navn_norm text generated always as (katalog_norm(navn)) stored unique,
  oprettet timestamptz not null default now()
);

create table if not exists vaerker (
  id uuid primary key default gen_random_uuid(),
  titel text not null check (length(titel) between 1 and 500),
  titel_norm text generated always as (katalog_norm(titel)) stored,
  forfatter_norm text not null default '',
  originaltitel text,
  serie text,
  serie_nr text,
  verificeret boolean not null default false,
  oprettet timestamptz not null default now(),
  unique (titel_norm, forfatter_norm)
);
alter table vaerker add column if not exists soegetekst text
  generated always as (btrim(katalog_norm(titel) || ' ' || forfatter_norm || ' ' || katalog_norm(originaltitel) || ' ' || katalog_norm(serie))) stored;

create table if not exists vaerk_forfatter (
  vaerk_id uuid not null references vaerker on delete cascade,
  forfatter_id uuid not null references forfattere on delete cascade,
  primary key (vaerk_id, forfatter_id)
);
create index if not exists vaerk_forfatter_forfatter on vaerk_forfatter (forfatter_id);

create table if not exists udgaver (
  isbn text primary key check (isbn ~ '^[0-9]{13}$'),
  vaerk_id uuid references vaerker on delete set null,
  titel text, undertitel text, forlag text, udgivet text, udgave text, format text,
  sider int check (sider is null or sider between 1 and 100000),
  sprog text,
  cover text check (cover is null or (length(cover) <= 2000 and cover ~ '^https://')),
  beskrivelse text check (beskrivelse is null or length(beskrivelse) <= 20000),
  kilde text,
  verificeret boolean not null default false,
  opdateret timestamptz not null default now()
);
create index if not exists udgaver_vaerk on udgaver (vaerk_id);
create index if not exists vaerker_titel_trgm on vaerker using gin (titel_norm extensions.gin_trgm_ops);
create index if not exists vaerker_forf_trgm on vaerker using gin (forfatter_norm extensions.gin_trgm_ops);
create index if not exists vaerker_soege_trgm on vaerker using gin (soegetekst extensions.gin_trgm_ops);
create index if not exists forfattere_navn_trgm on forfattere using gin (navn_norm extensions.gin_trgm_ops);

alter table boeger add column if not exists vaerk_id uuid references vaerker on delete set null;
create index if not exists boeger_vaerk on boeger (vaerk_id);

alter table forfattere enable row level security;
alter table vaerker enable row level security;
alter table vaerk_forfatter enable row level security;
alter table udgaver enable row level security;
do $$ declare t text; begin
  foreach t in array array['forfattere', 'vaerker', 'vaerk_forfatter', 'udgaver'] loop
    execute format('drop policy if exists "laes" on %I', t);
    execute format('create policy "laes" on %I for select to authenticated using (true)', t);
    execute format('revoke all on %I from anon', t);
    execute format('revoke insert, update, delete on %I from authenticated', t);
  end loop;
end $$;

-- Gem en bog i kataloget og returnér værkets id. Bekræftede data (fra registre) vinder over manuelle.
create or replace function katalog_gem(p jsonb, bekraeftet boolean default false) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t text := nullif(btrim(p->>'titel'), '');
  navne text[];
  fnorm text;
  v_id uuid;
  f_id uuid;
  n text;
  i text := nullif(regexp_replace(coalesce(p->>'isbn', ''), '[^0-9]', '', 'g'), '');
  c text := nullif(p->>'cover', '');
begin
  if t is null or t = 'Uden titel' then return null; end if;
  select coalesce(array_agg(distinct btrim(x)) filter (where btrim(x) <> ''), '{}') into navne
    from jsonb_array_elements_text(coalesce(p->'forfattere', '[]'::jsonb)) x;
  select coalesce(string_agg(katalog_norm(x), '|' order by katalog_norm(x)), '') into fnorm from unnest(navne) x;

  insert into vaerker (titel, forfatter_norm, originaltitel, serie, serie_nr, verificeret)
  values (left(t, 500), fnorm, nullif(p->>'originaltitel', ''), nullif(p->>'serie', ''), nullif(p->>'serie_nr', ''), bekraeftet)
  on conflict (titel_norm, forfatter_norm) do update set
    originaltitel = case when bekraeftet then coalesce(excluded.originaltitel, vaerker.originaltitel) else coalesce(vaerker.originaltitel, excluded.originaltitel) end,
    serie = coalesce(vaerker.serie, excluded.serie),
    serie_nr = coalesce(vaerker.serie_nr, excluded.serie_nr),
    verificeret = vaerker.verificeret or bekraeftet
  returning id into v_id;

  foreach n in array navne loop
    insert into forfattere (navn) values (left(n, 300)) on conflict (navn_norm) do nothing;
    select id into f_id from forfattere where navn_norm = katalog_norm(n);
    insert into vaerk_forfatter values (v_id, f_id) on conflict do nothing;
  end loop;

  if i ~ '^[0-9]{13}$' then
    if c is not null and (c !~ '^https://' or length(c) > 2000) then c := null; end if;  -- egne fotos (data:) bliver hos brugeren
    insert into udgaver as u (isbn, vaerk_id, titel, undertitel, forlag, udgivet, udgave, format, sider, sprog, cover, beskrivelse, kilde, verificeret)
    values (i, v_id, left(t, 500), nullif(p->>'undertitel', ''), nullif(p->>'forlag', ''), nullif(p->>'udgivet', ''), nullif(p->>'udgave', ''),
      nullif(p->>'format', ''), nullif(p->>'sider', '')::int, nullif(p->>'sprog', ''), c, left(nullif(p->>'beskrivelse', ''), 20000), nullif(p->>'kilde', ''), bekraeftet)
    on conflict (isbn) do update set
      vaerk_id = case when bekraeftet or u.vaerk_id is null then excluded.vaerk_id else u.vaerk_id end,
      titel = case when bekraeftet and not u.verificeret then excluded.titel else coalesce(u.titel, excluded.titel) end,
      undertitel = case when bekraeftet then coalesce(excluded.undertitel, u.undertitel) else coalesce(u.undertitel, excluded.undertitel) end,
      forlag = case when bekraeftet then coalesce(excluded.forlag, u.forlag) else coalesce(u.forlag, excluded.forlag) end,
      udgivet = case when bekraeftet then coalesce(excluded.udgivet, u.udgivet) else coalesce(u.udgivet, excluded.udgivet) end,
      udgave = case when bekraeftet then coalesce(excluded.udgave, u.udgave) else coalesce(u.udgave, excluded.udgave) end,
      format = case when bekraeftet then coalesce(excluded.format, u.format) else coalesce(u.format, excluded.format) end,
      sider = case when bekraeftet then coalesce(excluded.sider, u.sider) else coalesce(u.sider, excluded.sider) end,
      sprog = coalesce(u.sprog, excluded.sprog),
      cover = case when bekraeftet then coalesce(excluded.cover, u.cover) else coalesce(u.cover, excluded.cover) end,
      beskrivelse = case when length(coalesce(excluded.beskrivelse, '')) > length(coalesce(u.beskrivelse, '')) then excluded.beskrivelse else u.beskrivelse end,
      kilde = case when bekraeftet then coalesce(excluded.kilde, u.kilde) else u.kilde end,
      verificeret = u.verificeret or bekraeftet,
      opdateret = now();
  end if;
  return v_id;
end $$;
revoke execute on function katalog_gem(jsonb, boolean) from public, anon, authenticated;
grant execute on function katalog_gem(jsonb, boolean) to service_role;

-- Hver gang en bog gemmes, kommer den i kataloget og kobles til sit værk
create or replace function boeger_katalog() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.titel is not distinct from old.titel and new.forfattere is not distinct from old.forfattere
     and new.isbn is not distinct from old.isbn and new.vaerk_id is not null then
    return new;
  end if;
  begin
    new.vaerk_id := katalog_gem(to_jsonb(new), coalesce(new.kilde, '') ~ '(Bog & idé|Google Books|Open Library)');
  exception when others then
    null;  -- kataloget må aldrig forhindre, at brugeren kan gemme sin bog
  end;
  return new;
end $$;
revoke execute on function boeger_katalog() from public, anon, authenticated;
drop trigger if exists katalog on boeger;
create trigger katalog before insert or update on boeger for each row execute function boeger_katalog();

-- Søg i kataloget. Hvert ord skal ligne noget (≥ 0,4); rangeres efter gennemsnittet. Tåler stavefejl.
create or replace function katalog_soeg(q text, antal int default 8)
returns table (vaerk_id uuid, titel text, originaltitel text, serie text, serie_nr text, forfattere text[],
               isbn text, forlag text, udgivet text, udgave text, format text, cover text, verificeret boolean, score real)
language sql stable security invoker set search_path = public, extensions as $$
  with ord as (select distinct w from unnest(string_to_array(katalog_norm(q), ' ')) w where length(w) >= 2),
  hit as (
    select v.id, avg(m)::real as score, min(m) as svagest
    from vaerker v
    cross join lateral (select o.w, word_similarity(o.w, v.soegetekst) as m from ord o) x
    group by v.id
  )
  select v.id, v.titel, v.originaltitel, v.serie, v.serie_nr,
    coalesce((select array_agg(f.navn order by f.navn) from vaerk_forfatter vf join forfattere f on f.id = vf.forfatter_id where vf.vaerk_id = v.id), '{}'),
    u.isbn, u.forlag, u.udgivet, u.udgave, u.format, u.cover, v.verificeret, h.score
  from hit h join vaerker v on v.id = h.id
  left join lateral (select * from udgaver u where u.vaerk_id = v.id order by u.verificeret desc, (u.cover is not null) desc, u.opdateret desc limit 1) u on true
  where h.svagest >= 0.4
  order by h.score desc, v.verificeret desc
  limit least(greatest(antal, 1), 25);
$$;
revoke execute on function katalog_soeg(text, int) from public, anon;
grant execute on function katalog_soeg(text, int) to authenticated;

-- Kobl eksisterende bøger til kataloget (triggeren kører ved opdatering)
update boeger set vaerk_id = null where vaerk_id is null;

-- Forbrug af AI-forslag (Claude API). Kun tal – ikke hvad brugeren skrev. Kun admin kan læse; kun serveren skriver.
create table if not exists ai_forbrug (
  id bigint generated always as identity primary key,
  tid timestamptz not null default now(),
  bruger uuid references profiles on delete set null,
  model text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cache_laes int not null default 0,
  cache_skriv int not null default 0,
  pris_usd numeric(12, 6) not null default 0,
  resultat text not null check (resultat in ('ok', 'ingen', 'afvist', 'fejl')),
  forslag int not null default 0,
  ms int
);
create index if not exists ai_forbrug_tid on ai_forbrug (tid desc);
create index if not exists ai_forbrug_bruger on ai_forbrug (bruger);
alter table ai_forbrug enable row level security;
drop policy if exists "admin laeser" on ai_forbrug;
create policy "admin laeser" on ai_forbrug for select to authenticated using ((select er_admin()));
revoke all on ai_forbrug from anon;
revoke insert, update, delete on ai_forbrug from authenticated;

-- Månedlig grænse for AI-forbrug (USD). Alle indloggede kan læse den; kun admin kan ændre.
create table if not exists app_indstillinger (
  id int primary key default 1 check (id = 1),
  ai_graense_usd numeric(8, 2) not null default 3 check (ai_graense_usd between 0 and 1000),
  opdateret timestamptz not null default now()
);
insert into app_indstillinger (id) values (1) on conflict (id) do nothing;
alter table app_indstillinger enable row level security;
drop policy if exists "laes" on app_indstillinger;
create policy "laes" on app_indstillinger for select to authenticated using (true);
drop policy if exists "admin retter" on app_indstillinger;
create policy "admin retter" on app_indstillinger for update to authenticated using ((select er_admin())) with check ((select er_admin()));
revoke all on app_indstillinger from anon;
revoke insert, delete, update on app_indstillinger from authenticated;
grant update (ai_graense_usd) on app_indstillinger to authenticated;

-- Forbrug i indeværende måned (dansk tid) og grænsen – bruges af serveren før hvert AI-opslag
create or replace function ai_budget() returns table (forbrugt numeric, graense numeric, maaned_start timestamptz)
language sql stable security definer set search_path = public as $$
  with m as (select (date_trunc('month', now() at time zone 'Europe/Copenhagen') at time zone 'Europe/Copenhagen') as start)
  select coalesce((select sum(pris_usd) from ai_forbrug, m where tid >= m.start), 0),
         (select ai_graense_usd from app_indstillinger where id = 1),
         (select start from m);
$$;
revoke execute on function ai_budget() from public, anon, authenticated;
grant execute on function ai_budget() to service_role;

-- Beskeder til admin fra systemet (fx "månedens AI-grænse er nået"). Én pr. type og nøgle (fx måned).
create table if not exists admin_beskeder (
  id bigint generated always as identity primary key,
  tid timestamptz not null default now(),
  type text not null,
  noegle text not null,
  tekst text not null,
  set_af uuid references profiles on delete set null,
  set_tid timestamptz,
  unique (type, noegle)
);
create index if not exists admin_beskeder_tid on admin_beskeder (tid desc);
alter table admin_beskeder enable row level security;
drop policy if exists "admin laeser" on admin_beskeder;
create policy "admin laeser" on admin_beskeder for select to authenticated using ((select er_admin()));
drop policy if exists "admin markerer" on admin_beskeder;
create policy "admin markerer" on admin_beskeder for update to authenticated using ((select er_admin())) with check ((select er_admin()));
revoke all on admin_beskeder from anon;
revoke insert, delete, update on admin_beskeder from authenticated;
grant update (set_af, set_tid) on admin_beskeder to authenticated;
