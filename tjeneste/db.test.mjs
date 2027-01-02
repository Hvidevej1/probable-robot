// Integrationstest mod en rigtig Postgres. Databasen skal have "test" i navnet, for skemaerne nulstilles.
// Kør: TEST_DATABASE_URL=postgres://…/medicin_test node tjeneste/db.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import pg from "pg";
import webpush from "web-push";
import { createApp, sekunderTilbage } from "./server.mjs";

const aegteSend = webpush.sendNotification;

const url = process.env.TEST_DATABASE_URL || "";
if (!url || !/test/i.test(new URL(url).pathname)) throw new Error("TEST_DATABASE_URL skal pege på en testdatabase");
const pool = new pg.Pool({ connectionString: url, max: 5 });
process.env.TRUST_PROXY = "1";
process.env.TRUSTED_PROXIES = "10.0.0.2";

await pool.query(`
  drop schema if exists app, auth, extensions cascade;
  drop table if exists public.members, public.fuldmagt, public.push_subscriptions, public.paamindelser cascade;
  create schema auth; create schema extensions;
  create extension if not exists pgcrypto schema extensions;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, encrypted_password text, raw_user_meta_data jsonb, updated_at timestamptz);
  create table public.members (email text);
  create table public.fuldmagt (owner uuid, grantee uuid);
  insert into auth.users (email, encrypted_password) values ('a@b.dk', extensions.crypt('gammel-kode-1', extensions.gen_salt('bf', 6)));
  insert into public.members values ('a@b.dk');`);
const app = createApp(pool, "0123456789abcdef0123456789abcdef");
await app.setup();

async function call(path, body, { ip = "1.1.1.1", peer = "10.0.0.2", sid = "", method = "POST" } = {}) {
  const res = { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(value) { this.body = value; } };
  await app.handler({
    method, url: path,
    headers: { host: "x.dk", origin: "https://x.dk", "content-type": "application/json", "x-forwarded-proto": "https", "x-forwarded-for": ip, cookie: sid ? `sid=${sid}` : "" },
    socket: { remoteAddress: peer },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body || {})); },
  }, res);
  return { status: res.status, sid: /^sid=([^;]*)/.exec(res.headers["set-cookie"] || "")?.[1] || "" };
}
const login = (password, opts) => call("/api/login", { email: "a@b.dk", password }, opts);
const count = (list, status) => list.filter((r) => r.status === status).length;

// 60 samtidige forkerte forsøg: højst 8 må blive prøvet.
let many = await Promise.all(Array.from({ length: 60 }, () => login("forkert")));
assert.equal(count(many, 401), 8);
assert.equal(count(many, 429), 52);
assert.equal((await login("gammel-kode-1")).status, 429, "spærret, også med rigtig kode");
const { rows: [lock] } = await pool.query("select max(until) as u from app.login_failures");
await login("forkert");
assert.deepEqual((await pool.query("select max(until) as u from app.login_failures")).rows[0].u, lock.u, "afviste kald forlænger ikke spærringen");
// En anden adresse, der udgiver sig for at være proxy, kan ikke logge ind eller skifte IP.
assert.equal((await login("gammel-kode-1", { ip: "7.7.7.7", peer: "10.0.0.3" })).status, 400);
assert.equal((await call("/api/login", { email: "a@b.dk", password: ["gammel-kode-1"] }, { ip: "3.3.3.3" })).status, 401);

const one = await login("gammel-kode-1", { ip: "2.2.2.2" });
const two = await login("gammel-kode-1", { ip: "2.2.2.2" });
assert.equal(one.status, 200); assert.equal(two.status, 200);
const opts = { ip: "2.2.2.2", sid: one.sid };
many = await Promise.all(Array.from({ length: 30 }, () => call("/api/password", { current_password: "forkert", password: "ny-kode-1234" }, opts)));
assert.equal(count(many, 403), 8);
await pool.query("update app.login_failures set until = now() - interval '1 second'");
await app.jobs();
assert.equal((await pool.query("select count(*)::int as n from app.login_failures")).rows[0].n, 0, "udløbne ryddes");

const changed = await call("/api/password", { current_password: "gammel-kode-1", password: "ny-kode-1234" }, opts);
assert.equal(changed.status, 200);
assert.notEqual(changed.sid, one.sid);
const me = (sid) => call("/api/me", null, { sid, method: "GET" });
assert.equal((await me(changed.sid)).status, 200);
assert.equal((await me(one.sid)).status, 401);
assert.equal((await me(two.sid)).status, 401);
assert.equal((await login("gammel-kode-1", { ip: "4.4.4.4" })).status, 401);
assert.equal((await login("ny-kode-1234", { ip: "4.4.4.4" })).status, 200);
// En påmindelse sendes én gang om dagen, også dagen efter (sendt gemmes med mikrosekunder).
const sql = fs.readFileSync(new URL("../supabase/paamindelser-medicin.sql", import.meta.url), "utf8");
const start = sql.indexOf("create function paamindelser_nu");
await pool.query(`
  create table public.push_subscriptions (endpoint text primary key, p256dh text, auth text, email text, user_id uuid);
  create table public.paamindelser (id uuid primary key default gen_random_uuid(), user_id uuid, slags text default 'medicin', tekst text, tid time,
    start_dato date, hver int default 1, aktiv boolean default true, sendt timestamptz, med_ids text[] default '{}', produkt_ids text[] default '{}');
  ${sql.slice(start, sql.indexOf("$$;", start) + 3)}
  insert into public.push_subscriptions select 'https://fcm.googleapis.com/test', '${"A".repeat(87)}', '${"A".repeat(22)}', email, id from auth.users;
  -- Tidspunktet er altid mindst et minut gammelt i dag, medmindre testen køres i døgnets første minut.
  insert into public.paamindelser (user_id, tid, start_dato)
    select id, greatest((now() at time zone 'Europe/Copenhagen')::time - interval '1 minute', time '00:00'), (now() at time zone 'Europe/Copenhagen')::date - 10 from auth.users;`);
const keys = webpush.generateVAPIDKeys(); // engangsnøgler kun til testen
Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:a@b.dk" });
let pushed = 0;
webpush.sendNotification = async () => { pushed++; };
for (let day = 1; day <= 3; day++) {
  await pool.query("update public.paamindelser set sendt = date_trunc('milliseconds', sendt) - interval '1 day' + interval '123 microseconds'");
  await app.jobs();
  await app.jobs();
  assert.equal(pushed, day, `dag ${day}: præcis én påmindelse`);
}

async function nyPaamindelse() {
  await pool.query("delete from app.push_levering");
  await pool.query("delete from public.push_subscriptions");
  await pool.query("delete from public.paamindelser");
  await pool.query(`insert into public.push_subscriptions select 'https://fcm.googleapis.com/test', '${"A".repeat(87)}', '${"A".repeat(22)}', email, id from auth.users`);
  await pool.query(`insert into public.paamindelser (user_id, tid, start_dato)
    select id, greatest((now() at time zone 'Europe/Copenhagen')::time - interval '1 minute', time '00:00'), (now() at time zone 'Europe/Copenhagen')::date - 10 from auth.users`);
}

function fejl(status) {
  return Object.assign(new Error("nej"), { statusCode: status });
}

// Næste forsøg må først ske efter 6 minutter, så de 5 forsøg fordeles over vinduet.
async function klarTilIgen() {
  await pool.query(`update app.push_levering set aendret = now() - interval '7 minutes'
    where status in ('igen', 'klar', 'sender')`);
}

// 500 og derefter ok giver én besked. Næste kørsel sender ikke igen.
await nyPaamindelse();
let kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) throw fejl(500);
};
await app.jobs();
await app.jobs();
assert.equal(kald.length, 1, "andet forsøg venter, til der er gået 6 minutter");
await klarTilIgen();
await app.jobs();
await app.jobs();
assert.equal(kald.length, 2, "første forsøg fejler, andet lykkes");

// To telefoner: kun den, der fejlede, prøves igen.
await nyPaamindelse();
await pool.query(`insert into public.push_subscriptions select 'https://fcm.googleapis.com/anden', '${"A".repeat(87)}', '${"A".repeat(22)}', email, id from auth.users`);
kald = [];
const fejlet = new Set();
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (sub.endpoint.endsWith("/anden") && !fejlet.has(sub.endpoint)) {
    fejlet.add(sub.endpoint);
    throw fejl(503);
  }
};
await app.jobs();
await klarTilIgen();
await app.jobs();
assert.equal(kald.filter((e) => e.endsWith("/test")).length, 1, "den telefon, der fik beskeden, får den ikke igen");
assert.equal(kald.filter((e) => e.endsWith("/anden")).length, 2, "kun den fejlede telefon prøves igen");

// 410 sletter abonnementet og prøver ikke igen.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); throw fejl(410); };
await app.jobs();
await app.jobs();
assert.equal(kald.length, 1);
assert.equal((await pool.query("select count(*)::int as n from public.push_subscriptions")).rows[0].n, 0);

// Andre 4xx prøves ikke igen.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); throw fejl(403); };
await app.jobs();
await app.jobs();
assert.equal(kald.length, 1);
assert.equal((await pool.query("select count(*)::int as n from public.push_subscriptions")).rows[0].n, 1);

// Stop efter 5 forsøg.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); throw fejl(500); };
const fejlLog = [];
const origError = console.error;
console.error = (...args) => { fejlLog.push(args.map(String).join(" ")); };
try {
  await app.jobs();
  assert.equal(fejlLog.filter((line) => line === "push 500").length, 0, "midlertidig fejl logges ikke");
  for (let n = 0; n < 6; n++) {
    await klarTilIgen();
    await app.jobs();
  }
} finally {
  console.error = origError;
}
assert.equal(kald.length, 5, "højst 5 forsøg");
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "stop", "femte forsøg gemmes som stop");
assert.equal(fejlLog.filter((line) => line === "push 500").length, 1, "kun opgivelsen logges, og kun koden");
assert.ok(fejlLog.every((line) => !line.includes("fcm.googleapis.com")), "loggen indeholder ikke endpoint");

// To kørsler samtidig giver én besked.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await Promise.all([app.jobs(), app.jobs()]);
assert.equal(kald.length, 1, "samtidige kørsler sender ikke dobbelt");

// Dag 2 sendes stadig.
await pool.query("update public.paamindelser set sendt = date_trunc('milliseconds', sendt) - interval '1 day' + interval '123 microseconds'");
await app.jobs();
assert.equal(kald.length, 2, "dag 2 sendes stadig");

async function medFejl(match, fn) {
  const origQuery = pool.query.bind(pool);
  const origConnect = pool.connect.bind(pool);
  let brugt = false;
  const ramt = (sql) => {
    if (brugt || !match.test(String(sql))) return false;
    brugt = true;
    return true;
  };
  pool.connect = (cb) => {
    const run = async () => {
      const client = await origConnect();
      const query = client.query.bind(client);
      client.query = (sql, params, done) => {
        const fail = ramt(sql);
        if (typeof done === "function") {
          if (fail) {
            done(Object.assign(new Error("db"), { code: "XX000" }));
            return;
          }
          return query(sql, params, done);
        }
        if (fail) return Promise.reject(Object.assign(new Error("db"), { code: "XX000" }));
        return query(sql, params);
      };
      return client;
    };
    if (typeof cb === "function") {
      run().then((client) => cb(null, client, (err) => client.release(err)), (error) => cb(error));
      return;
    }
    return run();
  };
  try {
    await fn();
  } finally {
    pool.query = origQuery;
    pool.connect = origConnect;
  }
}

async function udenforVindue() {
  // Luk vinduet for den tid, beskeden blev taget for. En tidligere tid alene må ikke stoppe et nyt forsøg.
  await pool.query(`update public.paamindelser set tid = case
    when (now() at time zone 'Europe/Copenhagen')::time >= time '00:40'
      then ((now() at time zone 'Europe/Copenhagen')::time - interval '40 minutes')
    else ((now() at time zone 'Europe/Copenhagen')::time + interval '2 hours') end`);
  await pool.query(`update app.paamindelse_sendt s set tid = p.tid
    from public.paamindelser p where p.id = s.paamindelse_id`);
}

// Slået fra mellem forsøg: ingen ny besked, før den slås til igen.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) throw fejl(500);
};
await app.jobs();
await pool.query("update public.paamindelser set aktiv = false");
await klarTilIgen();
await app.jobs();
assert.equal(kald.length, 1, "slået fra sender ikke igen");
await pool.query("update public.paamindelser set aktiv = true");
await app.jobs();
assert.equal(kald.length, 2, "slået til igen prøver den fejlede telefon");

// Startdato flyttet, så i dag ikke er en påmindelsesdag.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) throw fejl(500);
};
await app.jobs();
await pool.query("update public.paamindelser set start_dato = (now() at time zone 'Europe/Copenhagen')::date + 1");
await klarTilIgen();
await app.jobs();
assert.equal(kald.length, 1, "flyttet startdato sender ikke igen");

// hver ændret, så i dag ikke passer.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) throw fejl(500);
};
await app.jobs();
await pool.query("update public.paamindelser set start_dato = (now() at time zone 'Europe/Copenhagen')::date - 1, hver = 2");
await klarTilIgen();
await app.jobs();
assert.equal(kald.length, 1, "hver der ikke passer sender ikke igen");

// Databasefejl ved markering, telefonopslag og registrering ruller tilbage. Næste kørsel sender én gang.
for (const [navn, match] of [
  ["markering", /update public\.paamindelser set sendt/],
  ["telefoner", /from public\.push_subscriptions where user_id/],
  ["registrering", /insert into app\.push_levering/],
]) {
  await nyPaamindelse();
  kald = [];
  webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
  await medFejl(match, () => app.jobs());
  assert.equal(kald.length, 0, `${navn}: intet sendt efter fejlen`);
  assert.equal((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, null, `${navn}: påmindelsen er ikke markeret`);
  await app.jobs();
  assert.equal(kald.length, 1, `${navn}: næste kørsel sender`);
}

// Fejl i gentagelsen stopper ikke en ny påmindelse.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) throw fejl(500);
};
await app.jobs();
await pool.query(`insert into public.paamindelser (user_id, tid, start_dato)
  select id, greatest((now() at time zone 'Europe/Copenhagen')::time - interval '1 minute', time '00:00'), (now() at time zone 'Europe/Copenhagen')::date - 10 from auth.users`);
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await klarTilIgen();
await medFejl(/select l\.paamindelse_id/, () => app.jobs());
assert.equal(kald.length, 2, "ny påmindelse sendes, selv om gentagelsen fejler");

// Fejl på én påmindelse stopper ikke den næste.
await nyPaamindelse();
await pool.query(`insert into public.paamindelser (user_id, tid, start_dato, tekst)
  select id, greatest((now() at time zone 'Europe/Copenhagen')::time - interval '1 minute', time '00:00'), (now() at time zone 'Europe/Copenhagen')::date - 10, 'anden' from auth.users`);
const fejlId = (await pool.query("select id from public.paamindelser order by id limit 1")).rows[0].id;
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
const origConnect = pool.connect.bind(pool);
let fejletEn = false;
pool.connect = (cb) => {
  const run = async () => {
    const client = await origConnect();
    const query = client.query.bind(client);
    client.query = (sql, params, done) => {
      const fail = !fejletEn && /update public\.paamindelser set sendt/.test(String(sql)) && params && params[0] === fejlId;
      if (fail) fejletEn = true;
      const error = Object.assign(new Error("db"), { code: "XX000" });
      if (typeof done === "function") {
        if (fail) {
          done(error);
          return;
        }
        return query(sql, params, done);
      }
      if (fail) return Promise.reject(error);
      return query(sql, params);
    };
    return client;
  };
  if (typeof cb === "function") {
    run().then((client) => cb(null, client, (err) => client.release(err)), (error) => cb(error));
    return;
  }
  return run();
};
try {
  await app.jobs();
} finally {
  pool.connect = origConnect;
}
assert.equal(kald.length, 1, "den anden påmindelse sendes, selv om den første fejler");
await app.jobs();
assert.equal(kald.length, 2, "den fejlede påmindelse sendes i næste kørsel");

// Genstart under afsendelse: frisk sender røres ikke, gammel sender prøves igen.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await pool.query(`update public.paamindelser set sendt = now()`);
await pool.query(`insert into app.push_levering (paamindelse_id, endpoint, sendt, forsoeg, status, aendret)
  select p.id, s.endpoint, p.sendt, 1, 'sender', now()
  from public.paamindelser p, public.push_subscriptions s`);
await app.jobs();
assert.equal(kald.length, 0, "sender der lige er sat, prøves ikke med det samme");
await pool.query(`update app.push_levering set aendret = now() - interval '3 minutes'`);
await app.jobs();
assert.equal(kald.length, 0, "sender efter 3 minutter prøves ikke endnu");
await pool.query(`update app.push_levering set aendret = now() - interval '7 minutes'`);
await app.jobs();
assert.equal(kald.length, 1, "sender efter genstart prøves igen efter 6 minutter");
await app.jobs();
assert.equal(kald.length, 1, "lykket genforsøg sendes ikke igen");

// Telefon der aldrig blev taget, sendes ved næste kørsel. Den skal ikke vente 6 minutter.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await pool.query(`update public.paamindelser set sendt = now()`);
await pool.query(`insert into app.push_levering (paamindelse_id, endpoint, sendt, forsoeg, status, aendret)
  select p.id, s.endpoint, p.sendt, 0, 'klar', now()
  from public.paamindelser p, public.push_subscriptions s`);
await Promise.all([app.jobs(), app.jobs()]);
assert.equal(kald.length, 1, "klar telefon sendes med det samme og kun én gang");
await app.jobs();
assert.equal(kald.length, 1, "sendt klar-telefon sendes ikke igen");

// Timeout og 429 prøves igen.
for (const lav of [
  () => Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }),
  () => fejl(429),
]) {
  await nyPaamindelse();
  kald = [];
  webpush.sendNotification = async (sub) => {
    kald.push(sub.endpoint);
    if (kald.length === 1) throw lav();
  };
  await app.jobs();
  await klarTilIgen();
  await app.jobs();
  assert.equal(kald.length, 2, "midlertidig fejl prøves igen");
}

// To samtidige gentagelser sender én gang.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) throw fejl(500);
};
await app.jobs();
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await klarTilIgen();
await Promise.all([app.jobs(), app.jobs()]);
assert.equal(kald.length, 2, "samtidige gentagelser sender ikke dobbelt");

// Udløbet vindue sender ikke igen.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) throw fejl(500);
};
await app.jobs();
await udenforVindue();
await klarTilIgen();
await app.jobs();
assert.equal(kald.length, 1, "udløbet vindue prøver ikke igen");
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "stop");

// Oprydning sletter kun i push_levering.
await nyPaamindelse();
webpush.sendNotification = async () => {};
await app.jobs();
await pool.query(`insert into app.push_levering (paamindelse_id, endpoint, sendt, forsoeg, status)
  select p.id, s.endpoint, now() - interval '8 days', 1, 'ok' from public.paamindelser p, public.push_subscriptions s`);
await pool.query(`insert into app.push_levering (paamindelse_id, endpoint, sendt, forsoeg, status)
  select id, 'https://fcm.googleapis.com/væk', now(), 1, 'ok' from public.paamindelser`);
await pool.query(`insert into app.push_levering (paamindelse_id, endpoint, sendt, forsoeg, status)
  values ('11111111-1111-1111-1111-111111111111', 'https://fcm.googleapis.com/test', now(), 1, 'ok')`);
const foerTelefoner = (await pool.query("select count(*)::int as n from public.push_subscriptions")).rows[0].n;
const foerPaamindelser = (await pool.query("select count(*)::int as n from public.paamindelser")).rows[0].n;
await app.jobs();
assert.equal((await pool.query("select count(*)::int as n from app.push_levering where sendt < now() - interval '7 days' or endpoint like '%væk' or paamindelse_id = '11111111-1111-1111-1111-111111111111'")).rows[0].n, 0, "gamle og forældreløse rækker ryddes");
assert.equal((await pool.query("select count(*)::int as n from public.push_subscriptions")).rows[0].n, foerTelefoner, "telefoner slettes ikke");
assert.equal((await pool.query("select count(*)::int as n from public.paamindelser")).rows[0].n, foerPaamindelser, "påmindelser slettes ikke");
assert.equal((await pool.query("select count(*)::int as n from app.push_levering")).rows[0].n, 1, "den aktuelle række bliver");

// TTL er højst resten af de 30 minutter. En påmindelse efter 23:30 må ikke få TTL 0 før vinduet lukker.
assert.equal(sekunderTilbage("23:50:00", "23:45:00"), 25 * 60, "resten løber ikke over ved midnat");
assert.equal(sekunderTilbage("00:05:00", "23:50:00"), 0, "vinduet følger samme døgn som paamindelser_nu");
await nyPaamindelse();
let ttl = null;
let restVedSend = null;
webpush.sendNotification = async (_sub, _payload, options) => {
  ttl = options && options.TTL;
  const nu = (await pool.query(`select (now() at time zone 'Europe/Copenhagen')::time as nu, tid from public.paamindelser`)).rows[0];
  restVedSend = sekunderTilbage(nu.nu, nu.tid);
};
await app.jobs();
assert.equal(typeof ttl, "number", "TTL er sat");
assert.ok(ttl >= 0 && ttl <= restVedSend && ttl <= 30 * 60, "TTL er højst resten af vinduet");

// Samme tag hele dagen, nyt tag næste dag, og påmindelser giver ikke lyd igen ved gentagelse.
await nyPaamindelse();
const tags = [];
webpush.sendNotification = async (_sub, payload) => {
  tags.push(JSON.parse(payload).tag);
  if (tags.length === 1) throw fejl(500);
};
await app.jobs();
await klarTilIgen();
await app.jobs();
const foersteSend = (await pool.query("select id, sendt, to_char((sendt at time zone 'Europe/Copenhagen'), 'YYYY-MM-DD') as dag from public.paamindelser")).rows[0];
const paamindelseId = foersteSend.id;
const dag = foersteSend.dag;
assert.equal(tags.length, 2);
assert.equal(tags[0], `paamindelse-${paamindelseId}-${dag}-${new Date(foersteSend.sendt).getTime()}`, "tag indeholder afsendelsesdatoen");
assert.equal(tags[1], tags[0], "gentagelse samme dag bruger samme tag");
await pool.query("update public.paamindelser set sendt = date_trunc('milliseconds', sendt) - interval '1 day' + interval '123 microseconds'");
webpush.sendNotification = async (_sub, payload) => { tags.push(JSON.parse(payload).tag); };
await app.jobs();
assert.equal(tags.length, 3, "næste dag sendes stadig");
const naeste = (await pool.query("select sendt, to_char((sendt at time zone 'Europe/Copenhagen'), 'YYYY-MM-DD') as dag from public.paamindelser")).rows[0];
assert.equal(tags[2], `paamindelse-${paamindelseId}-${naeste.dag}-${new Date(naeste.sendt).getTime()}`, "ny afsendelse får dagens dato i tagget");
assert.match(tags[0], /-\d{4}-\d{2}-\d{2}-\d+$/, "tagget har afsendelsesdato og tidspunkt");
const sw = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");
assert.match(sw, /startsWith\('paamindelse-'\)/, "sw.js genkender påmindelser");
assert.match(sw, /renotify:\s*!paamindelse/, "påmindelser bruger renotify false");

// To kørsler må ikke sende til samme telefon, mens den første stadig sender.
await nyPaamindelse();
let startet = 0;
let slip;
const port = new Promise((resolve) => { slip = resolve; });
webpush.sendNotification = async () => {
  startet++;
  await port;
};
const foerste = app.jobs();
const ventet = Date.now() + 5000;
while (startet === 0 && Date.now() < ventet) await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(startet, 1, "første kørsel er i gang med at sende");
await app.jobs();
assert.equal(startet, 1, "anden kørsel sender ikke til samme telefon");
slip();
await foerste;
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "ok");

// Tabt forbindelse midt i transaktionen: processen lever, og næste kørsel sender.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
const killer = new pg.Client({ connectionString: url });
await killer.connect();
const origConnectDrab = pool.connect.bind(pool);
let draebt = false;
pool.connect = (cb) => {
  const run = async () => {
    const client = await origConnectDrab();
    const query = client.query.bind(client);
    client.query = (sql, params, done) => {
      const efter = async (err, res) => {
        if (!err && !draebt && String(sql).trim().toLowerCase() === "begin") {
          draebt = true;
          const pid = (await query("select pg_backend_pid() as pid")).rows[0].pid;
          await killer.query("select pg_terminate_backend($1)", [pid]);
        }
        if (typeof done === "function") done(err, res);
        return res;
      };
      if (typeof done === "function") {
        query(sql, params, (err, res) => { efter(err, res).catch((error) => done(error)); });
        return;
      }
      return query(sql, params).then((res) => efter(null, res), (err) => efter(err));
    };
    return client;
  };
  if (typeof cb === "function") {
    run().then((client) => cb(null, client, (err) => client.release(err)), (error) => cb(error));
    return;
  }
  return run();
};
try {
  await app.jobs();
} finally {
  pool.connect = origConnectDrab;
  await killer.end();
}
assert.equal(draebt, true, "forbindelsen blev afbrudt midt i transaktionen");
assert.equal(kald.length, 0, "intet sendt mens forbindelsen var væk");
assert.equal((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, null, "påmindelsen er ikke markeret");
assert.equal((await pool.query("select 1 as ok")).rows[0].ok, 1, "puljen virker efter den tabte forbindelse");
await app.jobs();
assert.equal(kald.length, 1, "næste kørsel sender påmindelsen");

// Sendt, men status kan ikke gemmes: beskeden kommer ikke igen efter 6 minutter.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
{
  const origQuery = pool.query.bind(pool);
  pool.query = (sql, params, done) => {
    const fail = /set forsoeg/.test(String(sql)) && params && params[4] === "ok";
    if (typeof done === "function") {
      if (fail) { done(Object.assign(new Error("db"), { code: "XX000" })); return; }
      return origQuery(sql, params, done);
    }
    if (fail) return Promise.reject(Object.assign(new Error("db"), { code: "XX000" }));
    return origQuery(sql, params);
  };
  try { await app.jobs(); } finally { pool.query = origQuery; }
}
assert.equal(kald.length, 1, "beskeden blev sendt");
await klarTilIgen();
await app.jobs();
assert.equal(kald.length, 1, "gemt fejl sender ikke igen");
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "ok", "status gemmes ved næste forsøg");

// Ugyldige nøgler er en fast fejl og prøves ikke igen.
await nyPaamindelse();
await pool.query("update public.push_subscriptions set p256dh = 'p', auth = 'a'");
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await app.jobs();
await klarTilIgen();
await app.jobs();
assert.equal(kald.length, 0, "ugyldige nøgler sendes ikke");
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "stop", "ugyldige nøgler stoppes");

// Et hængende kald stopper inden for den samlede grænse.
await nyPaamindelse();
kald = [];
webpush.sendNotification = (sub) => { kald.push(sub.endpoint); return new Promise(() => {}); };
{
  const start = Date.now();
  await app.jobs();
  assert.ok(Date.now() - start < 15000, "afsendelsen stopper");
}
assert.equal(kald.length, 1, "ét forsøg");
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "igen", "timeout prøves igen");
await klarTilIgen();
{
  const start = Date.now();
  await app.jobs();
  assert.ok(Date.now() - start < 15000, "gentagelsen venter ikke for evigt");
}
assert.equal(kald.length, 2, "hængende kald prøves igen");

// Lang liste holdes under 4.000 bytes og sluttes med "og N mere".
await nyPaamindelse();
await pool.query(`create table if not exists public.products (id text primary key, name text, strength text)`);
await pool.query("delete from public.products");
const produktIds = [];
for (let i = 0; i < 40; i++) {
  const id = "p" + i;
  produktIds.push(id);
  await pool.query("insert into public.products (id, name, strength) values ($1, $2, $3)", [id, "Medicin " + i + " " + "x".repeat(140), "10 mg"]);
}
await pool.query("update public.paamindelser set produkt_ids = $1", [produktIds]);
let nyttelast = "";
webpush.sendNotification = async (_sub, payload) => { nyttelast = payload; };
await app.jobs();
assert.ok(Buffer.byteLength(nyttelast) < 4000, "beskeden er under 4.000 bytes");
assert.ok(Buffer.byteLength(nyttelast) + 103 < 4000, "den krypterede besked er under 4.000 bytes");
assert.match(JSON.parse(nyttelast).body, /samt \d+ mere – se appen/, "listen er forkortet");

// Flyttes tiden senere samme dag efter afsendelse, kommer en besked på det nye tidspunkt.
await nyPaamindelse();
kald = [];
const flytTags = [];
webpush.sendNotification = async (sub, payload) => { kald.push(sub.endpoint); flytTags.push(JSON.parse(payload).tag); };
await app.jobs();
assert.equal(kald.length, 1, "første tidspunkt sender");
{
  const row = (await pool.query("select id, tid::text as tid, start_dato::text as start_dato from public.paamindelser")).rows[0];
  const nyTid = (await pool.query(`select to_char(greatest((now() at time zone 'Europe/Copenhagen')::time - interval '20 seconds', time '00:00'), 'HH24:MI:SS') as tid`)).rows[0].tid;
  const gemt = await call("/api/reminders", {
    id: row.id, tid: nyTid, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  assert.equal(gemt.status, 200, "nyt tidspunkt gemmes");
  assert.equal((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, null, "sendt nulstilles når den nye tid ligger senere");
}
await app.jobs();
assert.equal(kald.length, 2, "senere tidspunkt sender igen");
assert.notEqual(flytTags[1], flytTags[0], "nyt tidspunkt får et nyt mærke");

// Flyttes tiden tidligere samme dag efter afsendelse, sendes der ikke igen i dag.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await app.jobs();
assert.equal(kald.length, 1, "første tidspunkt sender");
{
  const row = (await pool.query("select id, start_dato::text as start_dato, sendt from public.paamindelser")).rows[0];
  const nyTid = (await pool.query(`select to_char(greatest((now() at time zone 'Europe/Copenhagen')::time - interval '2 minutes', time '00:00'), 'HH24:MI:SS') as tid`)).rows[0].tid;
  const gemt = await call("/api/reminders", {
    id: row.id, tid: nyTid, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  assert.equal(gemt.status, 200, "tidligere tidspunkt gemmes");
  assert.ok((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, "sendt bliver stående når tiden flyttes tidligere");
  assert.equal((await pool.query("select tid::text as tid from public.paamindelser")).rows[0].tid.slice(0, 8), nyTid, "den nye tid er gemt");
}
await app.jobs();
assert.equal(kald.length, 1, "tidligere tid sender ikke igen samme dag");

// Sendt for T, flyttet til en senere tid og derefter til en tid, der stadig ligger efter T, skal sende.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await app.jobs();
assert.equal(kald.length, 1, "første tidspunkt sender");
{
  const row = (await pool.query("select id, tid::text as tid, start_dato::text as start_dato from public.paamindelser")).rows[0];
  const senere = (await pool.query(`select to_char(greatest((now() at time zone 'Europe/Copenhagen')::time - interval '10 seconds', time '00:00'), 'HH24:MI:SS') as tid`)).rows[0].tid;
  const stadigSenereEndSendt = (await pool.query(`select to_char(greatest((now() at time zone 'Europe/Copenhagen')::time - interval '40 seconds', time '00:00'), 'HH24:MI:SS') as tid`)).rows[0].tid;
  assert.ok(stadigSenereEndSendt > row.tid.slice(0, 8), "den anden flytning ligger stadig efter den sendte tid");
  const gemtSenere = await call("/api/reminders", {
    id: row.id, tid: senere, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  assert.equal(gemtSenere.status, 200, "senere tidspunkt gemmes");
  assert.equal((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, null, "senere tid nulstiller sendt");
  const gemtIgen = await call("/api/reminders", {
    id: row.id, tid: stadigSenereEndSendt, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  assert.equal(gemtIgen.status, 200, "tid efter den sendte tid gemmes");
  assert.equal((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, null, "tid efter den sendte tid lader sendt være tom");
}
await app.jobs();
assert.equal(kald.length, 2, "tid efter den sendte tid sender, selv om den ligger før den senest gemte");

// Sendt for T, flyttet til T−10 og derefter T−5, sender ikke igen.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await app.jobs();
assert.equal(kald.length, 1, "første tidspunkt sender");
{
  const row = (await pool.query("select id, tid::text as tid, start_dato::text as start_dato from public.paamindelser")).rows[0];
  const minus10 = (await pool.query(`select to_char(greatest($1::time - interval '10 seconds', time '00:00'), 'HH24:MI:SS') as tid`, [row.tid])).rows[0].tid;
  const minus5 = (await pool.query(`select to_char(greatest($1::time - interval '5 seconds', time '00:00'), 'HH24:MI:SS') as tid`, [row.tid])).rows[0].tid;
  await call("/api/reminders", {
    id: row.id, tid: minus10, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  await call("/api/reminders", {
    id: row.id, tid: minus5, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  assert.ok((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, "T−5 efter T−10 sætter sendt igen");
}
await app.jobs();
assert.equal(kald.length, 1, "T−5 efter T−10 sender ikke igen");

// Uden telefon skrives ingen leveringsrække. En tidligere tid må alligevel ikke sende igen samme dag.
await nyPaamindelse();
await pool.query("delete from public.push_subscriptions");
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await app.jobs();
assert.ok((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, "påmindelsen tages også uden telefon");
{
  const row = (await pool.query("select id, tid::text as tid, start_dato::text as start_dato from public.paamindelser")).rows[0];
  const senere = (await pool.query(`select to_char(greatest((now() at time zone 'Europe/Copenhagen')::time - interval '20 seconds', time '00:00'), 'HH24:MI:SS') as tid`)).rows[0].tid;
  const tidligere = (await pool.query(`select to_char(greatest($1::time - interval '10 seconds', time '00:00'), 'HH24:MI:SS') as tid`, [row.tid])).rows[0].tid;
  await call("/api/reminders", {
    id: row.id, tid: senere, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  await call("/api/reminders", {
    id: row.id, tid: tidligere, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
}
await pool.query(`insert into public.push_subscriptions select 'https://fcm.googleapis.com/test', '${"A".repeat(87)}', '${"A".repeat(22)}', email, id from auth.users`);
await app.jobs();
assert.equal(kald.length, 0, "tidligere tid uden leveringsrække sender ikke igen samme dag");

// Slettes telefonen, ryddes leveringsrækken. En tidligere tid må alligevel ikke sende igen samme dag.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await app.jobs();
assert.equal(kald.length, 1, "første tidspunkt sender");
{
  const row = (await pool.query("select id, tid::text as tid, start_dato::text as start_dato from public.paamindelser")).rows[0];
  const senere = (await pool.query(`select to_char(greatest((now() at time zone 'Europe/Copenhagen')::time - interval '20 seconds', time '00:00'), 'HH24:MI:SS') as tid`)).rows[0].tid;
  const tidligere = (await pool.query(`select to_char(greatest($1::time - interval '10 seconds', time '00:00'), 'HH24:MI:SS') as tid`, [row.tid])).rows[0].tid;
  await call("/api/reminders", {
    id: row.id, tid: senere, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  await pool.query("delete from public.push_subscriptions");
  await app.jobs();
  assert.equal((await pool.query("select count(*)::int as n from app.push_levering")).rows[0].n, 0, "leveringsrækken er ryddet");
  await call("/api/reminders", {
    id: row.id, tid: tidligere, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
}
await pool.query(`insert into public.push_subscriptions select 'https://fcm.googleapis.com/test', '${"A".repeat(87)}', '${"A".repeat(22)}', email, id from auth.users`);
await app.jobs();
assert.equal(kald.length, 1, "tidligere tid efter ryddet levering sender ikke igen samme dag");

// Flyttes tiden mens afsendelsen kører, får de næste telefoner ikke den gamle besked.
await nyPaamindelse();
await pool.query(`insert into public.push_subscriptions select 'https://fcm.googleapis.com/anden', '${"A".repeat(87)}', '${"A".repeat(22)}', email, id from auth.users`);
kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) {
    await pool.query(`update public.paamindelser set tid = greatest((now() at time zone 'Europe/Copenhagen')::time - interval '2 minutes', time '00:00'), sendt = null`);
  }
};
await app.jobs();
assert.equal(kald.length, 1, "kun den første telefon får den gamle besked");
await app.jobs();
assert.equal(kald.length, 3, "det nye tidspunkt sender til begge telefoner");

// Flyttes tiden mellem opslag og markering, bliver påmindelsen ikke markeret som sendt.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
{
  const origQuery = pool.query.bind(pool);
  let flyttet = false;
  pool.query = async (sql, params) => {
    const res = await origQuery(sql, params);
    if (!flyttet && /paamindelser_nu/.test(String(sql))) {
      flyttet = true;
      await origQuery(`update public.paamindelser set tid = greatest((now() at time zone 'Europe/Copenhagen')::time - interval '2 minutes', time '00:00')`);
    }
    return res;
  };
  try { await app.jobs(); } finally { pool.query = origQuery; }
}
assert.equal(kald.length, 0, "flyttet tid sender ikke den gamle påmindelse");
assert.equal((await pool.query("select sendt from public.paamindelser")).rows[0].sendt, null, "flyttet tid markerer ikke sendt");
await app.jobs();
assert.equal(kald.length, 1, "det nye tidspunkt sender");

// Gem af nyt tidspunkt og stop af gammel afsendelse sker samlet.
await nyPaamindelse();
webpush.sendNotification = async () => {};
await app.jobs();
{
  const foer = (await pool.query("select tid::text as tid, sendt from public.paamindelser")).rows[0];
  const row = (await pool.query("select id, start_dato::text as start_dato from public.paamindelser")).rows[0];
  const nyTid = (await pool.query(`select to_char(greatest((now() at time zone 'Europe/Copenhagen')::time - interval '20 seconds', time '00:00'), 'HH24:MI:SS') as tid`)).rows[0].tid;
  await medFejl(/update app\.push_levering set status = 'stop'/, () => call("/api/reminders", {
    id: row.id, tid: nyTid, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid }));
  const efter = (await pool.query("select tid::text as tid, sendt from public.paamindelser")).rows[0];
  assert.equal(efter.tid, foer.tid, "fejlet stop ruller tidspunktet tilbage");
  assert.ok(efter.sendt, "fejlet stop ruller sendt tilbage");
}

// Tabt forbindelse mens påmindelsen gemmes: processen lever, og puljen virker bagefter.
{
  const foer = (await pool.query("select id, tid::text as tid, start_dato::text as start_dato, sendt from public.paamindelser")).rows[0];
  const killer = new pg.Client({ connectionString: url });
  await killer.connect();
  const origConnectGem = pool.connect.bind(pool);
  let draebtGem = false;
  pool.connect = (cb) => {
    const run = async () => {
      const client = await origConnectGem();
      const query = client.query.bind(client);
      client.query = (sql, params, done) => {
        const efter = async (err, res) => {
          if (!err && !draebtGem && String(sql).trim().toLowerCase() === "begin") {
            draebtGem = true;
            const pid = (await query("select pg_backend_pid() as pid")).rows[0].pid;
            await killer.query("select pg_terminate_backend($1)", [pid]);
          }
          if (typeof done === "function") done(err, res);
          return res;
        };
        if (typeof done === "function") {
          query(sql, params, (err, res) => { efter(err, res).catch((error) => done(error)); });
          return;
        }
        return query(sql, params).then((res) => efter(null, res), (err) => efter(err));
      };
      return client;
    };
    if (typeof cb === "function") {
      run().then((client) => cb(null, client, (err) => client.release(err)), (error) => cb(error));
      return;
    }
    return run();
  };
  let gemt;
  try {
    gemt = await call("/api/reminders", {
      id: foer.id, tid: "23:59", start_dato: foer.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
    }, { ip: "2.2.2.2", sid: changed.sid });
  } finally {
    pool.connect = origConnectGem;
    await killer.end();
  }
  assert.equal(draebtGem, true, "forbindelsen blev afbrudt mens påmindelsen blev gemt");
  assert.equal(gemt.status, 500, "gem fejler når forbindelsen er væk");
  assert.equal((await pool.query("select 1 as ok")).rows[0].ok, 1, "puljen virker efter gem med tabt forbindelse");
  const efter = (await pool.query("select tid::text as tid, sendt from public.paamindelser")).rows[0];
  assert.equal(efter.tid, foer.tid, "tabt forbindelse ændrer ikke tidspunktet");
}

// Afbrudt svar fra push-serveren, både 503 og 201, går gennem den ægte web-push.
{
  webpush.sendNotification = aegteSend;
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", "/tmp/push-key.pem", "-out", "/tmp/push-cert.pem", "-days", "1", "-nodes", "-subj", "/CN=fcm.googleapis.com"], { stdio: "ignore" });
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const p256dh = ecdh.getPublicKey().toString("base64url");
  const auth = crypto.randomBytes(16).toString("base64url");
  let svar = "afbryd-503";
  const set = [];
  const lokal = https.createServer({
    key: fs.readFileSync("/tmp/push-key.pem"),
    cert: fs.readFileSync("/tmp/push-cert.pem"),
  }, (req, res) => {
    set.push(svar);
    if (svar === "ok") {
      res.writeHead(201);
      res.end();
      return;
    }
    res.writeHead(svar === "afbryd-201" ? 201 : 503);
    res.write("halv");
    // Status skal nå frem, før forbindelsen lukkes. Ellers kan klienten ikke se kvitteringen.
    setImmediate(() => req.socket.destroy());
  });
  await new Promise((resolve) => lokal.listen(0, "127.0.0.1", resolve));
  const port = lokal.address().port;
  const origRequest = https.request.bind(https);
  https.request = (opts, cb) => {
    if (opts && opts.hostname === "fcm.googleapis.com") {
      opts = { ...opts, host: "127.0.0.1", hostname: "127.0.0.1", port, servername: "fcm.googleapis.com", rejectUnauthorized: false };
    }
    return origRequest(opts, cb);
  };
  try {
    for (const foerste of ["afbryd-503", "afbryd-201"]) {
      await nyPaamindelse();
      await pool.query("update public.push_subscriptions set p256dh = $1, auth = $2", [p256dh, auth]);
      svar = foerste;
      const start = Date.now();
      await app.jobs();
      assert.ok(Date.now() - start < 15000, `${foerste}: afsendelsen stopper`);
      if (foerste === "afbryd-201") {
        assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "ok", "afbryd-201: kvitteret besked sendes ikke igen");
        await klarTilIgen();
        svar = "ok";
        const foer = set.length;
        await app.jobs();
        assert.equal(set.length, foer, "afbryd-201: intet nyt kald efter kvittering");
        assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "ok", "afbryd-201: status bliver ok");
      } else {
        assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "igen", `${foerste}: afbrudt svar prøves igen`);
        await klarTilIgen();
        svar = "ok";
        await app.jobs();
        assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "ok", `${foerste}: næste forsøg kommer frem`);
      }
    }
    assert.ok(set.includes("afbryd-503") && set.includes("afbryd-201") && set.includes("ok"), "den lokale server fik kaldene");
  } finally {
    https.request = origRequest;
    await new Promise((resolve) => lokal.close(resolve));
  }
}

// Lang dosering klippes ikke uden markering.
await nyPaamindelse();
await pool.query(`create table if not exists public.meds (id text primary key, owner uuid, name text, strength text, dosering text)`);
await pool.query("delete from public.meds");
{
  const ejer = (await pool.query("select id from auth.users where email = 'a@b.dk'")).rows[0].id;
  await pool.query("insert into public.meds (id, owner, name, strength, dosering) values ('m1', $1, 'Pinex', '500 mg', $2)", [ejer, "1 tablet ".repeat(30)]);
  await pool.query("update public.paamindelser set med_ids = array['m1']");
}
let dosisTekst = "";
webpush.sendNotification = async (_sub, payload) => { dosisTekst = JSON.parse(payload).body; };
await app.jobs();
assert.ok(dosisTekst.endsWith("… se hele teksten i appen"), "klippet dosering markeres");
assert.ok(dosisTekst.includes("…"), "den klippede medicin får …");
assert.ok(!/\d… se hele/.test(dosisTekst.replace("… se hele teksten i appen", "")), "klippet sker ikke midt i et tal");
assert.ok(dosisTekst.length < 240, "doseringen er klippet");

// Fritekst over 80 tegn markeres også.
await nyPaamindelse();
await pool.query("update public.paamindelser set tekst = $1", ["Morgen ".repeat(20)]);
let fritekst = "";
webpush.sendNotification = async (_sub, payload) => { fritekst = JSON.parse(payload).body; };
await app.jobs();
assert.ok(fritekst.includes("…"), "klippet fritekst markeres");
assert.ok(fritekst.endsWith("… se hele teksten i appen"), "klippet fritekst peger på appen");

// Ugyldig kurvenøgle stoppes med det samme.
await nyPaamindelse();
{
  const daarlig = Buffer.alloc(65, 1);
  daarlig[0] = 4;
  await pool.query("update public.push_subscriptions set p256dh = $1, auth = $2", [daarlig.toString("base64url"), crypto.randomBytes(16).toString("base64url")]);
}
kald = [];
webpush.sendNotification = aegteSend;
await app.jobs();
assert.equal((await pool.query("select status, forsoeg from app.push_levering")).rows[0].status, "stop", "ugyldig nøgle stoppes");
assert.equal((await pool.query("select forsoeg from app.push_levering")).rows[0].forsoeg, 1, "ugyldig nøgle prøves kun én gang");
await klarTilIgen();
await app.jobs();
assert.equal((await pool.query("select forsoeg from app.push_levering")).rows[0].forsoeg, 1, "ugyldig nøgle prøves ikke igen");

// Slås påmindelsen fra under afsendelsen, får de næste telefoner den ikke.
await nyPaamindelse();
await pool.query(`insert into public.push_subscriptions select 'https://fcm.googleapis.com/anden', '${"A".repeat(87)}', '${"A".repeat(22)}', email, id from auth.users`);
kald = [];
webpush.sendNotification = async (sub) => {
  kald.push(sub.endpoint);
  if (kald.length === 1) await pool.query("update public.paamindelser set aktiv = false");
};
await app.jobs();
assert.equal(kald.length, 1, "slået fra under afsendelse stopper de næste telefoner");

// Flyttes tiden tidligere, mens et forsøg venter, stoppes beskeden ikke.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); throw fejl(503); };
await app.jobs();
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "igen", "fejlet forsøg venter");
{
  const row = (await pool.query("select id, tid::text as tid, start_dato::text as start_dato from public.paamindelser")).rows[0];
  const tidligere = (await pool.query(`select to_char(greatest($1::time - interval '10 seconds', time '00:00'), 'HH24:MI:SS') as tid`, [row.tid])).rows[0].tid;
  const gemt = await call("/api/reminders", {
    id: row.id, tid: tidligere, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  assert.equal(gemt.status, 200, "tidligere tid under nyt forsøg gemmes");
  assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "igen", "tidligere tid stopper ikke en besked, der ikke er kommet frem");
}
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await klarTilIgen();
await app.jobs();
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "ok", "beskeden kommer frem efter tidligere flytning");

// Flyttes tiden så langt tilbage, at det nye vindue er lukket, må det oprindelige vindue stadig sende.
await nyPaamindelse();
kald = [];
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); throw fejl(503); };
await app.jobs();
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "igen", "fejlet forsøg venter før den lange flytning");
{
  const row = (await pool.query("select id, start_dato::text as start_dato from public.paamindelser")).rows[0];
  const udenfor = (await pool.query(`select to_char(greatest((now() at time zone 'Europe/Copenhagen')::time - interval '40 minutes', time '00:00'), 'HH24:MI:SS') as tid`)).rows[0].tid;
  const gemt = await call("/api/reminders", {
    id: row.id, tid: udenfor, start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "", med_ids: [], produkt_ids: [],
  }, { ip: "2.2.2.2", sid: changed.sid });
  assert.equal(gemt.status, 200, "tid uden for det nye vindue gemmes");
  assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "igen", "lukket nyt vindue stopper ikke den ventende besked");
}
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); };
await klarTilIgen();
await app.jobs();
assert.equal((await pool.query("select status from app.push_levering")).rows[0].status, "ok", "det oprindelige vindue sender stadig efter den lange flytning");

// jobs() starter ikke, mens den forrige kører.
await nyPaamindelse();
kald = [];
let slipJobs;
const haengerJobs = new Promise((resolve) => { slipJobs = resolve; });
webpush.sendNotification = async (sub) => { kald.push(sub.endpoint); await haengerJobs; };
const foersteJobs = app.jobs();
await new Promise((resolve) => setTimeout(resolve, 50));
await app.jobs();
assert.equal(kald.length, 1, "anden jobs starter ikke under den første");
slipJobs();
await foersteJobs;

// To samtidige afsendelser: ét 201 må ikke tælle for den anden besked.
{
  webpush.sendNotification = aegteSend;
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", "/tmp/push-key.pem", "-out", "/tmp/push-cert.pem", "-days", "1", "-nodes", "-subj", "/CN=fcm.googleapis.com"], { stdio: "ignore" });
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const p256dh = ecdh.getPublicKey().toString("base64url");
  const auth = crypto.randomBytes(16).toString("base64url");
  for (const andet of ["timeout", "503", "410"]) {
    await nyPaamindelse();
    await pool.query("update public.push_subscriptions set p256dh = $1, auth = $2", [p256dh, auth]);
    let nr = 0;
    const lokal = https.createServer({
      key: fs.readFileSync("/tmp/push-key.pem"),
      cert: fs.readFileSync("/tmp/push-cert.pem"),
    }, (req, res) => {
      nr += 1;
      if (nr === 1) {
        res.writeHead(201);
        res.end();
        return;
      }
      if (andet === "timeout") return;
      res.writeHead(Number(andet));
      res.end();
    });
    await new Promise((resolve) => lokal.listen(0, "127.0.0.1", resolve));
    const port = lokal.address().port;
    const origRequest = https.request.bind(https);
    https.request = (opts, cb) => {
      if (opts && opts.hostname === "fcm.googleapis.com") {
        opts = { ...opts, host: "127.0.0.1", hostname: "127.0.0.1", port, servername: "fcm.googleapis.com", rejectUnauthorized: false };
      }
      return origRequest(opts, cb);
    };
    try {
      const ejer = (await pool.query("select id from auth.users where email = 'a@b.dk'")).rows[0].id;
      const start = Date.now();
      const anden = app.sendTo([ejer], "Samtidig", "samtidig");
      const vent = Date.now();
      while (nr < 1 && Date.now() - vent < 5000) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(nr, 1, `${andet}: det første kald er startet`);
      await app.jobs();
      await anden;
      assert.ok(Date.now() - start < 20000, `${andet}: samtidige kald stopper`);
      const status = (await pool.query("select status from app.push_levering")).rows[0].status;
      if (andet === "410") assert.equal(status, "stop", "410: den fejlede påmindelse bliver ikke ok");
      else assert.equal(status, "igen", `${andet}: den fejlede påmindelse bliver ikke ok`);
    } finally {
      https.request = origRequest;
      await new Promise((resolve) => lokal.close(resolve));
    }
  }
}

// En anden bruger kan ikke gemme en påmindelse, vedkommende ikke ejer.
await nyPaamindelse();
await pool.query(`insert into auth.users (email, encrypted_password) values ('c@d.dk', extensions.crypt('anden-kode-1', extensions.gen_salt('bf', 6)))`);
await pool.query(`insert into public.members values ('c@d.dk')`);
{
  const anden = await call("/api/login", { email: "c@d.dk", password: "anden-kode-1" }, { ip: "5.5.5.5" });
  assert.equal(anden.status, 200, "den anden bruger kan logge ind");
  const row = (await pool.query("select id, tid::text as tid, start_dato::text as start_dato, tekst from public.paamindelser")).rows[0];
  const gemt = await call("/api/reminders", {
    id: row.id, tid: "23:58", start_dato: row.start_dato, hver: 1, aktiv: true, slags: "medicin", tekst: "stjaalet", med_ids: [], produkt_ids: [],
  }, { ip: "5.5.5.5", sid: anden.sid });
  assert.equal(gemt.status, 404, "fremmed gem afvises");
  const efter = (await pool.query("select tid::text as tid, tekst from public.paamindelser where id = $1", [row.id])).rows[0];
  assert.equal(efter.tid, row.tid, "ejertjekket lader tiden stå");
  assert.equal(efter.tekst, row.tekst, "ejertjekket lader teksten stå");
}

await pool.end();
console.log("db ok");
