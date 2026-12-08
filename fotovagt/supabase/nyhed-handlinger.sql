-- Fotovagt 15.78: afvis ikke-aktuelle nyheder + læg kun på døgnrapporten.
-- Tillad flere koblingsstatusser (egen/afvist/doegn).
alter table nyhedsartikler drop constraint if exists nyhedsartikler_koblet_check;
alter table nyhedsartikler add constraint nyhedsartikler_koblet_check
  check (koblet is null or koblet in ('auto', 'manuel', 'egen', 'afvist', 'doegn'));

-- Afvis / spring over (koblet = 'afvist') – allerede i produktion; genindlæses her for repoet.
create or replace function nyhed_afvis(artikel bigint) returns void
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler;
begin
  if not er_kontor() then raise exception 'Kun kontoret'; end if;
  select * into a from nyhedsartikler where id = artikel;
  if a.id is null then raise exception 'Nyheden findes ikke'; end if;
  if a.haendelse_id is not null then
    update haendelser set nyheder = coalesce((
      select jsonb_agg(x) from jsonb_array_elements(coalesce(nyheder, '[]'::jsonb)) x
       where x->>'url' is distinct from a.url), '[]'::jsonb)
     where id = a.haendelse_id;
    insert into logbog (bruger, haendelse_id, handling)
      values (auth.uid(), a.haendelse_id, 'afviste nyhed: ' || left(a.titel, 80));
  end if;
  update nyhedsartikler set haendelse_id = null, koblet = 'afvist', koblet_af = auth.uid(), koblet_point = null
   where id = artikel;
end $$;

-- Kun på døgnrapporten: offentlig, allerede afsluttet hændelse (ingen aktiv opgave i Marken)
create or replace function nyhed_til_doegn(artikel bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare a nyhedsartikler; hid uuid; adr text; brød text;
begin
  if not er_kontor() then raise exception 'Kun kontoret'; end if;
  select * into a from nyhedsartikler where id = artikel;
  if a.id is null then raise exception 'Nyheden findes ikke'; end if;
  if a.haendelse_id is not null then
    update haendelser set offentlig = true where id = a.haendelse_id;
    update nyhedsartikler set koblet = 'doegn', koblet_af = auth.uid() where id = artikel;
    return a.haendelse_id;
  end if;
  adr := nullif(trim(coalesce(a.sted, '')), '');
  brød := trim(both E'\n' from
    coalesce(a.resume, '') ||
    case when coalesce(a.resume, '') <> '' then E'\n\n' else '' end ||
    'Læs mere: ' || a.url);
  insert into haendelser (kilde, titel, tekst, adresse, kategori, url, app, cirka, status, offentlig, afsluttet_tid, offentlig_titel)
    values ('nyhed', left(a.titel, 200), brød, adr,
            coalesce(nullif(a.kategori, ''), 'Andet'), a.url, a.kilde, true, 'afsluttet', true, now(),
            left(a.titel, 80))
    returning id into hid;
  perform nyhed_kobl(artikel, hid);
  update nyhedsartikler set koblet = 'doegn', koblet_af = auth.uid() where id = artikel;
  insert into logbog (bruger, haendelse_id, handling)
    values (auth.uid(), hid, 'lagde nyhed på døgnrapporten (' || a.kilde || ')');
  return hid;
end $$;

revoke execute on function nyhed_afvis(bigint), nyhed_til_doegn(bigint) from public, anon;
grant execute on function nyhed_afvis(bigint), nyhed_til_doegn(bigint), nyhed_egen_haendelse(bigint) to authenticated;
