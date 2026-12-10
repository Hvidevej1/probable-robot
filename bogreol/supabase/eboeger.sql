-- Hyldest: e-bøger (2026-11-30). EPUB/PDF-filer koblet til en bog på reolen.
-- Ejeren kan altid håndtere sine filer. Admin i "Åbn reol" må lægge/udskifte/fjerne for brugeren.
create table if not exists public.eboeger (
  bog_id uuid primary key references public.boeger(id) on delete cascade,
  ejer uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sti text not null,
  format text not null check (format in ('epub','pdf')),
  filnavn text,
  stoerrelse bigint,
  position text,          -- læseposition (EPUB-CFI)
  procent real,           -- hvor langt man er nået (0-100)
  oprettet timestamptz not null default now(),
  opdateret timestamptz not null default now()
);
create index if not exists eboeger_ejer on public.eboeger(ejer);
alter table public.eboeger enable row level security;
revoke all on public.eboeger from anon;

drop policy if exists "egne e-bøger" on public.eboeger;
drop policy if exists "læs egne eller admin" on public.eboeger;
drop policy if exists "skriv egne" on public.eboeger;
drop policy if exists "skriv for bruger (admin)" on public.eboeger;
drop policy if exists "ret egne" on public.eboeger;
drop policy if exists "ret for bruger (admin)" on public.eboeger;
drop policy if exists "slet egne" on public.eboeger;
drop policy if exists "slet for bruger (admin)" on public.eboeger;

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

-- Privat fillager: højst 50 MB pr. fil, kun EPUB og PDF.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('eboeger', 'eboeger', false, 52428800, array['application/epub+zip','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "e-bøger: læs egne" on storage.objects;
drop policy if exists "e-bøger: læs egne eller admin" on storage.objects;
drop policy if exists "e-bøger: læg egne op" on storage.objects;
drop policy if exists "e-bøger: læg op for bruger (admin)" on storage.objects;
drop policy if exists "e-bøger: opdater egne" on storage.objects;
drop policy if exists "e-bøger: opdater for bruger (admin)" on storage.objects;
drop policy if exists "e-bøger: slet egne" on storage.objects;
drop policy if exists "e-bøger: slet for bruger (admin)" on storage.objects;

create policy "e-bøger: læs egne eller admin" on storage.objects for select to authenticated
  using (
    bucket_id = 'eboeger'
    and ((storage.foldername(name))[1] = (select auth.uid())::text or (select er_admin()))
  );
create policy "e-bøger: læg egne op" on storage.objects for insert to authenticated
  with check (bucket_id = 'eboeger' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "e-bøger: læg op for bruger (admin)" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'eboeger' and (select er_admin())
    and exists (select 1 from public.boeger b where b.ejer::text = (storage.foldername(name))[1])
  );
create policy "e-bøger: opdater egne" on storage.objects for update to authenticated
  using (bucket_id = 'eboeger' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'eboeger' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "e-bøger: opdater for bruger (admin)" on storage.objects for update to authenticated
  using (bucket_id = 'eboeger' and (select er_admin()))
  with check (
    bucket_id = 'eboeger' and (select er_admin())
    and exists (select 1 from public.boeger b where b.ejer::text = (storage.foldername(name))[1])
  );
create policy "e-bøger: slet egne" on storage.objects for delete to authenticated
  using (bucket_id = 'eboeger' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "e-bøger: slet for bruger (admin)" on storage.objects for delete to authenticated
  using (bucket_id = 'eboeger' and (select er_admin()));

-- En bog med e-bog kan kun slettes af ejeren selv (medmindre admin først fjerner e-bogen).
create or replace function public.boeger_ebog_spaerre() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is not null and auth.uid() <> old.ejer and exists (select 1 from eboeger e where e.bog_id = old.id) then
    raise exception 'Bogen har en e-bog. Fjern e-bogen først, eller lad ejeren slette den.' using errcode = 'P0001';
  end if;
  return old;
end $$;
drop trigger if exists ebog_spaerre on public.boeger;
create trigger ebog_spaerre before delete on public.boeger for each row execute function public.boeger_ebog_spaerre();
revoke execute on function public.boeger_ebog_spaerre() from public, anon, authenticated;

create or replace function public.har_ebog(p_bog uuid) returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from eboeger e join boeger b on b.id = e.bog_id
                 where e.bog_id = p_bog and (b.ejer = (select auth.uid()) or (select er_admin())))
$$;
revoke execute on function public.har_ebog(uuid) from public, anon;
grant execute on function public.har_ebog(uuid) to authenticated;
