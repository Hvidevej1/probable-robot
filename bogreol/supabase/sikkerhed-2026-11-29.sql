-- Hyldest – sikkerhedsrettelser (katalog-poisoning, roller, AI-budget, rate).
-- Kan køres igen uden at miste data.

-- 1) Brugeres bog-gem må ALDRIG markere kataloget som verificeret via spoofet kilde.
--    Kun Edge Function (service_role → katalog_gem(..., true)) må bekræfte.
create or replace function boeger_katalog() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.titel is not distinct from old.titel and new.forfattere is not distinct from old.forfattere
     and new.isbn is not distinct from old.isbn and new.vaerk_id is not null then
    return new;
  end if;
  begin
    -- bekraeftet = false: klientens kilde-felt stoles ikke på
    new.vaerk_id := katalog_gem(to_jsonb(new), false);
  exception when others then
    null;
  end;
  return new;
end $$;

-- 2) Kun navn kan rettes direkte fra klienten. Rolle kun via admin_saet_rolle().
revoke update on profiles from authenticated;
grant update (navn) on profiles to authenticated;

create or replace function admin_saet_rolle(p_id uuid, p_rolle text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_admin() then
    raise exception 'Kun en admin kan ændre roller.' using errcode = '42501';
  end if;
  if p_rolle is distinct from 'admin' and p_rolle is distinct from 'bruger' then
    raise exception 'Ugyldig rolle.' using errcode = '22023';
  end if;
  if p_id = auth.uid() and p_rolle <> 'admin' then
    if (select count(*) from profiles where rolle = 'admin') <= 1 then
      raise exception 'Der skal være mindst én admin.' using errcode = '42501';
    end if;
  end if;
  update profiles set rolle = p_rolle where id = p_id;
  if not found then
    raise exception 'Brugeren findes ikke.' using errcode = 'P0002';
  end if;
end $$;
revoke execute on function admin_saet_rolle(uuid, text) from public, anon;
grant execute on function admin_saet_rolle(uuid, text) to authenticated;

-- 3) ai_budget: kun admin (UI) + service_role (edge). Almindelige brugere får status via bogopslag.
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

-- 4) Atomisk reservation før Anthropic-kald (lukker race mellem parallelle AI-kald)
alter table ai_forbrug drop constraint if exists ai_forbrug_resultat_check;
alter table ai_forbrug add constraint ai_forbrug_resultat_check
  check (resultat in ('ok', 'ingen', 'afvist', 'fejl', 'reserve'));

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

-- 5) Cover i delt ønskeliste: kun https (ikke data: / javascript:)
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
  where d.token = t and length(t) >= 32;
$$;
