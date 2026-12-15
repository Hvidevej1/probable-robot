-- Fix: infinite recursion i eboeger INSERT-policy (exists på eboeger inde i eboeger-policy).
-- Admin-deling tjekker via security definer i stedet.

create or replace function public.ebog_sti_findes(p_sti text)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from eboeger where sti = p_sti);
$$;
revoke execute on function public.ebog_sti_findes(text) from public, anon;
grant execute on function public.ebog_sti_findes(text) to authenticated;

drop policy if exists "skriv for bruger (admin)" on public.eboeger;
create policy "skriv for bruger (admin)" on public.eboeger for insert to authenticated
  with check (
    (select er_admin())
    and exists (select 1 from public.boeger b where b.id = bog_id and b.ejer = eboeger.ejer)
    and (
      sti like ejer::text || '/%'
      or sti like (select auth.uid())::text || '/%'
      or public.ebog_sti_findes(sti)
    )
  );
