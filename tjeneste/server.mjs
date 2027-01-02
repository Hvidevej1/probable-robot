// Tjeneste til vores-medicin. Browseren taler kun med denne proces.
// Databasenøgler og sessionshemmeligheden læses fra miljøet og sendes aldrig ud.
// Forbindelsen til Postgres omgår RLS, så hvert kald tjekker medlem og ejer her.

import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import webpush from "web-push";

pg.types.setTypeParser(1082, (value) => value);
pg.types.setTypeParser(1083, (value) => value);
pg.types.setTypeParser(1266, (value) => value);

const WEB_PUSH_SEND = webpush.sendNotification;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = new Set([
  "index.html", "app.js", "store.js", "config.js", "style.css", "tema.js", "ctr.js",
  "csv.js", "dagens.js", "fmk-hent.js", "sw.js", "manifest.webmanifest",
  "icon-192.png", "icon-512.png", "apple-touch-icon.png",
]);
const DAY = 24 * 60 * 60;
const MAX_BODY = 1_000_000;
const MED_COLS = ["id", "name", "strength", "kind", "owner", "status", "runs_out", "note", "created", "updated", "price", "tilskud", "updated_by", "recept_udloeb", "udleveringer", "varenr", "tilskudspris", "pris_opdateret", "billigst_navn", "billigst_varenr", "billigst_pris", "dosering"];
const PROD_COLS = ["id", "name", "strength", "pack", "price", "varenr", "ean"];

export function token() {
  return crypto.randomBytes(32).toString("base64url");
}

export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  const host = req.headers.host;
  if (!host) return false;
  try {
    const url = new URL(origin);
    return url.host === host;
  } catch {
    return false;
  }
}

// TRUSTED_PROXIES: kommasepareret liste af IP-adresser eller net (CIDR), fx "10.0.1.5,10.0.2.0/24".
let proxyCache = { raw: null, list: null };
function proxyList() {
  const raw = String(process.env.TRUSTED_PROXIES || "");
  if (proxyCache.raw === raw) return proxyCache.list;
  const list = new net.BlockList();
  for (const part of raw.split(",").map((item) => item.trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, "")).filter(Boolean)) {
    const [ip, bits, extra] = part.split("/");
    const version = net.isIP(ip);
    const max = version === 4 ? 32 : 128;
    const prefix = bits === undefined ? max : /^\d{1,3}$/.test(bits) ? Number(bits) : -1;
    // /0 ville stole på alle og er altid en fejl.
    if (!version || extra !== undefined || prefix < 1 || prefix > max) {
      console.error("TRUSTED_PROXIES: ugyldig værdi springes over");
      continue;
    }
    list.addSubnet(ip, prefix, version === 4 ? "ipv4" : "ipv6");
  }
  proxyCache = { raw, list };
  return list;
}

export function namedProxy(address) {
  const ip = String(address || "").replace(/^::ffff:(?=\d+\.)/i, "").toLowerCase();
  const version = net.isIP(ip);
  return version > 0 && proxyList().check(ip, version === 4 ? "ipv4" : "ipv6");
}

// Uden advarslen fejler alle kald tavst, når proxyen har fået en ny adresse. Højst én linje i timen pr. adresse.
const warned = new Map();
function warnUnknownProxy(address) {
  const now = Date.now();
  if (now - (warned.get(address) ?? -Infinity) < 3_600_000) return;
  if (warned.size >= 50) warned.clear();
  warned.set(address, now);
  console.error(`proxy: ${address} sender X-Forwarded-*, men står ikke i TRUSTED_PROXIES`);
}

function behindProxy(req) {
  if (process.env.TRUST_PROXY !== "1") return false;
  const address = req.socket?.remoteAddress;
  if (namedProxy(address)) return true;
  if (req.headers["x-forwarded-proto"] || req.headers["x-forwarded-for"]) warnUnknownProxy(String(address || "ukendt"));
  return false;
}

export function httpsRequest(req) {
  if (req.socket?.encrypted) return true;
  if (!behindProxy(req)) return false;
  const parts = String(req.headers["x-forwarded-proto"] || "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  return parts.at(-1) === "https";
}

export function clientAddress(req) {
  if (behindProxy(req)) {
    const parts = String(req.headers["x-forwarded-for"] || "").split(",").map((part) => part.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress || "";
}

export function watchPool(pool) {
  pool.on("error", (error) => {
    console.error("database", error && error.code ? error.code : "lukket");
  });
}

const LOGIN_EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,189}\.[a-z]{2,24}$/;
const FAILURE_CAP = 200;
const MAX_TRIES = 8;

// Push kræver alle tre værdier fra miljøet. Værdierne skrives aldrig i loggen.
export function vapid(env = process.env) {
  const publicKey = env.VAPID_PUBLIC_KEY || "";
  const privateKey = env.VAPID_PRIVATE_KEY || "";
  const subject = env.VAPID_SUBJECT || "";
  const problems = [];
  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey)) problems.push("VAPID_PUBLIC_KEY");
  if (!/^[A-Za-z0-9_-]{43}$/.test(privateKey)) problems.push("VAPID_PRIVATE_KEY");
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) problems.push("VAPID_SUBJECT");
  return problems.length ? { ok: false, problems } : { ok: true, publicKey, privateKey, subject };
}

// Browseren skal bruge den offentlige nøgle, der hører til den private i miljøet. Er push slået fra, er den tom.
export function publicConfig(source, env = process.env) {
  const keys = vapid(env);
  return source.replace(/(vapidPublicKey:\s*)'[^']*'/, (_, name) => `${name}'${keys.ok ? keys.publicKey : ""}'`);
}

export function loginEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return email.length <= 254 && LOGIN_EMAIL.test(email) ? email : "";
}

export function clientKey(req, secret, email) {
  const who = String(email || "").trim().toLowerCase();
  return crypto.createHmac("sha256", secret).update(clientAddress(req) + "\n" + who).digest("hex");
}

const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com", "notify.windows.com", "wns.windows.com"];

export function pushEndpoint(value) {
  if (typeof value !== "string" || value.length > 2000) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.includes(":")) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  return PUSH_HOSTS.some((ok) => host === ok || host.endsWith("." + ok));
}

export function noPack(strength) {
  return String(strength || "").split(",").map((part) => part.trim())
    .filter((part) => part && !/\bstk\b|\bpk\b|pakning|\d\s*x\s*\d|\bx\s*\d/i.test(part)).join(", ");
}

function sekunderPaaDagen(value) {
  const match = /^(\d{2}):(\d{2}):(\d{2})/.exec(String(value || ""));
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function sekunderTilbage(nu, tid) {
  const nuSek = sekunderPaaDagen(nu);
  const tidSek = sekunderPaaDagen(tid);
  if (nuSek == null || tidSek == null) return 0;
  const gaaet = nuSek - tidSek;
  if (gaaet < 0 || gaaet >= 30 * 60) return 0;
  return 30 * 60 - gaaet;
}

export const PUSH_KLIPPET = "… se hele teksten i appen";

// Klip ved ordgrænse. Et tal må ikke deles, og den klippede tekst får "…".
export function klipVedOrd(text, max) {
  const raw = String(text || "");
  if (raw.length <= max) return { text: raw, klippet: false };
  let end = max;
  while (end > 0 && end < raw.length && !/\s/.test(raw[end - 1]) && !/\s/.test(raw[end])) end -= 1;
  if (end > 0 && /\d/.test(raw[end - 1] || "") && /[\d.,]/.test(raw[end] || "")) {
    while (end > 0 && /[\d.,]/.test(raw[end - 1])) end -= 1;
  }
  if (end === 0) {
    end = max;
    while (end > 0 && /[\d.,]/.test(raw[end - 1]) && /[\d.,]/.test(raw[end] || "")) end -= 1;
  }
  const cut = raw.slice(0, end).trimEnd();
  return { text: (cut || raw.slice(0, Math.max(1, max - 1)).trimEnd()) + "…", klippet: true };
}

export function reminderBody(row, names) {
  const fritekst = klipVedOrd(row.tekst ? String(row.tekst) : "", 80);
  const pre = fritekst.text ? fritekst.text + ": " : "";
  let klippet = fritekst.klippet;
  const list = (names || []).map((name) => {
    const klip = klipVedOrd(String(name), 160);
    if (klip.klippet) klippet = true;
    return klip.text;
  }).filter(Boolean);
  let body;
  if (row.slags === "doseringsaeske") {
    body = pre + "I dag skal doseringsæsken fyldes." + (list.length ? " Med: " + list.join("; ") + "." : "");
  } else {
    body = list.length ? pre + "Husk at tage: " + list.join("; ") + "." : pre + "Husk at tage din medicin.";
  }
  // En lang dosering eller fritekst må ikke forsvinde uden at beskeden siger det.
  return klippet ? body + " " + PUSH_KLIPPET : body;
}

export function canSee(me, owner, grants) {
  if (!me || !owner) return false;
  if (owner === me) return true;
  return grants.some((g) => g.owner === owner && g.grantee === me);
}

export function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value);
}

export function safeUuid(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function idList(value) {
  return Array.isArray(value) && value.length <= 200 && value.every(safeId) ? value : null;
}

function pick(row, cols) {
  const out = {};
  for (const key of cols) if (key in row) out[key] = row[key];
  return out;
}

function cookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

function send(res, status, body, type, extra = {}) {
  const headers = {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    ...extra,
  };
  res.writeHead(status, headers);
  res.end(body);
}

function json(res, status, value, extra) {
  send(res, status, JSON.stringify(value), "application/json; charset=utf-8", extra);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("for stor"), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  if (!String(req.headers["content-type"] || "").includes("application/json")) {
    throw Object.assign(new Error("forkert indhold"), { status: 415 });
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("ikke objekt");
    return value;
  } catch (error) {
    if (error.status) throw error;
    throw Object.assign(new Error("ugyldig json"), { status: 400 });
  }
}

export function createApp(pool, secret) {
  async function setup() {
    await pool.query(`create schema if not exists app`);
    await pool.query(`create table if not exists app.sessions (
      id text primary key,
      user_id uuid not null,
      expires timestamptz not null
    )`);
    await pool.query(`create table if not exists app.login_failures (
      key text primary key,
      n int not null,
      until timestamptz not null
    )`);
    // Én række pr. påmindelse, telefon og afsendelse. Findes rækken, er forsøget allerede taget.
    await pool.query(`create table if not exists app.push_levering (
      paamindelse_id uuid not null,
      endpoint text not null,
      sendt timestamptz not null,
      forsoeg int not null,
      status text not null,
      primary key (paamindelse_id, endpoint, sendt)
    )`);
    await pool.query(`alter table app.push_levering add column if not exists aendret timestamptz not null default now()`);
    // Husker at dagens påmindelse er taget, også når der ikke var en telefon, eller leveringsrækken er slettet.
    await pool.query(`create table if not exists app.paamindelse_sendt (
      paamindelse_id uuid primary key,
      dag date not null
    )`);
    // Tiden, der sidst blev sendt for. En ny flytning sammenlignes med den, ikke med den senest gemte tid.
    await pool.query(`alter table app.paamindelse_sendt add column if not exists tid time`);
  }

  async function userBySession(req) {
    const sid = cookie(req, "sid");
    if (!/^[A-Za-z0-9_-]{40,80}$/.test(sid)) return null;
    const { rows } = await pool.query(
      `select u.id, u.email::text as email,
              coalesce(nullif(u.raw_user_meta_data ->> 'name', ''), split_part(u.email::text, '@', 1)) as name
       from app.sessions s
       join auth.users u on u.id = s.user_id
       join public.members m on lower(m.email) = lower(u.email::text)
       where s.id = $1 and s.expires > now()`,
      [sid],
    );
    return rows[0] || null;
  }

  async function grantsFor(me) {
    const { rows } = await pool.query(
      `select owner::text, grantee::text from public.fuldmagt where owner = $1 or grantee = $1`,
      [me],
    );
    return rows;
  }

  function sessionCookie(sid, secure) {
    const flags = [`sid=${encodeURIComponent(sid)}`, "HttpOnly", "SameSite=Strict", "Path=/", `Max-Age=${DAY}`];
    if (secure) flags.push("Secure");
    return flags.join("; ");
  }

  async function roomFor(key) {
    await pool.query(`delete from app.login_failures where until <= now()`);
    const count = await pool.query(`select count(*)::int as n from app.login_failures`);
    const existing = await pool.query(`select 1 from app.login_failures where key = $1`, [key]);
    return existing.rows.length > 0 || Number(count.rows[0]?.n || 0) < FAILURE_CAP;
  }

  // Forsøget tælles i ét trin, før koden tjekkes. Ellers kan mange samtidige kald komme forbi grænsen.
  // Afviste kald forlænger ikke spærringen.
  async function takeTry(key) {
    if (!await roomFor(key)) return false;
    const { rows } = await pool.query(
      `insert into app.login_failures as f (key, n, until) values ($1, 1, now() + interval '15 minutes')
       on conflict (key) do update set
         n = case when f.until < now() then 1 else least(f.n + 1, 1000) end,
         until = case when f.until < now() or f.n < $2 then now() + interval '15 minutes' else f.until end
       returning n`,
      [key, MAX_TRIES],
    );
    return Number(rows[0]?.n) <= MAX_TRIES;
  }

  async function login(req, res, body) {
    if (!httpsRequest(req)) return json(res, 400, { error: "Login kræver en krypteret forbindelse." });
    const email = typeof body.email === "string" ? loginEmail(body.email) : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!email || !password || password.length > 200) return json(res, 401, { error: "Forkert e-mail eller adgangskode." });
    const key = clientKey(req, secret, email);
    const ipKey = clientKey(req, secret, "*");
    if (!await takeTry(ipKey) || !await takeTry(key)) return json(res, 429, { error: "For mange forsøg. Vent et kvarter." });
    const found = await pool.query(
      `select u.id from auth.users u
       join public.members m on lower(m.email) = lower(u.email::text)
       where lower(u.email::text) = $1
         and u.encrypted_password = extensions.crypt($2, u.encrypted_password)`,
      [email, password],
    );
    if (!found.rows.length) return json(res, 401, { error: "Forkert e-mail eller adgangskode." });
    await pool.query(`delete from app.login_failures where key = any($1::text[])`, [[key, ipKey]]);
    const sid = token();
    await pool.query(`insert into app.sessions (id, user_id, expires) values ($1, $2, now() + interval '24 hours')`, [sid, found.rows[0].id]);
    return json(res, 200, { ok: true }, { "set-cookie": sessionCookie(sid, true) });
  }

  async function handler(req, res) {
    const url = new URL(req.url || "/", "http://lokal");
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return json(res, 400, { error: "Ugyldig adresse." });
    }
    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      return send(res, 200, fs.readFileSync(path.join(ROOT, "index.html")), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && pathname.startsWith("/vendor/")) {
      const file = path.normalize(pathname.slice(1));
      if (!file.startsWith("vendor/") || file.includes("..")) return send(res, 404, "Ikke fundet.\n", "text/plain; charset=utf-8");
      const full = path.join(ROOT, file);
      if (!full.startsWith(path.join(ROOT, "vendor") + path.sep) || !fs.existsSync(full)) {
        return send(res, 404, "Ikke fundet.\n", "text/plain; charset=utf-8");
      }
      return send(res, 200, fs.readFileSync(full), file.endsWith(".js") ? "text/javascript; charset=utf-8" : "application/octet-stream");
    }
    if (req.method === "GET" && PUBLIC.has(pathname.slice(1).split("?")[0])) {
      const name = pathname.slice(1);
      const full = path.join(ROOT, name);
      const type = name.endsWith(".js") ? "text/javascript; charset=utf-8"
        : name.endsWith(".css") ? "text/css; charset=utf-8"
        : name.endsWith(".webmanifest") ? "application/manifest+json"
        : name.endsWith(".png") ? "image/png" : "text/plain; charset=utf-8";
      if (name === "config.js") return send(res, 200, publicConfig(fs.readFileSync(full, "utf8")), type);
      return send(res, 200, fs.readFileSync(full), type);
    }
    if (!pathname.startsWith("/api/")) return send(res, 404, "Ikke fundet.\n", "text/plain; charset=utf-8");
    if (!httpsRequest(req)) return json(res, 400, { error: "Login kræver en krypteret forbindelse." });
    if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) {
      return json(res, 403, { error: "Afvist." });
    }
    let body = {};
    if (req.method !== "GET" && req.method !== "HEAD") body = await readBody(req);
    if (req.method === "POST" && pathname === "/api/login") return login(req, res, body);
    const me = await userBySession(req);
    if (!me) return json(res, 401, { error: "Log ind." });
    const grants = await grantsFor(me.id);

    if (req.method === "POST" && pathname === "/api/logout") {
      await pool.query(`delete from app.sessions where id = $1`, [cookie(req, "sid")]);
      return json(res, 200, { ok: true }, { "set-cookie": "sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0; Secure" });
    }
    if (req.method === "GET" && pathname === "/api/me") return json(res, 200, { id: me.id, email: me.email, name: me.name });
    if (req.method === "GET" && pathname === "/api/data") {
      const [meds, products, settings, ctr, users] = await Promise.all([
        pool.query(`select * from public.meds where owner = $1 or owner in (select owner from public.fuldmagt where grantee = $1)`, [me.id]),
        pool.query(`select * from public.products`),
        pool.query(`select * from public.settings where id = 1`),
        pool.query(`select * from public.ctr where owner = $1 or owner in (select owner from public.fuldmagt where grantee = $1)`, [me.id]),
        pool.query(`select u.id::text, coalesce(nullif(u.raw_user_meta_data ->> 'name', ''), split_part(u.email::text, '@', 1)) as name, u.email::text as email
                    from auth.users u join public.members m on lower(m.email) = lower(u.email::text)`),
      ]);
      return json(res, 200, {
        meds: meds.rows, products: products.rows, settings: settings.rows[0] || null,
        ctr: ctr.rows, grants, users: users.rows,
      });
    }
    if (req.method === "POST" && pathname === "/api/password") {
      for (const value of [body.current_password, body.password]) {
        if (value !== undefined && value !== null && typeof value !== "string") return json(res, 400, { error: "Ugyldig adgangskode." });
      }
      const current = body.current_password || "";
      const password = body.password || "";
      const key = clientKey(req, secret, me.email);
      if (!await takeTry(key)) return json(res, 429, { error: "For mange forsøg. Vent et kvarter." });
      const ok = current && current.length <= 200 && (await pool.query(
        `select 1 from auth.users where id = $1 and encrypted_password = extensions.crypt($2, encrypted_password)`,
        [me.id, current],
      )).rows.length > 0;
      if (!ok) return json(res, 403, { error: "Den nuværende adgangskode er forkert." });
      await pool.query(`delete from app.login_failures where key = $1`, [key]);
      if (password.length < 10 || password.length > 200) return json(res, 400, { error: "Adgangskoden skal være mindst 10 tegn." });
      if (current === password) return json(res, 400, { error: "Den nye adgangskode skal være forskellig fra den gamle." });
      // Ét kald: koden skiftes, alle gamle sessioner lukkes, og denne browser får et nyt session-id.
      const sid = token();
      await pool.query(
        `with skift as (
           update auth.users set encrypted_password = extensions.crypt($2, extensions.gen_salt('bf', 10)), updated_at = now()
           where id = $1 returning id
         ), lukket as (
           delete from app.sessions where user_id in (select id from skift)
         )
         insert into app.sessions (id, user_id, expires) select $3, id, now() + interval '24 hours' from skift`,
        [me.id, password, sid],
      );
      return json(res, 200, { ok: true }, { "set-cookie": sessionCookie(sid, true) });
    }
    if (req.method === "POST" && pathname === "/api/meds") {
      const row = pick(body, MED_COLS);
      if (!safeId(row.id) || typeof row.name !== "string" || !row.name.trim() || row.name.length > 200) return json(res, 400, { error: "Ugyldig medicin." });
      const owner = row.owner || me.id;
      if (!safeUuid(owner) || !canSee(me.id, owner, grants)) return json(res, 403, { error: "Afvist." });
      const result = await pool.query(
        `insert into public.meds (
           id, name, strength, kind, owner, status, runs_out, note, created, updated, price, tilskud, updated_by,
           recept_udloeb, udleveringer, varenr, tilskudspris, pris_opdateret, billigst_navn, billigst_varenr, billigst_pris, dosering
         ) values (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22
         )
         on conflict (id) do update set
           name = excluded.name, strength = excluded.strength, kind = excluded.kind, owner = excluded.owner,
           status = excluded.status, runs_out = excluded.runs_out, note = excluded.note, updated = excluded.updated,
           price = excluded.price, tilskud = excluded.tilskud, updated_by = excluded.updated_by,
           recept_udloeb = excluded.recept_udloeb, udleveringer = excluded.udleveringer, varenr = excluded.varenr,
           tilskudspris = excluded.tilskudspris, pris_opdateret = excluded.pris_opdateret,
           billigst_navn = excluded.billigst_navn, billigst_varenr = excluded.billigst_varenr,
           billigst_pris = excluded.billigst_pris, dosering = excluded.dosering
         where (public.meds.owner = $23 or public.meds.owner in (select owner from public.fuldmagt where grantee = $23))
           and (public.meds.owner = excluded.owner or public.meds.owner = $23)`,
        [row.id, row.name.trim(), row.strength || null, row.kind || "recept", owner, row.status || "bestil", row.runs_out || null, row.note || null, row.created || new Date().toISOString(), row.updated || new Date().toISOString(), row.price ?? null, row.tilskud !== false, me.email, row.recept_udloeb || null, row.udleveringer ?? null, row.varenr || null, row.tilskudspris ?? null, row.pris_opdateret || null, row.billigst_navn || null, row.billigst_varenr || null, row.billigst_pris ?? null, row.dosering || null, me.id],
      );
      if (!result.rowCount) return json(res, 403, { error: "Afvist." });
      return json(res, 200, { ok: true });
    }
    const medId = pathname.match(/^\/api\/meds\/([^/]+)$/);
    if (req.method === "DELETE" && medId) {
      if (!safeId(medId[1])) return json(res, 400, { error: "Afvist." });
      const result = await pool.query(
        `delete from public.meds where id = $1 and (owner = $2 or owner in (select owner from public.fuldmagt where grantee = $2))`,
        [medId[1], me.id],
      );
      if (!result.rowCount) return json(res, 404, { error: "Ikke fundet." });
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && pathname === "/api/products") {
      const rows = Array.isArray(body.rows) ? body.rows.slice(0, 500) : [];
      for (const item of rows) {
        const row = pick(item, PROD_COLS);
        if (!safeId(row.id) || typeof row.name !== "string" || row.name.length > 200) return json(res, 400, { error: "Ugyldigt produkt." });
        await pool.query(
          `insert into public.products (id, name, strength, pack, price, varenr, ean) values ($1,$2,$3,$4,$5,$6,$7)
           on conflict (id) do update set name = excluded.name, strength = excluded.strength, pack = excluded.pack, price = excluded.price, varenr = excluded.varenr, ean = excluded.ean`,
          [row.id, row.name.trim(), row.strength || null, row.pack || null, row.price || null, row.varenr || null, row.ean || null],
        );
      }
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && pathname === "/api/settings") {
      const people = Array.isArray(body.people) ? body.people.slice(0, 20).map((p) => String(p).slice(0, 80)) : ["Mig", "Min kone"];
      const days = Number(body.remind_days);
      const ctr = JSON.stringify(body.ctr && typeof body.ctr === "object" && !Array.isArray(body.ctr) ? body.ctr : {});
      if (ctr.length > 20000) return json(res, 400, { error: "Afvist." });
      await pool.query(
        `insert into public.settings (id, people, remind_days, ctr) values (1, $1, $2, $3::jsonb)
         on conflict (id) do update set people = excluded.people, remind_days = excluded.remind_days, ctr = excluded.ctr`,
        [people, Number.isFinite(days) ? Math.min(Math.max(days, 0), 60) : 10, ctr],
      );
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && pathname === "/api/ctr") {
      if (!safeUuid(body.owner) || !canSee(me.id, body.owner, grants)) return json(res, 403, { error: "Afvist." });
      await pool.query(
        `insert into public.ctr (owner, saldo, period_end, updated_on, danmark) values ($1, $2, $3, $4, $5)
         on conflict (owner) do update set saldo = excluded.saldo, period_end = excluded.period_end, updated_on = excluded.updated_on, danmark = excluded.danmark`,
        [body.owner, body.saldo ?? null, body.period_end || null, body.updated_on || null, String(body.danmark || "").slice(0, 80)],
      );
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && pathname === "/api/grants") {
      if (!safeUuid(body.grantee) || body.grantee === me.id) return json(res, 400, { error: "Afvist." });
      const member = await pool.query(`select 1 from auth.users u join public.members m on lower(m.email) = lower(u.email::text) where u.id = $1`, [body.grantee]);
      if (!member.rows.length) return json(res, 404, { error: "Ukendt bruger." });
      await pool.query(`insert into public.fuldmagt (owner, grantee) values ($1, $2) on conflict do nothing`, [me.id, body.grantee]);
      return json(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && pathname === "/api/grants") {
      if (!safeUuid(body.owner) || !safeUuid(body.grantee)) return json(res, 400, { error: "Afvist." });
      if (body.owner !== me.id && body.grantee !== me.id) return json(res, 403, { error: "Afvist." });
      await pool.query(`delete from public.fuldmagt where owner = $1 and grantee = $2`, [body.owner, body.grantee]);
      return json(res, 200, { ok: true });
    }
    if (req.method === "GET" && pathname === "/api/reminders") {
      const { rows } = await pool.query(`select * from public.paamindelser where user_id = $1 order by tid`, [me.id]);
      return json(res, 200, { rows });
    }
    if (req.method === "POST" && pathname === "/api/reminders") {
      const tid = String(body.tid || "");
      if (!/^\d{2}:\d{2}(:\d{2})?$/.test(tid)) return json(res, 400, { error: "Ugyldigt tidspunkt." });
      const hver = Number(body.hver);
      if (!Number.isInteger(hver) || hver < 1 || hver > 60) return json(res, 400, { error: "Ugyldig gentagelse." });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.start_dato || ""))) return json(res, 400, { error: "Ugyldig dato." });
      if (String(body.tekst || "").length > 200) return json(res, 400, { error: "Afvist." });
      const medIds = idList(body.med_ids || []);
      const produktIds = idList(body.produkt_ids || []);
      if (!medIds || !produktIds) return json(res, 400, { error: "Afvist." });
      if (body.id) {
        if (!safeUuid(body.id)) return json(res, 400, { error: "Afvist." });
        const client = await pool.connect();
        let broken = false;
        const onError = (error) => {
          broken = true;
          console.error("push", error && error.code ? String(error.code) : "db");
        };
        client.on("error", onError);
        let result;
        try {
          await client.query("begin");
          const foer = await client.query(
            `select tid is distinct from $2::time as flyttet,
                    (
                      (sendt is not null
                        and (sendt at time zone 'Europe/Copenhagen')::date = (now() at time zone 'Europe/Copenhagen')::date)
                      or exists (
                        select 1 from app.push_levering l
                        where l.paamindelse_id = public.paamindelser.id
                          and (l.sendt at time zone 'Europe/Copenhagen')::date = (now() at time zone 'Europe/Copenhagen')::date
                      )
                      or exists (
                        select 1 from app.paamindelse_sendt s
                        where s.paamindelse_id = public.paamindelser.id
                          and s.dag = (now() at time zone 'Europe/Copenhagen')::date
                      )
                    ) as sendt_i_dag,
                    $2::time > coalesce(
                      (select s.tid from app.paamindelse_sendt s
                       where s.paamindelse_id = public.paamindelser.id
                         and s.dag = (now() at time zone 'Europe/Copenhagen')::date),
                      tid
                    ) as senere
             from public.paamindelser where id = $1 and user_id = $3 for update`,
            [body.id, tid, me.id],
          );
          if (!foer.rowCount) {
            await client.query("rollback");
            result = { rowCount: 0, rows: [] };
          } else {
            // Hans' valg A: efter dagens besked sendes der kun igen, hvis den nye tid ligger senere samme dag.
            // En senere flytning nulstiller sendt. En ny flytning må derfor også se dagens levering.
            const igenIDag = foer.rows[0].flyttet && foer.rows[0].sendt_i_dag && foer.rows[0].senere;
            const beholdIDag = foer.rows[0].flyttet && foer.rows[0].sendt_i_dag && !foer.rows[0].senere;
            result = await client.query(
              `update public.paamindelser set slags = $2, tekst = $3, tid = $4, start_dato = $5, hver = $6, aktiv = $7, med_ids = $8, produkt_ids = $9,
                 sendt = case
                   when $11::boolean then null
                   when $12::boolean then coalesce(sendt, now())
                   else sendt
                 end
               where id = $1 and user_id = $10
               returning sendt`,
              [body.id, body.slags === "doseringsaeske" ? "doseringsaeske" : "medicin", body.tekst || null, tid, body.start_dato, hver, body.aktiv !== false, medIds, produktIds, me.id, igenIDag, beholdIDag],
            );
            // Kun en senere tid stopper den gamle afsendelse. En tidligere tid må ikke stoppe en besked, der ikke er kommet frem.
            if (result.rowCount && foer.rows[0].flyttet && foer.rows[0].senere) {
              await client.query(
                `update app.push_levering set status = 'stop', aendret = now()
                 where paamindelse_id = $1 and status in ('klar', 'sender', 'igen')`,
                [body.id],
              );
            }
          }
          if (foer.rowCount) await client.query("commit");
        } catch {
          broken = true;
          try { await client.query("rollback"); } catch { broken = true; }
          return json(res, 500, { error: "Kunne ikke gemme." });
        } finally {
          client.release(broken || undefined);
          client.removeListener("error", onError);
        }
        if (!result.rowCount) return json(res, 404, { error: "Ikke fundet." });
      } else {
        await pool.query(
          `insert into public.paamindelser (user_id, slags, tekst, tid, start_dato, hver, aktiv, med_ids, produkt_ids)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [me.id, body.slags === "doseringsaeske" ? "doseringsaeske" : "medicin", body.tekst || null, tid, body.start_dato, hver, body.aktiv !== false, medIds, produktIds],
        );
      }
      return json(res, 200, { ok: true });
    }
    const reminderId = pathname.match(/^\/api\/reminders\/([^/]+)$/);
    if (req.method === "DELETE" && reminderId) {
      if (!safeUuid(reminderId[1])) return json(res, 400, { error: "Afvist." });
      const result = await pool.query(`delete from public.paamindelser where id = $1 and user_id = $2`, [reminderId[1], me.id]);
      if (!result.rowCount) return json(res, 404, { error: "Ikke fundet." });
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && pathname === "/api/push") {
      const endpoint = String(body.endpoint || "");
      if (!pushEndpoint(endpoint)) return json(res, 400, { error: "Afvist." });
      await pool.query(
        `insert into public.push_subscriptions (endpoint, p256dh, auth, email, user_id) values ($1, $2, $3, $4, $5)
         on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, email = excluded.email, user_id = excluded.user_id`,
        [endpoint, String(body.p256dh || "").slice(0, 200), String(body.auth || "").slice(0, 200), me.email, me.id],
      );
      return json(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && pathname === "/api/push") {
      await pool.query(`delete from public.push_subscriptions where endpoint = $1 and user_id = $2`, [String(body.endpoint || ""), me.id]);
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && pathname === "/api/push/test") {
      const sent = await sendTo([me.id], "Prøve: Sådan ser og lyder en påmindelse fra appen.", "proeve");
      return json(res, 200, { sent });
    }
    return json(res, 404, { error: "Ikke fundet." });
  }

  const PUSH_TIMEOUT_MS = 10_000;
  const PUSH_MAX_FORSOEG = 5;
  // 5 forsøg fordelt over 30 minutter: nyt forsøg tidligst efter 6 minutter.
  const PUSH_MELLEM = "6 minutes";

  function pushKode(error) {
    const status = Number(error && error.statusCode);
    if (Number.isInteger(status) && status > 0) return String(status);
    const raw = String((error && (error.code || error.message)) || "");
    if (/timeout/i.test(raw)) return "timeout";
    return "net";
  }

  function pushMidlertidig(kode) {
    if (kode === "timeout" || kode === "net") return true;
    const status = Number(kode);
    return status === 408 || status === 429 || (status >= 500 && status <= 599);
  }

  function pushNoeglerOk(row) {
    try {
      const p256dh = Buffer.from(String(row.p256dh || ""), "base64url");
      const auth = Buffer.from(String(row.auth || ""), "base64url");
      return p256dh.length === 65 && auth.length >= 16;
    } catch {
      return false;
    }
  }

  function pushUgyldigNoegle(error) {
    const kode = String(error && error.code || "");
    if (kode === "ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY") return true;
    return /p256dh|auth key|subscription must have|public key is not valid/i.test(String(error && error.message || ""));
  }

  // Krypten lægger 103 bytes til. Hele beskeden skal blive under 4.000 bytes.
  const PUSH_KLAR_BYTES = 4000 - 103;

  function pushBytes(body, tag) {
    return Buffer.byteLength(JSON.stringify({ title: "Vores medicin", body, tag }));
  }

  // Hele beskeden skal være under 4.000 bytes. Lange lister sluttes med "og N mere".
  function kortPushTekst(row, names) {
    const tag = "paamindelse-" + (row.id || "") + "-0000-00-00-0000000000000";
    const liste = names || [];
    for (let n = liste.length; n >= 0; n--) {
      let body = reminderBody(row, liste.slice(0, n));
      const rest = liste.length - n;
      if (rest) {
        const klippet = body.endsWith(PUSH_KLIPPET);
        if (klippet) body = body.slice(0, -PUSH_KLIPPET.length).trimEnd();
        body += " samt " + rest + " mere – se appen";
        if (klippet) body += " " + PUSH_KLIPPET;
      }
      if (pushBytes(body, tag) < PUSH_KLAR_BYTES) return body;
    }
    let body = reminderBody(row, []);
    while (body && pushBytes(body, tag) >= PUSH_KLAR_BYTES) body = body.slice(0, -1);
    return body;
  }

  function paamindelseTag(id, sendt) {
    const naar = new Date(sendt);
    const dag = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen" }).format(naar);
    // Nyt tidspunkt samme dag får et nyt mærke, så beskeden ikke erstatter den gamle uden lyd.
    return "paamindelse-" + id + "-" + dag + "-" + naar.getTime();
  }

  async function sendBesked(row, text, tag, ttl) {
    // Egen agent, så kaldet kan afbrydes, hvis push-serveren lukker midt i svaret.
    const agent = new https.Agent();
    const options = { timeout: PUSH_TIMEOUT_MS, agent };
    if (ttl != null) options.TTL = ttl;
    let body = String(text || "");
    const klippet = body.endsWith(PUSH_KLIPPET);
    const hale = klippet ? " " + PUSH_KLIPPET : "";
    if (klippet) body = body.slice(0, -PUSH_KLIPPET.length).trimEnd();
    while ((body || hale) && pushBytes(body + hale, tag) >= PUSH_KLAR_BYTES) {
      if (!body) break;
      body = body.slice(0, -1);
    }
    body += hale;
    const payload = JSON.stringify({ title: "Vores medicin", body, tag });
    const subscription = { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } };
    // Testene erstatter sendNotification. Den rigtige afsendelse bruger sit eget kald, så ét 201 ikke kan gælde en anden besked.
    if (webpush.sendNotification !== WEB_PUSH_SEND) {
      let mockTimer;
      try {
        await Promise.race([
          webpush.sendNotification(subscription, payload, options),
          new Promise((_, reject) => {
            mockTimer = setTimeout(() => {
              agent.destroy();
              reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
            }, PUSH_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(mockTimer);
        agent.destroy();
      }
      return;
    }
    // Kvittering kommer med svarhovedet på netop dette kald. Afbrydes kroppen bagefter, er beskeden stadig sendt.
    let kvitteret = false;
    let timer;
    try {
      const details = webpush.generateRequestDetails(subscription, payload, options);
      const target = new URL(details.endpoint);
      await new Promise((resolve, reject) => {
        const req = https.request({
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || 443,
          path: target.pathname + target.search,
          method: details.method || "POST",
          headers: details.headers,
          agent,
          timeout: PUSH_TIMEOUT_MS,
        }, (res) => {
          const ok = res.statusCode >= 200 && res.statusCode < 300;
          if (ok) kvitteret = true;
          res.on("data", () => {});
          res.on("end", () => {
            if (ok) resolve();
            else reject(Object.assign(new Error("push"), { statusCode: res.statusCode }));
          });
          res.on("error", (error) => {
            if (kvitteret) resolve();
            else reject(error);
          });
          res.on("aborted", () => {
            if (kvitteret) resolve();
            else reject(Object.assign(new Error("afbrudt"), { code: "ECONNRESET" }));
          });
        });
        req.on("timeout", () => {
          req.destroy();
          reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
        });
        req.on("error", (error) => {
          if (kvitteret) resolve();
          else reject(error);
        });
        timer = setTimeout(() => {
          agent.destroy();
          reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
        }, PUSH_TIMEOUT_MS);
        if (details.body) req.write(details.body);
        req.end();
      });
    } catch (error) {
      if (!kvitteret) throw error;
    } finally {
      clearTimeout(timer);
      agent.destroy();
    }
  }

  async function sendTo(users, text, tag) {
    const keys = vapid();
    if (!keys.ok) return 0;
    webpush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
    const { rows } = await pool.query(`select endpoint, p256dh, auth from public.push_subscriptions where user_id = any($1::uuid[])`, [users]);
    let sent = 0;
    for (const row of rows) {
      if (!pushEndpoint(row.endpoint)) {
        await pool.query(`delete from public.push_subscriptions where endpoint = $1`, [row.endpoint]);
        continue;
      }
      try {
        await sendBesked(row, text, tag);
        sent++;
      } catch (error) {
        const kode = pushKode(error);
        console.error("push", kode);
        if (kode === "404" || kode === "410") {
          await pool.query(`delete from public.push_subscriptions where endpoint = $1`, [row.endpoint]);
        }
      }
    }
    return sent;
  }

  async function tekstFor(row) {
    const names = [];
    const medIds = idList(row.med_ids || []) || [];
    const produktIds = idList(row.produkt_ids || []) || [];
    if (medIds.length) {
      const meds = await pool.query(
        `select name, strength, dosering from public.meds
         where id = any($1::text[]) and (owner = $2 or owner in (select owner from public.fuldmagt where grantee = $2))`,
        [medIds, row.user_id],
      );
      names.push(...meds.rows.map((item) => [item.name, noPack(item.strength)].filter(Boolean).join(" ") + (item.dosering ? " – " + item.dosering : "")));
    }
    if (produktIds.length) {
      const products = await pool.query(`select name, strength from public.products where id = any($1::text[])`, [produktIds]);
      names.push(...products.rows.map((item) => [item.name, noPack(item.strength)].filter(Boolean).join(" ")));
    }
    return kortPushTekst(row, names);
  }

  const leveret = new Set();
  function leveringNoegle(id, endpoint, sendt) {
    return id + "\n" + endpoint + "\n" + new Date(sendt).toISOString();
  }

  async function indenforVindue(tid) {
    const { rows } = await pool.query(
      `select (
         (now() at time zone 'Europe/Copenhagen')::time - $1::time >= interval '0'
         and (now() at time zone 'Europe/Copenhagen')::time - $1::time < interval '30 minutes'
       ) as ok`,
      [tid],
    );
    return Boolean(rows[0] && rows[0].ok);
  }

  // Sekunder tilbage af de 30 minutter. 0 betyder, at vinduet er lukket.
  // Regn i sekunder på døgnet. tid + 30 minutter som clock-tid løber over ved midnat.
  async function restVindue(tid) {
    const { rows } = await pool.query(
      `select (now() at time zone 'Europe/Copenhagen')::time as nu`,
    );
    return sekunderTilbage(rows[0] && rows[0].nu, tid);
  }

  async function afsendelseGaelder(id, sendt, tid) {
    const { rows } = await pool.query(
      `select tid::text as tid from public.paamindelser
       where id = $1
         and aktiv
         and date_trunc('milliseconds', sendt) is not distinct from date_trunc('milliseconds', $2::timestamptz)`,
      [id, sendt],
    );
    if (!rows.length) return false;
    const nu = String(rows[0].tid || "");
    const foer = String(tid || "");
    // Samme tid, eller tiden er flyttet tidligere: en besked, der ikke er kommet frem, må ikke stoppes.
    return nu === foer || (nu && foer && nu < foer);
  }

  async function gemLevering(id, endpoint, sendt, forsoeg, status) {
    await pool.query(
      `update app.push_levering set forsoeg = $4, status = $5, aendret = now()
       where paamindelse_id = $1 and endpoint = $2 and date_trunc('milliseconds', sendt) is not distinct from date_trunc('milliseconds', $3::timestamptz)`,
      [id, endpoint, sendt, forsoeg, status],
    );
  }

  async function gemLeveringSikkert(id, endpoint, sendt, forsoeg, status) {
    try {
      await gemLevering(id, endpoint, sendt, forsoeg, status);
    } catch {
      console.error("push", "db");
    }
  }

  async function leverTilTelefon(paamindelse, telefon, text, sendt, forsoeg) {
    let afsendt = false;
    const noegle = leveringNoegle(paamindelse.id, telefon.endpoint, sendt);
    try {
      if (leveret.has(noegle)) {
        // Beskeden er allerede sendt. Gem kun status, så den ikke sendes igen efter 6 minutter.
        await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, "ok");
        return;
      }
      if (!await afsendelseGaelder(paamindelse.id, sendt, paamindelse.tid)) {
        await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, "stop");
        return;
      }
      if (!pushEndpoint(telefon.endpoint)) {
        await pool.query(`delete from public.push_subscriptions where endpoint = $1`, [telefon.endpoint]);
        await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, "stop");
        return;
      }
      if (!pushNoeglerOk(telefon)) {
        console.error("push", "noegle");
        await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, "stop");
        return;
      }
      try {
        const ttl = await restVindue(paamindelse.tid);
        if (ttl <= 0) {
          await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, "stop");
          return;
        }
        await sendBesked(telefon, text, paamindelseTag(paamindelse.id, sendt), ttl);
        afsendt = true;
        leveret.add(noegle);
        await gemLevering(paamindelse.id, telefon.endpoint, sendt, forsoeg, "ok");
      } catch (error) {
        if (afsendt) {
          // Beskeden er sendt. Gem ikke igen, for så kan telefonen få den to gange.
          await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, "ok");
          return;
        }
        const kode = pushUgyldigNoegle(error) ? "noegle" : pushKode(error);
        if (kode === "noegle") {
          console.error("push", kode);
          await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, "stop");
          return;
        }
        if (kode === "404" || kode === "410") {
          console.error("push", kode);
          await pool.query(`delete from public.push_subscriptions where endpoint = $1`, [telefon.endpoint]);
          await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, "stop");
          return;
        }
        let igen = false;
        try {
          igen = pushMidlertidig(kode) && forsoeg < PUSH_MAX_FORSOEG && await indenforVindue(paamindelse.tid);
        } catch {
          igen = pushMidlertidig(kode) && forsoeg < PUSH_MAX_FORSOEG;
        }
        if (!igen) console.error("push", kode);
        if (!igen && forsoeg >= PUSH_MAX_FORSOEG) console.error("push", "stop");
        await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, igen ? "igen" : "stop");
      }
    } catch {
      console.error("push", "db");
      if (!afsendt) await gemLeveringSikkert(paamindelse.id, telefon.endpoint, sendt, forsoeg, forsoeg < PUSH_MAX_FORSOEG ? "igen" : "stop");
    }
  }

  let jobsIGang = false;

  async function jobs() {
    if (jobsIGang) return;
    jobsIGang = true;
    try {
      await jobsKoer();
    } finally {
      jobsIGang = false;
    }
  }

  async function jobsKoer() {
    await pool.query(`delete from app.login_failures where until <= now()`);
    await pool.query(`delete from app.sessions where expires <= now()`);
    if (!vapid().ok) return;
    const keys = vapid();
    webpush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);

    // Kun rækker fra tidligere kørsler. En fejl her må ikke stoppe nye påmindelser.
    try {
      await pool.query(`delete from app.push_levering l
        where l.sendt < now() - interval '7 days'
           or not exists (select 1 from public.push_subscriptions s where s.endpoint = l.endpoint)
           or not exists (select 1 from public.paamindelser p where p.id = l.paamindelse_id)`);
      await pool.query(`delete from app.paamindelse_sendt s
        where s.dag < (now() at time zone 'Europe/Copenhagen')::date
           or not exists (select 1 from public.paamindelser p where p.id = s.paamindelse_id)`);
      await pool.query(
        `update app.push_levering set status = 'stop', aendret = now()
         where status = 'sender' and forsoeg >= $1 and aendret <= now() - $2::interval`,
        [PUSH_MAX_FORSOEG, PUSH_MELLEM],
      );
      const igen = await pool.query(
        // Flyttes tiden tidligere, gælder vinduet for den tid, beskeden blev taget for. Ellers kan et åbent vindue stoppe en besked, der ikke er kommet frem.
        `select l.paamindelse_id, l.endpoint, l.sendt, l.forsoeg, l.status, p.user_id,
                case when d.tid is not null and p.tid < d.tid then d.tid else p.tid end as tid,
                p.slags, p.tekst, p.med_ids, p.produkt_ids,
                s.p256dh, s.auth
         from app.push_levering l
         join public.paamindelser p on p.id = l.paamindelse_id
           and date_trunc('milliseconds', p.sendt) is not distinct from date_trunc('milliseconds', l.sendt)
         left join app.paamindelse_sendt d on d.paamindelse_id = p.id
           and d.dag = (now() at time zone 'Europe/Copenhagen')::date
         join public.push_subscriptions s on s.endpoint = l.endpoint and s.user_id = p.user_id
         where l.forsoeg < $1
           and (l.sendt at time zone 'Europe/Copenhagen')::date = (now() at time zone 'Europe/Copenhagen')::date
           and p.aktiv
           and (now() at time zone 'Europe/Copenhagen')::date >= p.start_dato
           and p.hver > 0
           and ((now() at time zone 'Europe/Copenhagen')::date - p.start_dato) % p.hver = 0
           and (
             l.status = 'klar'
             or (
               l.aendret <= now() - $2::interval
               and l.status in ('igen', 'sender')
             )
           )`,
        [PUSH_MAX_FORSOEG, PUSH_MELLEM],
      );
      for (const row of igen.rows) {
        let tagetForsoeg = 0;
        try {
          if (!await indenforVindue(row.tid)) {
            await gemLevering(row.paamindelse_id, row.endpoint, row.sendt, row.forsoeg, "stop");
            continue;
          }
          const text = await tekstFor({ ...row, id: row.paamindelse_id });
          const taget = await pool.query(
            `update app.push_levering set forsoeg = forsoeg + 1, status = 'sender', aendret = now()
             where paamindelse_id = $1 and endpoint = $2
               and date_trunc('milliseconds', sendt) is not distinct from date_trunc('milliseconds', $3::timestamptz)
               and forsoeg = $4 and forsoeg < $5
               and (
                 status = 'klar'
                 or (status in ('igen', 'sender') and aendret <= now() - $6::interval)
               )
             returning forsoeg`,
            [row.paamindelse_id, row.endpoint, row.sendt, row.forsoeg, PUSH_MAX_FORSOEG, PUSH_MELLEM],
          );
          if (!taget.rows.length) continue;
          tagetForsoeg = taget.rows[0].forsoeg;
          await leverTilTelefon(
            { id: row.paamindelse_id, tid: row.tid },
            { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth },
            text,
            row.sendt,
            tagetForsoeg,
          );
        } catch {
          console.error("push", "db");
          if (tagetForsoeg) {
            try {
              await pool.query(
                `update app.push_levering set status = $4, aendret = now()
                 where paamindelse_id = $1 and endpoint = $2
                   and date_trunc('milliseconds', sendt) is not distinct from date_trunc('milliseconds', $3::timestamptz)
                   and status = 'sender'`,
                [row.paamindelse_id, row.endpoint, row.sendt, tagetForsoeg < PUSH_MAX_FORSOEG ? "igen" : "stop"],
              );
            } catch {
              console.error("push", "db");
            }
          }
        }
      }
    } catch {
      console.error("push", "db");
    }

    let due;
    try {
      due = await pool.query(`select * from public.paamindelser_nu()`);
    } catch {
      console.error("push", "db");
      return;
    }
    for (const row of due.rows) {
      try {
        const text = await tekstFor(row);
        const client = await pool.connect();
        let broken = false;
        const onError = (error) => {
          broken = true;
          console.error("push", error && error.code ? String(error.code) : "db");
        };
        client.on("error", onError);
        let sendt = null;
        const egne = [];
        try {
          await client.query("begin");
          const claimed = await client.query(
            // pg læser tiden i hele millisekunder, men databasen gemmer mikrosekunder. Uden afrunding matcher den aldrig igen.
            `update public.paamindelser set sendt = now()
             where id = $1
               and date_trunc('milliseconds', sendt) is not distinct from $2
               and tid is not distinct from $3::time
             returning sendt`,
            [row.id, row.sendt, row.tid],
          );
          if (!claimed.rows.length) {
            await client.query("rollback");
          } else {
            sendt = claimed.rows[0].sendt;
            await client.query(
              `insert into app.paamindelse_sendt (paamindelse_id, dag, tid)
               values ($1, (now() at time zone 'Europe/Copenhagen')::date, $2::time)
               on conflict (paamindelse_id) do update set dag = excluded.dag, tid = excluded.tid`,
              [row.id, row.tid],
            );
            const telefoner = await client.query(
              `select endpoint, p256dh, auth from public.push_subscriptions where user_id = $1`,
              [row.user_id],
            );
            // Telefonen står som klar, indtil den tages atomart lige før afsendelsen.
            for (const telefon of telefoner.rows) {
              const start = await client.query(
                `insert into app.push_levering (paamindelse_id, endpoint, sendt, forsoeg, status, aendret)
                 values ($1, $2, $3, 0, 'klar', now())
                 on conflict do nothing
                 returning endpoint`,
                [row.id, telefon.endpoint, sendt],
              );
              if (start.rows.length) egne.push(telefon);
            }
            await client.query("commit");
          }
        } catch {
          broken = true;
          sendt = null;
          egne.length = 0;
          try { await client.query("rollback"); } catch { console.error("push", "db"); }
          console.error("push", "db");
        } finally {
          client.release(broken || undefined);
          client.removeListener("error", onError);
        }
        if (!sendt) continue;
        for (const telefon of egne) {
          try {
            if (!await afsendelseGaelder(row.id, sendt, row.tid)) {
              await pool.query(
                `update app.push_levering set status = 'stop', aendret = now()
                 where paamindelse_id = $1
                   and date_trunc('milliseconds', sendt) is not distinct from date_trunc('milliseconds', $2::timestamptz)
                   and status in ('klar', 'sender', 'igen')`,
                [row.id, sendt],
              );
              break;
            }
            const taget = await pool.query(
              `update app.push_levering set forsoeg = 1, status = 'sender', aendret = now()
               where paamindelse_id = $1 and endpoint = $2
                 and date_trunc('milliseconds', sendt) is not distinct from date_trunc('milliseconds', $3::timestamptz)
                 and status = 'klar' and forsoeg = 0
               returning forsoeg`,
              [row.id, telefon.endpoint, sendt],
            );
            if (!taget.rows.length) continue;
            await leverTilTelefon(row, telefon, text, sendt, 1);
          } catch {
            console.error("push", "db");
          }
        }
      } catch {
        console.error("push", "db");
      }
    }
  }

  return { handler, setup, jobs, sendTo };
}

async function selfTest() {
  if (!canSee("a", "a", [])) throw new Error("egen");
  if (canSee("a", "b", [])) throw new Error("fremmed");
  if (!canSee("a", "b", [{ owner: "b", grantee: "a" }])) throw new Error("fuldmagt");
  if (canSee("", "a", [])) throw new Error("tom");
  if (!idList(["abc_12"])) throw new Error("liste");
  if (idList(["../x"])) throw new Error("liste-nej");
  if (!safeId("abc_12")) throw new Error("id");
  if (safeId("../x")) throw new Error("sti");
  if (!safeUuid("11111111-1111-1111-1111-111111111111")) throw new Error("uuid");
  if (safeUuid("ikke")) throw new Error("uuid-nej");
  if (!sameOrigin({ headers: { origin: "https://app.example", host: "app.example" } })) throw new Error("origin");
  if (sameOrigin({ headers: { origin: "https://ond.example", host: "app.example" } })) throw new Error("fremmed-origin");
  if (sameOrigin({ headers: { host: "app.example" } })) throw new Error("uden-origin");
  if (namedProxy("10.0.0.2")) throw new Error("proxy-uden-liste");
  const log = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(" "));
  try {
    process.env.TRUSTED_PROXIES = "10.0.5.0/24, 100.64.0.0/10, fd00::/8, 0.0.0.0/0, vrøvl, 10.0.0.1/33";
    if (!namedProxy("10.0.5.9") || !namedProxy("::ffff:100.100.1.1") || !namedProxy("fd00::12")) throw new Error("cidr");
    if (namedProxy("10.0.6.1") || namedProxy("8.8.8.8") || namedProxy("10.0.0.1") || namedProxy("")) throw new Error("cidr-nej");
    if (lines.length !== 3) throw new Error("cidr-log");
    process.env.TRUST_PROXY = "1";
    const stranger = { headers: { "x-forwarded-proto": "https" }, socket: { remoteAddress: "192.168.9.9" } };
    httpsRequest(stranger);
    httpsRequest(stranger);
    if (lines.filter((line) => line.includes("192.168.9.9")).length !== 1) throw new Error("proxy-advarsel");
  } finally {
    console.error = log;
    delete process.env.TRUST_PROXY;
  }
  const noKeys = vapid({ VAPID_PUBLIC_KEY: "B".repeat(87), VAPID_PRIVATE_KEY: "a".repeat(43) });
  if (noKeys.ok || noKeys.problems.join() !== "VAPID_SUBJECT") throw new Error("vapid-mangler");
  const testEnv = { VAPID_PUBLIC_KEY: "B".repeat(87), VAPID_PRIVATE_KEY: "a".repeat(43), VAPID_SUBJECT: "mailto:a@b.dk" };
  if (!vapid(testEnv).ok) throw new Error("vapid");
  const configFile = fs.readFileSync(path.join(ROOT, "config.js"), "utf8");
  if (!publicConfig(configFile, testEnv).includes(`vapidPublicKey: '${"B".repeat(87)}'`)) throw new Error("config-nøgle");
  if (!publicConfig(configFile, {}).includes("vapidPublicKey: ''")) throw new Error("config-uden-nøgle");
  process.env.TRUSTED_PROXIES = "10.0.0.2,172.17.0.2,10.0.0.1";
  if (!namedProxy("::ffff:10.0.0.2") || namedProxy("172.18.0.1") || namedProxy("8.8.8.8")) throw new Error("proxy-liste");
  if (httpsRequest({ headers: { "x-forwarded-proto": "https" }, socket: { remoteAddress: "10.0.0.2" } })) throw new Error("https-uden-proxy");
  process.env.TRUST_PROXY = "1";
  if (httpsRequest({ headers: { "x-forwarded-proto": "https" }, socket: { remoteAddress: "8.8.8.8" } })) throw new Error("https-spoof");
  if (httpsRequest({ headers: { "x-forwarded-proto": "https" }, socket: { remoteAddress: "172.18.0.1" } })) throw new Error("https-nabo");
  if (!httpsRequest({ headers: { "x-forwarded-proto": "http, https" }, socket: { remoteAddress: "10.0.0.2" } })) throw new Error("https");
  if (httpsRequest({ headers: { "x-forwarded-proto": "https, http" }, socket: { remoteAddress: "172.17.0.2" } })) throw new Error("http");
  const direct = clientKey({ headers: { "x-forwarded-for": "9.9.9.9, 1.2.3.4" }, socket: { remoteAddress: "10.0.0.1" } }, "hemmelig", "a@b.dk");
  delete process.env.TRUST_PROXY;
  const ignored = clientKey({ headers: { "x-forwarded-for": "9.9.9.9, 1.2.3.4" }, socket: { remoteAddress: "10.0.0.1" } }, "hemmelig", "a@b.dk");
  if (direct === ignored) throw new Error("proxy");
  process.env.TRUST_PROXY = "1";
  const spoofed = clientKey({ headers: { "x-forwarded-for": "8.8.8.8, 1.2.3.4" }, socket: { remoteAddress: "10.0.0.1" } }, "hemmelig", "a@b.dk");
  if (spoofed !== direct) throw new Error("spoof");
  const publicPeer = clientKey({ headers: { "x-forwarded-for": "9.9.9.9, 1.2.3.4" }, socket: { remoteAddress: "8.8.8.8" } }, "hemmelig", "a@b.dk");
  if (publicPeer === direct) throw new Error("offentlig-peer");
  const other = clientKey({ headers: { "x-forwarded-for": "8.8.8.8, 1.2.3.4" }, socket: { remoteAddress: "10.0.0.1" } }, "hemmelig", "c@d.dk");
  if (other === direct) throw new Error("mail");
  delete process.env.TRUST_PROXY;
  delete process.env.TRUSTED_PROXIES;
  if (!loginEmail("a@b.dk") || loginEmail("ikke") || loginEmail("a".repeat(80) + "@b.dk")) throw new Error("mail-form");
  if (!pushEndpoint("https://fcm.googleapis.com/fcm/send/abc")) throw new Error("push");
  if (pushEndpoint("https://127.0.0.1/push")) throw new Error("push-ip");
  if (pushEndpoint("https://ond.example/push")) throw new Error("push-fremmed");
  if (!reminderBody({ tekst: "Morgen", slags: "medicin" }, ["Pinex 500 mg"]).includes("Pinex 500 mg")) throw new Error("tekst");
  if (!reminderBody({ slags: "doseringsaeske" }, []).includes("doseringsæsken")) throw new Error("æske");
  const lang = reminderBody({ slags: "medicin" }, ["Pinex " + "tablet ".repeat(40) + "500 mg"]);
  if (!lang.includes("…") || !lang.endsWith(PUSH_KLIPPET) || /500 m…|table…/.test(lang)) throw new Error("klip");
  const fritekst = reminderBody({ tekst: "Morgen ".repeat(20), slags: "medicin" }, ["Pinex"]);
  if (!fritekst.includes("…") || !fritekst.endsWith(PUSH_KLIPPET)) throw new Error("fritekst");
  const seen = [];
  const write = console.error;
  console.error = (...args) => seen.push(args.map(String).join(" "));
  try {
    const noisy = new EventEmitter();
    watchPool(noisy);
    noisy.emit("error", Object.assign(new Error("super-secret-db"), { code: "57P01" }));
  } finally {
    console.error = write;
  }
  if (!seen.some((line) => line.includes("57P01"))) throw new Error("pool-log");
  if (seen.some((line) => line.includes("super-secret-db"))) throw new Error("pool-hemmelig");
  process.env.TRUST_PROXY = "1";
  process.env.TRUSTED_PROXIES = "10.0.0.2";
  const secret = "0123456789abcdef0123456789abcdef";
  const sid = "a".repeat(48);
  const loginKey = clientKey({
    headers: { "x-forwarded-for": "" },
    socket: { remoteAddress: "10.0.0.2" },
  }, secret, "a@b.dk");
  async function passwordCall(body, match, tries = 1) {
    const writes = [];
    const pool = {
      async query(sql, params) {
        if (sql.includes("from app.sessions")) return { rows: [{ id: "11111111-1111-1111-1111-111111111111", email: "a@b.dk", name: "A" }] };
        if (sql.includes("from public.fuldmagt")) return { rows: [] };
        if (sql.includes("count(*)")) return { rows: [{ n: 0 }] };
        if (sql.includes("select 1 from app.login_failures")) return { rows: [] };
        if (sql.includes("where until")) return { rows: [] };
        if (sql.includes("insert into app.login_failures")) { writes.push(params[0]); return { rows: [{ n: tries }] }; }
        if (sql.includes("extensions.crypt")) return { rows: match ? [{ ok: 1 }] : [] };
        return { rows: [] };
      },
    };
    const payload = Buffer.from(JSON.stringify(body));
    const req = {
      method: "POST",
      url: "/api/password",
      headers: {
        host: "app.example", origin: "https://app.example", "content-type": "application/json",
        "x-forwarded-proto": "https", cookie: "sid=" + sid,
      },
      socket: { remoteAddress: "10.0.0.2" },
      async *[Symbol.asyncIterator]() { yield payload; },
    };
    const res = { status: 0, body: "", writeHead(status, headers) { this.status = status; this.headers = headers; }, end(value) { this.body = value; } };
    await createApp(pool, secret).handler(req, res);
    return { status: res.status, body: JSON.parse(res.body || "{}"), writes, cookie: res.headers["set-cookie"] || "" };
  }
  const missing = await passwordCall({ password: "ny-kode-1234" }, true);
  if (missing.status !== 403 || missing.writes[0] !== loginKey) throw new Error("uden-kode");
  const wrong = await passwordCall({ current_password: "forkert", password: "ny-kode-1234" }, false);
  if (wrong.status !== 403 || wrong.writes[0] !== loginKey) throw new Error("forkert-kode");
  const array = await passwordCall({ current_password: ["rigtig"], password: "ny-kode-1234" }, true);
  if (array.status !== 400 || array.writes.length) throw new Error("kode-som-liste");
  if ((await passwordCall({ current_password: "rigtig", password: "ny-kode-1234" }, true, 9)).status !== 429) throw new Error("grænse");
  if ((await passwordCall({ current_password: "rigtig", password: "kort" }, true)).status !== 400) throw new Error("kort-kode");
  if ((await passwordCall({ current_password: "samme-kode-1", password: "samme-kode-1" }, true)).status !== 400) throw new Error("samme-kode");
  const changed = await passwordCall({ current_password: "rigtig", password: "ny-kode-1234" }, true);
  if (changed.status !== 200 || !/^sid=[\w-]{40,}/.test(changed.cookie) || changed.cookie.includes(sid)) throw new Error("nyt-session-id");
  const badRes = { status: 0, writeHead(status) { this.status = status; }, end() {} };
  await createApp({}, secret).handler({ method: "GET", url: "/api/%E0", headers: {}, socket: {} }, badRes);
  if (badRes.status !== 400) throw new Error("ugyldig-adresse");
  const inserts = [];
  const loginPool = {
    async query(sql, params) {
      if (sql.includes("insert into app.login_failures")) inserts.push(params[0]);
      if (sql.includes("from auth.users")) return { rows: [] };
      if (sql.includes("count(*)")) return { rows: [{ n: inserts.length }] };
      if (sql.includes("select 1 from app.login_failures")) return { rows: [] };
      if (sql.includes("select key from app.login_failures")) return { rows: [] };
      return { rows: [] };
    },
  };
  const loginReq = {
    method: "POST", url: "/api/login",
    headers: { host: "app.example", origin: "https://app.example", "content-type": "application/json", "x-forwarded-proto": "https" },
    socket: { remoteAddress: "10.0.0.2" },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ email: "ikke en mail", password: "hemmelig-kode" })); },
  };
  const loginRes = { status: 0, body: "", writeHead(status) { this.status = status; }, end(value) { this.body = value; } };
  await createApp(loginPool, secret).handler(loginReq, loginRes);
  if (loginRes.status !== 401 || inserts.length) throw new Error("mail-uden-række");
  let crypts = 0;
  const fullPool = {
    async query(sql) {
      if (sql.includes("from auth.users")) { crypts += 1; return { rows: [] }; }
      if (sql.includes("count(*)")) return { rows: [{ n: FAILURE_CAP }] };
      if (sql.includes("select 1 from app.login_failures")) return { rows: [] };
      if (sql.includes("select key from app.login_failures")) return { rows: [] };
      if (sql.includes("insert into app.login_failures")) throw new Error("fuld-tabel-skrev");
      return { rows: [] };
    },
  };
  const fullReq = {
    method: "POST", url: "/api/login",
    headers: { host: "app.example", origin: "https://app.example", "content-type": "application/json", "x-forwarded-proto": "https" },
    socket: { remoteAddress: "10.0.0.2" },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ email: "ny@b.dk", password: "hemmelig-kode" })); },
  };
  const fullRes = { status: 0, writeHead(status) { this.status = status; }, end() {} };
  await createApp(fullPool, secret).handler(fullReq, fullRes);
  if (fullRes.status !== 429 || crypts) throw new Error("fuld-tabel");
  delete process.env.TRUST_PROXY;
  delete process.env.TRUSTED_PROXIES;
  console.log("ok");
}

if (process.argv[2] === "--test") {
  selfTest().catch((error) => { console.error(error); process.exit(1); });
} else if (process.argv[1] && process.argv[1].endsWith("server.mjs")) {
  const secret = process.env.SESSION_SECRET || "";
  const dbUrl = process.env.DATABASE_URL || "";
  if (secret.length < 32 || !dbUrl) {
    console.error("SESSION_SECRET og DATABASE_URL skal sættes i miljøet.");
    process.exit(1);
  }
  const pool = new pg.Pool({ connectionString: dbUrl, max: 5, statement_timeout: 10000 });
  watchPool(pool);
  const app = createApp(pool, secret);
  const push = vapid();
  console.log(push.ok ? "push: slået til" : `push: slået fra (mangler eller ugyldig: ${push.problems.join(", ")})`);
  app.setup().then(() => {
    const port = Number(process.env.PORT || 3000);
    http.createServer((req, res) => {
      Promise.resolve(app.handler(req, res)).catch((error) => {
        const status = error.status || 500;
        if (status === 500) console.error("kald", error && error.code ? error.code : "fejl");
        json(res, status, { error: status === 500 ? "Fejl." : error.message });
      });
    }).listen(port, "0.0.0.0");
    setInterval(() => app.jobs().catch((error) => console.error("job", error && error.code ? error.code : "fejl")), 60_000).unref();
  }).catch((error) => {
    console.error("Kunne ikke starte.");
    process.exit(1);
  });
}
