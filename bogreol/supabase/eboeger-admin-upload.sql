-- Hyldest: admin i "Åbn reol" må lægge/udskifte/fjerne e-bøger for brugeren.
-- Filen ligger stadig i brugerens mappe (<bruger-id>/...), og kun ejeren (eller admin) kan læse den.
-- Kan køres igen uden at miste data.

-- ---------- tabel eboeger ----------
drop policy if exists "egne e-bøger" on public.eboeger;

create policy "læs egne eller admin" on public.eboeger for select to authenticated
  using (ejer = (select auth.uid()) or (select er_admin()));

create policy "skriv egne" on public.eboeger for insert to authenticated
  with check (
    ejer = (select auth.uid())
    and exists (select 1 from public.boeger b where b.id = bog_id and b.ejer = (select auth.uid()))
    and sti like (select auth.uid())::text || '/%'
  );

create policy "skriv for bruger (admin)" on public.eboeger for insert to authenticated
  with check (
    (select er_admin())
    and exists (select 1 from public.boeger b where b.id = bog_id and b.ejer = eboeger.ejer)
    and sti like ejer::text || '/%'
  );

create policy "ret egne" on public.eboeger for update to authenticated
  using (ejer = (select auth.uid()))
  with check (
    ejer = (select auth.uid())
    and exists (select 1 from public.boeger b where b.id = bog_id and b.ejer = (select auth.uid()))
    and sti like (select auth.uid())::text || '/%'
  );

create policy "ret for bruger (admin)" on public.eboeger for update to authenticated
  using ((select er_admin()))
  with check (
    (select er_admin())
    and exists (select 1 from public.boeger b where b.id = bog_id and b.ejer = eboeger.ejer)
    and sti like ejer::text || '/%'
  );

create policy "slet egne" on public.eboeger for delete to authenticated
  using (ejer = (select auth.uid()));

create policy "slet for bruger (admin)" on public.eboeger for delete to authenticated
  using ((select er_admin()));

-- ---------- storage.objects (bucket eboeger) ----------
drop policy if exists "e-bøger: læs egne" on storage.objects;
drop policy if exists "e-bøger: læg egne op" on storage.objects;
drop policy if exists "e-bøger: slet egne" on storage.objects;

create policy "e-bøger: læs egne eller admin" on storage.objects for select to authenticated
  using (
    bucket_id = 'eboeger'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (select er_admin())
    )
  );

create policy "e-bøger: læg egne op" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'eboeger'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "e-bøger: læg op for bruger (admin)" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'eboeger'
    and (select er_admin())
    and exists (
      select 1 from public.boeger b
      where b.ejer::text = (storage.foldername(name))[1]
    )
  );

create policy "e-bøger: opdater egne" on storage.objects for update to authenticated
  using (
    bucket_id = 'eboeger'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'eboeger'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "e-bøger: opdater for bruger (admin)" on storage.objects for update to authenticated
  using (bucket_id = 'eboeger' and (select er_admin()))
  with check (
    bucket_id = 'eboeger'
    and (select er_admin())
    and exists (
      select 1 from public.boeger b
      where b.ejer::text = (storage.foldername(name))[1]
    )
  );

create policy "e-bøger: slet egne" on storage.objects for delete to authenticated
  using (
    bucket_id = 'eboeger'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "e-bøger: slet for bruger (admin)" on storage.objects for delete to authenticated
  using (
    bucket_id = 'eboeger'
    and (select er_admin())
  );
