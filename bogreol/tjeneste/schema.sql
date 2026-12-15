-- Hyldest på egen server. Ingen auth.users fra Supabase.
-- Køres automatisk af tjenesten ved start (idempotent).

create extension if not exists pgcrypto;

create schema if not exists app;

create table if not exists app.sessions (
  id text primary key,
  user_id uuid not null,
  expires timestamptz not null
);

create table if not exists app.login_failures (
  key text primary key,
  n int not null,
  until timestamptz not null
);

create table if not exists app.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(trim(email)) and email like '%@%'),
  password_hash text not null,
  last_sign_in_at timestamptz,
  oprettet timestamptz not null default now()
);

create table if not exists profiles (
  id uuid primary key references app.users on delete cascade,
  navn text not null default '',
  rolle text not null default 'bruger' check (rolle in ('admin', 'bruger')),
  email text,
  ai_tilladt boolean not null default false,
  oprettet timestamptz not null default now()
);

create table if not exists invitationer (
  email text primary key check (email = lower(trim(email)) and email like '%@%'),
  navn text,
  rolle text not null default 'bruger' check (rolle in ('admin', 'bruger')),
  token text unique,
  inviteret_af uuid references profiles on delete set null,
  oprettet timestamptz not null default now(),
  brugt timestamptz
);

create table if not exists boeger (
  id uuid primary key default gen_random_uuid(),
  ejer uuid not null references profiles on delete cascade,
  isbn text check (isbn is null or isbn ~ '^[0-9]{9}[0-9X]$|^[0-9]{13}$'),
  titel text not null check (length(titel) between 1 and 500),
  undertitel text,
  originaltitel text check (originaltitel is null or length(originaltitel) <= 500),
  forfattere text[] not null default '{}',
  forlag text,
  udgivet text,
  udgave text,
  format text,
  sider int check (sider is null or sider between 1 and 100000),
  sprog text,
  serie text,
  serie_nr text,
  beskrivelse text,
  cover text,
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

create index if not exists boeger_ejer on boeger (ejer);
create index if not exists boeger_isbn on boeger (ejer, isbn);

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

create table if not exists deling (
  ejer uuid primary key references profiles on delete cascade,
  token text not null unique,
  oprettet timestamptz not null default now()
);

create table if not exists app_indstillinger (
  id int primary key check (id = 1),
  ai_graense_usd numeric not null default 3,
  opdateret timestamptz not null default now()
);
insert into app_indstillinger (id) values (1) on conflict (id) do nothing;

create table if not exists ai_forbrug (
  id bigint generated always as identity primary key,
  tid timestamptz not null default now(),
  bruger uuid references profiles on delete set null,
  model text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cache_laes int not null default 0,
  cache_skriv int not null default 0,
  pris_usd numeric not null default 0,
  resultat text not null default 'ok',
  forslag int not null default 0,
  ms int not null default 0
);

create table if not exists admin_beskeder (
  id bigint generated always as identity primary key,
  tid timestamptz not null default now(),
  type text not null default 'info',
  noegle text,
  tekst text not null,
  set_af uuid references profiles on delete set null,
  set_tid timestamptz
);

create table if not exists eboeger (
  bog_id uuid primary key references boeger on delete cascade,
  ejer uuid not null references profiles on delete cascade,
  sti text not null,
  format text not null check (format in ('pdf', 'epub')),
  filnavn text,
  stoerrelse bigint,
  position text,
  procent numeric,
  oprettet timestamptz not null default now(),
  opdateret timestamptz not null default now()
);
alter table eboeger add column if not exists filnavn text;
alter table eboeger add column if not exists stoerrelse bigint;
alter table eboeger add column if not exists oprettet timestamptz not null default now();

create table if not exists udgaver (
  isbn text primary key,
  data jsonb not null,
  bekraeftet boolean not null default false,
  opdateret timestamptz not null default now()
);
