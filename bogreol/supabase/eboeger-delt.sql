-- Hyldest: del e-bog-fil mellem admin og bruger uden at kopiere (sparer plads).
-- Flere eboeger-rækker kan pege på samme sti. Læseposition er stadig pr. bog/bruger.
-- Kan køres igen.

-- Undgå RLS-rekursion: tjek eksisterende sti via security definer
create or replace function public.ebog_sti_findes(p_sti text)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from eboeger where sti = p_sti);
$$;
revoke execute on function public.ebog_sti_findes(text) from public, anon;
grant execute on function public.ebog_sti_findes(text) to authenticated;

-- Admin må oprette e-bog-række for bruger, der peger på adminens (eller egen) fil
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

-- Egen opdatering (læseposition) – sti må gerne pege på delt fil hos admin
drop policy if exists "ret egne" on public.eboeger;
create policy "ret egne" on public.eboeger for update to authenticated
  using (ejer = (select auth.uid()))
  with check (
    ejer = (select auth.uid())
    and exists (select 1 from public.boeger b where b.id = bog_id and b.ejer = (select auth.uid()))
  );

drop policy if exists "ret for bruger (admin)" on public.eboeger;
create policy "ret for bruger (admin)" on public.eboeger for update to authenticated
  using ((select er_admin()))
  with check (
    (select er_admin())
    and exists (select 1 from public.boeger b where b.id = bog_id and b.ejer = eboeger.ejer)
  );

-- Læs fil hvis din bog peger på den (også når filen ligger i adminens mappe)
drop policy if exists "e-bøger: læs egne eller admin" on storage.objects;
create policy "e-bøger: læs egne eller admin" on storage.objects for select to authenticated
  using (
    bucket_id = 'eboeger'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (select er_admin())
      or exists (
        select 1 from public.eboeger e
        join public.boeger b on b.id = e.bog_id
        where e.sti = name and b.ejer = (select auth.uid())
      )
    )
  );

create or replace function public.ebog_sti_antal(p_sti text)
returns bigint
language sql stable security definer set search_path = public as $$
  select count(*)::bigint from eboeger where sti = p_sti;
$$;
revoke execute on function public.ebog_sti_antal(text) from public, anon;
grant execute on function public.ebog_sti_antal(text) to authenticated;
