-- Fotovagt: Vejdirektoratets Datex II-feed 1206 (uheld på statsveje og Storebælt).
-- Kør EFTER opsaetning.sql og sikkerhed.sql, og efter at funktionen "vejdirektoratet" er lagt op.
-- Uret kalder funktionen ét minut ad gangen. Et fejlende kald lukker ingen hændelser.

create table if not exists public.vd_status (
  id int primary key default 1 check (id = 1),
  sidst_ok timestamptz,
  sidst_antal int,
  lavt_siden timestamptz,
  fejl text
);
alter table public.vd_status add column if not exists sidst_antal int;
-- Hvornår antallet i filen faldt til under halvdelen. Uden kolonnen lukkes intet efter et fald.
alter table public.vd_status add column if not exists lavt_siden timestamptz;
insert into public.vd_status (id) values (1) on conflict do nothing;
alter table public.vd_status enable row level security;

create table if not exists public.vd_uheld (
  situation_id text primary key,
  haendelse_id uuid references public.haendelser (id) on delete set null,
  set_sidst timestamptz not null default now(),
  lukket_tid timestamptz
);
create index if not exists vd_uheld_aabne on public.vd_uheld (situation_id) where lukket_tid is null;
alter table public.vd_uheld enable row level security;

select cron.unschedule(jobname) from cron.job where jobname = 'fotovagt-datex';
select cron.schedule('fotovagt-datex', '* * * * *', $$
  select net.http_post(
    url := 'https://uhhfqojbbslfcivykcxx.supabase.co/functions/v1/vejdirektoratet',
    body := '{"hent": true}'::jsonb,
    headers := intern_headers(),
    timeout_milliseconds := 30000
  );
$$);
