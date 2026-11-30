-- Hyldest: e-bøger (2026-11-30). Brugerens egne EPUB/PDF-filer, koblet til en bog på reolen.
-- Kun ejeren kan se, hente og ændre dem. Påvirker ikke de øvrige tabeller (ny tabel + nyt privat fillager).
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
create policy "egne e-bøger" on public.eboeger for all to authenticated
  using (ejer = (select auth.uid()))
  with check (ejer = (select auth.uid())
    and exists (select 1 from public.boeger b where b.id = bog_id and b.ejer = (select auth.uid()))
    and sti like (select auth.uid())::text || '/%');
revoke all on public.eboeger from anon;

-- Privat fillager: hver bruger har sin egen mappe (<bruger-id>/...). Højst 50 MB pr. fil, kun EPUB og PDF.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('eboeger', 'eboeger', false, 52428800, array['application/epub+zip','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy "e-bøger: læs egne" on storage.objects for select to authenticated
  using (bucket_id = 'eboeger' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "e-bøger: læg egne op" on storage.objects for insert to authenticated
  with check (bucket_id = 'eboeger' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "e-bøger: slet egne" on storage.objects for delete to authenticated
  using (bucket_id = 'eboeger' and (storage.foldername(name))[1] = (select auth.uid())::text);
