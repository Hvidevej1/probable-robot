-- Hyldest – databasen. Kør hele filen i Supabase → SQL Editor i Hyldest' EGET projekt.
-- Filen kan køres igen uden at miste data.
--
-- Brugerstyring:
--   admin  – kan invitere nye brugere, ændre roller og fjerne adgang (Brugere i appen)
--   bruger – har sin egen reol, læseliste og ønskeliste
-- Hver bruger ser KUN sine egne bøger. En admin kan åbne og rette brugernes bøger (support), og alle
-- admin-rettelser i andres bøger logges i admin_log.
-- Kun inviterede e-mailadresser kan få en konto.

create extension if not exists pgcrypto with schema extensions;

-- ---------- profiler ----------
create table if not exists profiles (
  id uuid primary key references auth.users on delete cascade,
  navn text not null default '',
  rolle text not null default 'bruger' check (rolle in ('admin', 'bruger')),
  email text,
  oprettet timestamptz not null default now()
);
alter table profiles add column if not exists email text;
alter table profiles enable row level security;

create or replace function er_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and rolle = 'admin');
$$;
revoke execute on function er_admin() from public, anon;
grant execute on function er_admin() to authenticated;

drop policy if exists "se" on profiles;
create policy "se" on profiles for select to authenticated using (id = auth.uid() or er_admin());
drop policy if exists "ret egen" on profiles;
create policy "ret egen" on profiles for update to authenticated using (id = auth.uid() or er_admin()) with check (id = auth.uid() or er_admin());

-- Kun navn kan rettes direkte. Rolle ændres via admin_saet_rolle() (se sikkerhed-migration).
revoke insert, update, delete on profiles from authenticated;
grant update (navn) on profiles to authenticated;

-- Man kan ikke selv gøre sig til admin; kun en admin kan ændre roller. Den sidste admin kan ikke fjernes.
create or replace function beskyt_rolle() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is distinct from old.email and auth.uid() is not null then
    new.email = old.email;   -- e-mailen styres af login-systemet
  end if;
  if new.rolle is distinct from old.rolle then
    if auth.uid() is not null and not er_admin() then
      raise exception 'Kun en admin kan ændre roller.' using errcode = '42501';
    end if;
    if old.rolle = 'admin' and (select count(*) from profiles where rolle = 'admin') <= 1 then
      raise exception 'Der skal være mindst én admin.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke execute on function beskyt_rolle() from public, anon, authenticated;
drop trigger if exists beskyt_rolle on profiles;
create trigger beskyt_rolle before update on profiles for each row execute function beskyt_rolle();

-- ---------- invitationer: kun inviterede kan oprette en konto ----------
create table if not exists invitationer (
  email text primary key check (email = lower(trim(email)) and email like '%@%'),
  navn text,
  rolle text not null default 'bruger' check (rolle in ('admin', 'bruger')),
  inviteret_af uuid references profiles on delete set null,
  oprettet timestamptz not null default now(),
  brugt timestamptz            -- kontoen er oprettet (sker allerede, når invitationen sendes)
);
alter table invitationer enable row level security;
drop policy if exists "admin" on invitationer;
create policy "admin" on invitationer for all to authenticated using (er_admin()) with check (er_admin());

create or replace function ny_bruger() returns trigger
language plpgsql security definer set search_path = public as $$
declare inv invitationer;
begin
  select * into inv from invitationer where email = lower(trim(new.email));
  if not found then
    raise exception 'Denne e-mail er ikke inviteret til Hyldest.' using errcode = '42501';
  end if;
  insert into profiles (id, navn, rolle, email)
  values (new.id, coalesce(nullif(trim(inv.navn), ''), new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)), inv.rolle, lower(new.email))
  on conflict (id) do nothing;
  update invitationer set brugt = now() where email = inv.email;
  return new;
end $$;
revoke execute on function ny_bruger() from public, anon, authenticated;
drop trigger if exists ny_bruger on auth.users;
create trigger ny_bruger after insert on auth.users for each row execute function ny_bruger();

-- ---------- bøger ----------
create table if not exists boeger (
  id uuid primary key default gen_random_uuid(),
  ejer uuid not null default auth.uid() references profiles on delete cascade,
  isbn text check (isbn is null or isbn ~ '^[0-9]{9}[0-9X]$|^[0-9]{13}$'),
  titel text not null check (length(titel) between 1 and 500),
  undertitel text,
  forfattere text[] not null default '{}',
  forlag text,
  udgivet text,               -- ÅÅÅÅ, ÅÅÅÅ-MM eller ÅÅÅÅ-MM-DD (som kilderne giver det)
  udgave text,
  format text,                -- indbundet, paperback, e-bog, lydbog …
  sider int check (sider is null or sider between 1 and 100000),
  sprog text,
  serie text,
  serie_nr text,
  beskrivelse text,
  cover text,                 -- https-adresse eller et lille billede (data:image/jpeg) taget med telefonen
  hylde text not null default 'reol' check (hylde in ('reol', 'oensket', 'andet')),
  laesestatus text not null default 'ulaest' check (laesestatus in ('ulaest', 'skal_laeses', 'laeser', 'laest')),
  laest_dato date,
  bedoemmelse smallint check (bedoemmelse between 1 and 5),
  noter text,
  tags text[] not null default '{}',
  kilde text,
  oprettet timestamptz not null default now(),
  opdateret timestamptz not null default now()
);
-- Grænser (også for bøger oprettet før grænserne kom)
alter table boeger drop constraint if exists boeger_graenser;
alter table boeger add constraint boeger_graenser check (
  (cover is null or (length(cover) <= 400000 and (cover ~ '^https://' or cover ~ '^data:image/(jpeg|png|webp);base64,')))
  and coalesce(length(undertitel), 0) <= 500 and coalesce(length(forlag), 0) <= 300 and coalesce(length(udgivet), 0) <= 20
  and coalesce(length(udgave), 0) <= 200 and coalesce(length(format), 0) <= 50 and coalesce(length(sprog), 0) <= 20
  and coalesce(length(serie), 0) <= 300 and coalesce(length(serie_nr), 0) <= 20 and coalesce(length(kilde), 0) <= 100
  and coalesce(length(beskrivelse), 0) <= 20000 and coalesce(length(noter), 0) <= 20000
  and cardinality(forfattere) <= 30 and cardinality(tags) <= 50
);
alter table boeger add column if not exists originaltitel text check (originaltitel is null or length(originaltitel) <= 500);
create index if not exists boeger_ejer on boeger (ejer);
create index if not exists boeger_isbn on boeger (ejer, isbn);
alter table boeger enable row level security;
drop policy if exists "egne" on boeger;
drop policy if exists "egne eller admin" on boeger;
create policy "egne eller admin" on boeger for all to authenticated
  using (ejer = (select auth.uid()) or (select er_admin()))
  with check (ejer = (select auth.uid()) or (select er_admin()));

-- Log over admins rettelser i brugernes bøger (kun admin kan læse; kun triggeren kan skrive)
create table if not exists admin_log (
  id bigint generated always as identity primary key,
  tid timestamptz not null default now(),
  admin uuid references profiles on delete set null,
  bruger uuid references profiles on delete cascade,
  handling text not null check (handling in ('oprettet', 'rettet', 'slettet')),
  bog_id uuid,
  titel text,
  felter text[] not null default '{}'
);
create index if not exists admin_log_tid on admin_log (tid desc);
create index if not exists admin_log_bruger on admin_log (bruger);
create index if not exists admin_log_admin on admin_log (admin);
alter table admin_log enable row level security;
drop policy if exists "admin laeser" on admin_log;
create policy "admin laeser" on admin_log for select to authenticated using ((select er_admin()));
revoke insert, update, delete on admin_log from authenticated;

create or replace function log_admin_aendring() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  mig uuid := auth.uid();
  ejer_id uuid := coalesce(new.ejer, old.ejer);
  aendret text[] := '{}';
begin
  if mig is null or mig = ejer_id then
    return coalesce(new, old);
  end if;
  if tg_op = 'UPDATE' then
    select coalesce(array_agg(k order by k), '{}') into aendret
    from jsonb_each(to_jsonb(new)) n(k, v)
    where k not in ('opdateret') and v is distinct from (to_jsonb(old) -> k);
    if cardinality(aendret) = 0 then return new; end if;
  end if;
  insert into admin_log (admin, bruger, handling, bog_id, titel, felter)
  values (mig, ejer_id,
    case tg_op when 'INSERT' then 'oprettet' when 'UPDATE' then 'rettet' else 'slettet' end,
    coalesce(new.id, old.id), coalesce(new.titel, old.titel), aendret);
  return coalesce(new, old);
end $$;
revoke execute on function log_admin_aendring() from public, anon, authenticated;
drop trigger if exists log_admin on boeger;
create trigger log_admin after insert or update or delete on boeger for each row execute function log_admin_aendring();

create or replace function opdateret_nu() returns trigger language plpgsql set search_path = public as $$
begin new.opdateret = now(); return new; end $$;
drop trigger if exists opdateret on boeger;
create trigger opdateret before update on boeger for each row execute function opdateret_nu();

-- ---------- delt ønskeliste (fx til familien før fødselsdag og jul) ----------
-- Brugeren laver et hemmeligt link i appen. Den, der har linket, kan se ønskelisten – intet andet.
create table if not exists deling (
  ejer uuid primary key default auth.uid() references profiles on delete cascade,
  token text not null unique default encode(extensions.gen_random_bytes(18), 'hex'),
  oprettet timestamptz not null default now()
);
alter table deling enable row level security;
drop policy if exists "egen" on deling;
create policy "egen" on deling for all to authenticated using (ejer = auth.uid()) with check (ejer = auth.uid());
-- Tokenet laves altid af databasen (144 bit tilfældigt) – man kan ikke selv vælge et kort, gætbart et
revoke insert, update on deling from authenticated;
grant insert (ejer) on deling to authenticated;

create or replace function delt_oenskeliste(t text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'navn', p.navn,
    'boeger', coalesce((
      select json_agg(json_build_object(
        'titel', b.titel, 'undertitel', b.undertitel, 'forfattere', b.forfattere, 'isbn', b.isbn,
        'udgivet', b.udgivet, 'forlag', b.forlag,
        'cover', case when b.cover ~ '^https://' then b.cover else null end,
        'serie', b.serie, 'serie_nr', b.serie_nr
      ) order by b.udgivet nulls last, b.titel)
      from boeger b where b.ejer = d.ejer and b.hylde = 'oensket'), '[]'::json))
  from deling d join profiles p on p.id = d.ejer
  where length(t) >= 32 and d.token = t;
$$;
revoke execute on function delt_oenskeliste(text) from public;
grant execute on function delt_oenskeliste(text) to anon, authenticated;


-- ---------- admin-rapport: tal pr. bruger (ingen bogtitler – hver brugers bøger er private) ----------
create or replace function admin_oversigt() returns table (
  id uuid, navn text, email text, rolle text, oprettet timestamptz, sidst_logget_ind timestamptz,
  boeger bigint, paa_reolen bigint, laest bigint, laest_i_aar bigint, vil_laese bigint, oenskes_koebt bigint,
  sider_laest bigint, sidst_aktiv timestamptz
)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not er_admin() then
    raise exception 'Kun for admin.' using errcode = '42501';
  end if;
  return query
  select p.id, p.navn, coalesce(p.email, u.email::text), p.rolle, p.oprettet, u.last_sign_in_at,
    count(b.id),
    count(b.id) filter (where b.hylde = 'reol'),
    count(b.id) filter (where b.laesestatus = 'laest'),
    count(b.id) filter (where b.laesestatus = 'laest' and extract(year from b.laest_dato) = extract(year from now())),
    count(b.id) filter (where b.laesestatus in ('skal_laeses', 'laeser')),
    count(b.id) filter (where b.hylde = 'oensket'),
    coalesce(sum(b.sider) filter (where b.laesestatus = 'laest'), 0)::bigint,
    max(b.opdateret)
  from profiles p
  left join auth.users u on u.id = p.id
  left join boeger b on b.ejer = p.id
  group by p.id, u.email, u.last_sign_in_at
  order by p.navn;
end $$;
revoke execute on function admin_oversigt() from public, anon;
grant execute on function admin_oversigt() to authenticated;

-- Udfyld e-mail på profiler oprettet før kolonnen fandtes
update profiles p set email = lower(u.email) from auth.users u where u.id = p.id and p.email is null;

-- Uden login kan man ikke røre tabellerne (adgangsreglerne afviser det også – to låse)
do $$ declare t text; begin
  foreach t in array array['profiles', 'invitationer', 'boeger', 'deling', 'admin_log'] loop
    execute format('revoke all on table public.%I from anon', t);
  end loop;
end $$;

-- ---------- første admin ----------
-- Ret e-mailen herunder og kør filen. Opret derefter brugeren under Authentication → Users → Add user
-- (eller "Send invitation"). Derefter inviteres alle andre inde fra appen (☰ → Brugere).
insert into invitationer (email, navn, rolle) values ('RET_MIG@eksempel.dk', 'Marlene', 'admin')
on conflict (email) do nothing;
