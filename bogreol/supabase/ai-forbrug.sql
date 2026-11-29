-- Hyldest – AI-forbrug, månedlig grænse og admin-beskeder (kør efter katalog.sql).
-- Filen kan køres igen uden at miste data.

-- ---------- månedlig grænse (én række) ----------
create table if not exists app_indstillinger (
  id int primary key default 1 check (id = 1),
  ai_graense_usd numeric not null default 3 check (ai_graense_usd >= 0 and ai_graense_usd <= 1000),
  opdateret timestamptz not null default now()
);
insert into app_indstillinger (id, ai_graense_usd) values (1, 3)
on conflict (id) do nothing;

alter table app_indstillinger enable row level security;
drop policy if exists "admin laeser indstillinger" on app_indstillinger;
create policy "admin laeser indstillinger" on app_indstillinger for select to authenticated using ((select er_admin()));
drop policy if exists "admin retter indstillinger" on app_indstillinger;
create policy "admin retter indstillinger" on app_indstillinger for update to authenticated
  using ((select er_admin())) with check ((select er_admin()));
revoke all on app_indstillinger from anon;
revoke insert, delete on app_indstillinger from authenticated;
grant select, update (ai_graense_usd, opdateret) on app_indstillinger to authenticated;

-- ---------- admin-beskeder (fx når AI-grænsen rammes) ----------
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
drop policy if exists "admin laeser beskeder" on admin_beskeder;
create policy "admin laeser beskeder" on admin_beskeder for select to authenticated using ((select er_admin()));
drop policy if exists "admin retter beskeder" on admin_beskeder;
create policy "admin retter beskeder" on admin_beskeder for update to authenticated
  using ((select er_admin())) with check ((select er_admin()));
revoke all on admin_beskeder from anon;
revoke insert, delete on admin_beskeder from authenticated;
grant select, update (set_af, set_tid) on admin_beskeder to authenticated;

-- Forbrug denne måned (dansk tid) vs grænse – kun admin + service_role
create or replace function ai_budget()
returns table (forbrugt numeric, graense numeric, maaned_start timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.role() is distinct from 'service_role' and not er_admin() then
    raise exception 'Kun admin kan se AI-budget.' using errcode = '42501';
  end if;
  return query
  with m as (select (date_trunc('month', now() at time zone 'Europe/Copenhagen') at time zone 'Europe/Copenhagen') as start)
  select coalesce((select sum(pris_usd) from ai_forbrug, m where tid >= m.start), 0)::numeric,
         (select ai_graense_usd from app_indstillinger where id = 1),
         (select start from m);
end $$;
revoke execute on function ai_budget() from public, anon;
grant execute on function ai_budget() to authenticated, service_role;

-- Atomisk reservation før Anthropic-kald
create or replace function ai_budget_reserver(p_bruger uuid, p_reserve numeric default 0.045)
returns table (ok boolean, forbrugt numeric, graense numeric, reserve_id bigint)
language plpgsql security definer set search_path = public as $$
declare
  f numeric;
  g numeric;
  rid bigint;
begin
  if p_bruger is null then
    raise exception 'Mangler bruger.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(87231415);
  select b.forbrugt, b.graense into f, g from ai_budget() b;
  if f is null then
    return query select false, 0::numeric, 3::numeric, null::bigint;
    return;
  end if;
  if f + coalesce(p_reserve, 0) > g then
    return query select false, f, g, null::bigint;
    return;
  end if;
  insert into ai_forbrug (bruger, model, input_tokens, output_tokens, cache_laes, cache_skriv, pris_usd, resultat, forslag, ms)
  values (p_bruger, 'reserve', 0, 0, 0, 0, greatest(coalesce(p_reserve, 0), 0), 'reserve', 0, 0)
  returning id into rid;
  return query select true, f + coalesce(p_reserve, 0), g, rid;
end $$;
revoke execute on function ai_budget_reserver(uuid, numeric) from public, anon, authenticated;
grant execute on function ai_budget_reserver(uuid, numeric) to service_role;

-- Én besked pr. måned når grænsen rammes (kaldes fra Edge Function)
create or replace function ai_graense_besked(p_forbrugt numeric, p_graense numeric)
returns void
language plpgsql security definer set search_path = public as $$
declare
  noegle text := to_char(now() at time zone 'Europe/Copenhagen', 'YYYY-MM');
begin
  insert into admin_beskeder (type, noegle, tekst)
  values (
    'ai_graense',
    noegle,
    format('AI-forbrugsgrænsen er nået for %s: $%s af $%s. AI-forslag er stoppet, indtil grænsen hæves eller næste måned begynder. Katalog- og Google-søgning virker stadig.',
      noegle, round(p_forbrugt, 4), round(p_graense, 2))
  )
  on conflict (type, noegle) do nothing;
end $$;
revoke execute on function ai_graense_besked(numeric, numeric) from public, anon, authenticated;
grant execute on function ai_graense_besked(numeric, numeric) to service_role;
