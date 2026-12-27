// Integrationstest mod en rigtig Postgres. Databasen skal have "test" i navnet, for skemaerne nulstilles.
// Kør: TEST_DATABASE_URL=postgres://…/medicin_test node tjeneste/db.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import pg from "pg";
import webpush from "web-push";
import { createApp } from "./server.mjs";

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
  insert into public.push_subscriptions select 'https://fcm.googleapis.com/test', 'p', 'a', email, id from auth.users;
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
  await pool.query(`insert into public.push_subscriptions select 'https://fcm.googleapis.com/test', 'p', 'a', email, id from auth.users`);
  await pool.query(`insert into public.paamindelser (user_id, tid, start_dato)
    select id, greatest((now() at time zone 'Europe/Copenhagen')::time - interval '1 minute', time '00:00'), (now() at time zone 'Europe/Copenhagen')::date - 10 from auth.users`);
}

function fejl(status) {
  return Object.assign(new Error("nej"), { statusCode: status });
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
await app.jobs();
assert.equal(kald.length, 2, "første forsøg fejler, andet lykkes");

// To telefoner: kun den, der fejlede, prøves igen.
await nyPaamindelse();
await pool.query(`insert into public.push_subscriptions select 'https://fcm.googleapis.com/anden', 'p', 'a', email, id from auth.users`);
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
for (let n = 0; n < 7; n++) await app.jobs();
assert.equal(kald.length, 5, "højst 5 forsøg");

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

await pool.end();
console.log("db ok");
