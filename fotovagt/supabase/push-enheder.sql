-- Fotovagt 15.54: oversigt over de enheder (computere/telefoner), der får push, og mulighed for at fjerne dem.
-- Log ud fjerner nu også denne enheds push (før blev en computer ved med at få beskeder efter log ud).
alter table push_subscriptions add column if not exists enhed text;            -- fx "Chrome på Windows"
alter table push_subscriptions add column if not exists fornyet timestamptz;   -- sidst appen fornyede abonnementet

create or replace function gem_push(ep text, nøgle text, hemmelig text, enhed text) returns void
language sql security definer set search_path = public as $$
  insert into push_subscriptions (endpoint, p256dh, auth, user_id, enhed, fornyet) values (ep, nøgle, hemmelig, auth.uid(), left(enhed, 80), now())
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, fornyet = now(),
    enhed = coalesce(excluded.enhed, push_subscriptions.enhed),
    created = case when push_subscriptions.user_id = auth.uid() then push_subscriptions.created else now() end,
    user_id = auth.uid();
$$;
-- Ældre app-versioner kalder uden enhed
create or replace function gem_push(ep text, nøgle text, hemmelig text) returns void
language sql security definer set search_path = public as $$ select gem_push(ep, nøgle, hemmelig, null::text) $$;

-- Mine enheder: id = sha256 af adressen (adressen selv sendes ikke tilbage)
create or replace function mine_push() returns table (id text, tjeneste text, enhed text, oprettet timestamptz, fornyet timestamptz)
language sql stable security definer set search_path = public as $$
  select encode(sha256(convert_to(endpoint, 'UTF8')), 'hex'), substring(endpoint from '^https://([^/]+)'), enhed, created, fornyet
    from push_subscriptions where user_id = auth.uid() order by created;
$$;
create or replace function fjern_push(id text) returns void
language sql security definer set search_path = public as $$
  delete from push_subscriptions where user_id = auth.uid() and encode(sha256(convert_to(endpoint, 'UTF8')), 'hex') = fjern_push.id;
$$;
revoke execute on function gem_push(text, text, text, text), gem_push(text, text, text), mine_push(), fjern_push(text) from public, anon;
grant execute on function gem_push(text, text, text, text), gem_push(text, text, text), mine_push(), fjern_push(text) to authenticated;
