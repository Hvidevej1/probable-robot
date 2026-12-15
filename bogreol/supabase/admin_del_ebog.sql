-- Admin deler e-bog-fil med valgte brugere (samme sti, ingen kopi).
-- Kører som security definer, så RLS ikke stopper mellemliggende trin.
-- Kan køres igen.

create or replace function public.admin_del_ebog(p_bog uuid, p_brugere uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid := auth.uid();
  v_kilde record;
  v_bog record;
  v_onsket uuid[];
  v_uid uuid;
  v_til uuid;
  v_har uuid;
  v_tilfoejet int := 0;
  v_beholdt int := 0;
  v_fjernet int := 0;
  v_norm_titel text;
  v_forf0 text;
begin
  if v_admin is null or not public.er_admin() then
    raise exception 'Kun admin kan dele e-bøger.' using errcode = '42501';
  end if;

  select e.bog_id, e.sti, e.format, e.filnavn, e.stoerrelse, e.ejer
    into v_kilde
  from eboeger e where e.bog_id = p_bog;
  if not found then
    raise exception 'Bogen har ingen e-bog.';
  end if;
  if v_kilde.ejer <> v_admin then
    raise exception 'Du kan kun dele e-bøger fra din egen reol.';
  end if;

  select b.id, b.titel, b.undertitel, b.forfattere, b.isbn, b.cover, b.forlag,
         b.udgivet, b.beskrivelse, b.sprog, b.serie, b.serie_nr, b.originaltitel
    into v_bog
  from boeger b where b.id = p_bog and b.ejer = v_admin;
  if not found then
    raise exception 'Bogen blev ikke fundet.';
  end if;

  select coalesce(array_agg(distinct u), array[]::uuid[])
    into v_onsket
  from unnest(coalesce(p_brugere, array[]::uuid[])) as u
  where u is not null and u <> v_admin
    and exists (select 1 from profiles p where p.id = u);

  for v_har in
    select e.ejer from eboeger e where e.sti = v_kilde.sti and e.ejer <> v_admin
  loop
    if v_har = any(v_onsket) then
      continue;
    end if;
    delete from eboeger e using boeger b
      where e.bog_id = b.id and e.ejer = v_har and e.sti = v_kilde.sti;
    v_fjernet := v_fjernet + 1;
  end loop;

  v_norm_titel := lower(trim(both from regexp_replace(
    translate(v_bog.titel, 'ÁÀÂÄÃÅáàâäãåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÖÕØóòôöõøÚÙÛÜúùûüÝýÿÇçÑñ',
              'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOOooooooUUUUuuuuYyyCcNn'),
    '[^a-z0-9æøå]+', ' ', 'g')));
  v_forf0 := lower(trim(both from coalesce(v_bog.forfattere[1], '')));

  foreach v_uid in array v_onsket loop
    if exists (select 1 from eboeger e where e.sti = v_kilde.sti and e.ejer = v_uid) then
      v_beholdt := v_beholdt + 1;
      continue;
    end if;

    select b.id into v_til
    from boeger b
    where b.ejer = v_uid
      and (
        (v_bog.isbn is not null and b.isbn = v_bog.isbn)
        or (
          lower(trim(both from regexp_replace(
            translate(b.titel, 'ÁÀÂÄÃÅáàâäãåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÖÕØóòôöõøÚÙÛÜúùûüÝýÿÇçÑñ',
                      'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOOooooooUUUUuuuuYyyCcNn'),
            '[^a-z0-9æøå]+', ' ', 'g'))) = v_norm_titel
          and (
            v_forf0 = ''
            or exists (
              select 1 from unnest(b.forfattere) f
              where lower(f) like '%' || v_forf0 || '%'
                 or v_forf0 like '%' || lower(f) || '%'
            )
          )
        )
      )
    order by case when v_bog.isbn is not null and b.isbn = v_bog.isbn then 0 else 1 end
    limit 1;

    if v_til is null then
      insert into boeger (
        ejer, titel, undertitel, forfattere, isbn, cover, forlag, udgivet,
        beskrivelse, sprog, serie, serie_nr, originaltitel, format, hylde, laesestatus, kilde
      ) values (
        v_uid, v_bog.titel, v_bog.undertitel, coalesce(v_bog.forfattere, array[]::text[]),
        v_bog.isbn, v_bog.cover, v_bog.forlag, v_bog.udgivet, v_bog.beskrivelse, v_bog.sprog,
        v_bog.serie, v_bog.serie_nr, v_bog.originaltitel, 'E-bog', 'reol', 'ulaest', 'Delt e-bog'
      ) returning id into v_til;
    end if;

    insert into eboeger (bog_id, ejer, sti, format, filnavn, stoerrelse, position, procent, opdateret)
    values (v_til, v_uid, v_kilde.sti, v_kilde.format, v_kilde.filnavn, v_kilde.stoerrelse, null, null, now())
    on conflict (bog_id) do update set
      ejer = excluded.ejer,
      sti = excluded.sti,
      format = excluded.format,
      filnavn = excluded.filnavn,
      stoerrelse = excluded.stoerrelse,
      position = null,
      procent = null,
      opdateret = now();

    v_tilfoejet := v_tilfoejet + 1;
  end loop;

  return jsonb_build_object(
    'tilfoejet', v_tilfoejet,
    'beholdt', v_beholdt,
    'fjernet', v_fjernet
  );
end;
$$;

revoke all on function public.admin_del_ebog(uuid, uuid[]) from public, anon;
grant execute on function public.admin_del_ebog(uuid, uuid[]) to authenticated;
