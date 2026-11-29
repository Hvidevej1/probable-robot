-- Fotovagt 15.49: revisionsspor på hændelsen – hvem har gjort hvad.
-- logbog havde allerede tog/ankommet/afsluttet/prioritet/kommentar. Nu logges også kontorets rettelser
-- (Ret hændelse: titel, kategori, adresse, placering, døgnrapport, billedlink …) og ændring/sletning af kommentarer.
create index if not exists logbog_haendelse on logbog (haendelse_id, tid);

create or replace function revision_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare dele text[] := '{}';
begin
  if auth.uid() is null then return new; end if;   -- automatiske opdateringer (kilder, vejr, områder) logges ikke her
  if new.titel is distinct from old.titel then dele := dele || format('titel → "%s"', left(new.titel, 80)); end if;
  if new.kategori is distinct from old.kategori then dele := dele || format('kategori → %s', new.kategori); end if;
  if new.adresse is distinct from old.adresse then dele := dele || format('adresse → "%s"', left(coalesce(new.adresse, '–'), 80)); end if;
  if (new.lat, new.lon) is distinct from (old.lat, old.lon) then dele := dele || 'flyttede placeringen'::text; end if;
  if new.tekst is distinct from old.tekst then dele := dele || 'rettede beskrivelsen'::text; end if;
  if new.url is distinct from old.url then dele := dele || 'ændrede linket'::text; end if;
  if new.offentlig is distinct from old.offentlig then dele := dele || case when new.offentlig then 'viser den på døgnrapporten' else 'skjulte den fra døgnrapporten' end; end if;
  if new.offentlig_titel is distinct from old.offentlig_titel then dele := dele || format('døgnrapport-titel → "%s"', left(coalesce(new.offentlig_titel, '–'), 80)); end if;
  if new.galleri is distinct from old.galleri then dele := dele || case when new.galleri is null then 'fjernede billedlinket' else 'satte billedlink' end; end if;
  if new.note is distinct from old.note and new.status = old.status then dele := dele || format('note → "%s"', left(coalesce(new.note, '–'), 80)); end if;
  if new.omraade_id is distinct from old.omraade_id and new.status = old.status then dele := dele || 'skiftede region'::text; end if;
  if array_length(dele, 1) > 0 then
    insert into logbog (bruger, haendelse_id, handling) values (auth.uid(), new.id, 'rettede: ' || array_to_string(dele, ', '));
  end if;
  return new;
end $$;
drop trigger if exists revision_log on haendelser;
create trigger revision_log after update on haendelser for each row execute function revision_log();

-- Kommentarer: gør offentlig/intern og slet logges med et uddrag af teksten
create or replace function ret_kommentar(k uuid, offentlig boolean) returns void
language plpgsql security definer set search_path = public as $$
declare r kommentarer;
begin
  update kommentarer set offentlig = ret_kommentar.offentlig
   where id = k and (bruger = auth.uid() or er_kontor()) returning * into r;
  if not found then raise exception 'Du kan kun ændre dine egne kommentarer.'; end if;
  perform skriv_log(r.haendelse_id, case when offentlig then 'viste kommentar på døgnrapporten: "' else 'gjorde kommentar intern: "' end || left(r.tekst, 60) || '"');
end $$;
create or replace function slet_kommentar(k uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r kommentarer;
begin
  delete from kommentarer where id = k and (bruger = auth.uid() or er_kontor()) returning * into r;
  if not found then raise exception 'Du kan kun slette dine egne kommentarer.'; end if;
  perform skriv_log(r.haendelse_id, 'slettede kommentar' || case when r.bruger is distinct from auth.uid() then ' fra ' || coalesce((select navn from profiles where id = r.bruger), 'en anden') else '' end || ': "' || left(r.tekst, 60) || '"');
end $$;
revoke execute on function ret_kommentar(uuid, boolean), slet_kommentar(uuid) from public, anon;
grant execute on function ret_kommentar(uuid, boolean), slet_kommentar(uuid) to authenticated;
