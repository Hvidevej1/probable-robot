// Hyldest-tjeneste. Browseren taler kun med denne proces.
// Databasenøgler og sessionshemmelighed ligger i miljøet og sendes aldrig ud.
// Erstatter Supabase Auth, PostgREST og Edge Functions for Hyldest.

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { bogopslag } from "./bogopslag.mjs";

pg.types.setTypeParser(1082, (v) => v);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = process.env.HYLDEST_DATA || path.join(ROOT, "data");
const DAY = 24 * 60 * 60;
const MAX_BODY = 60_000_000;
const PUBLIC = new Set([
  "index.html", "admin.html", "app.js", "admin.js", "store.js", "config.js", "style.css",
  "faelles.js", "isbn.js", "ebog-meta.js", "manifest.webmanifest",
  "icon-192.png", "icon-512.png", "icon.svg", "apple-touch-icon.png",
  "ai-opsaetning.html", "hjemmeskaerm.html",
]);

const FELTER = ["isbn", "titel", "undertitel", "originaltitel", "forfattere", "forlag", "udgivet", "udgave", "format", "sider", "sprog",
  "serie", "serie_nr", "beskrivelse", "cover", "hylde", "laesestatus", "laest_dato", "bedoemmelse", "noter", "tags", "kilde"];

const LOGIN_EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,189}\.[a-z]{2,24}$/;

function token(n = 32) {
  return crypto.randomBytes(n).toString("base64url");
}

function loginEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return email.length <= 254 && LOGIN_EMAIL.test(email) ? email : "";
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

function checkScrypt(password, stored) {
  const [algo, saltB64, hashB64] = String(stored || "").split("$");
  if (algo !== "scrypt" || !saltB64 || !hashB64) return false;
  const salt = Buffer.from(saltB64, "base64url");
  const want = Buffer.from(hashB64, "base64url");
  const got = crypto.scryptSync(password, salt, want.length);
  return crypto.timingSafeEqual(want, got);
}

async function checkPassword(pool, password, stored) {
  const hash = String(stored || "");
  if (hash.startsWith("$2a$") || hash.startsWith("$2b$") || hash.startsWith("$2y$")) {
    const { rows } = await pool.query(`select crypt($1, $2::text) = $2::text as ok`, [password, hash]);
    return !!rows[0]?.ok;
  }
  return checkScrypt(password, hash);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  const host = req.headers.host;
  if (!host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

function namedProxy(address) {
  const ip = String(address || "").replace(/^::ffff:/i, "").toLowerCase();
  if (!ip) return false;
  const allowed = String(process.env.TRUSTED_PROXIES || "").split(",").map((p) => p.trim().toLowerCase().replace(/^::ffff:/, "")).filter(Boolean);
  return allowed.includes(ip) || allowed.includes("*");
}

function behindProxy(req) {
  return process.env.TRUST_PROXY === "1" && namedProxy(req.socket?.remoteAddress);
}

function httpsRequest(req) {
  if (req.socket?.encrypted) return true;
  if (process.env.ALLOW_HTTP === "1") return true;
  if (!behindProxy(req)) return false;
  const parts = String(req.headers["x-forwarded-proto"] || "").split(",").map((p) => p.trim().toLowerCase()).filter(Boolean);
  return parts.at(-1) === "https";
}

function clientAddress(req) {
  if (behindProxy(req)) {
    const parts = String(req.headers["x-forwarded-for"] || "").split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress || "";
}

function clientKey(req, secret, email) {
  return crypto.createHmac("sha256", secret).update(clientAddress(req) + "\n" + String(email || "").toLowerCase()).digest("hex");
}

function cookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

function send(res, status, body, type, extra = {}) {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
    "x-robots-tag": "noindex, nofollow",
    ...extra,
  });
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

function tilRaekke(b) {
  const r = {};
  for (const f of FELTER) if (f in b) r[f] = b[f] === "" || b[f] === undefined ? null : b[f];
  r.forfattere = (b.forfattere || []).filter(Boolean).map(String).slice(0, 30);
  r.tags = (b.tags || []).filter(Boolean).map(String).slice(0, 50);
  r.sider = b.sider ? Number(b.sider) || null : null;
  r.bedoemmelse = b.bedoemmelse ? Number(b.bedoemmelse) : null;
  r.titel = ((b.titel || "").trim() || "Uden titel").slice(0, 500);
  if (r.cover) {
    const c = String(r.cover);
    if (!/^https:\/\//i.test(c) && !/^data:image\/(jpeg|png|webp);base64,/i.test(c)) r.cover = null;
    else if (c.length > 400000) r.cover = null;
  }
  return r;
}

function mime(name) {
  if (name.endsWith(".js") || name.endsWith(".mjs")) return "text/javascript; charset=utf-8";
  if (name.endsWith(".css")) return "text/css; charset=utf-8";
  if (name.endsWith(".html")) return "text/html; charset=utf-8";
  if (name.endsWith(".webmanifest")) return "application/manifest+json";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".svg")) return "image/svg+xml";
  if (name.endsWith(".wasm")) return "application/wasm";
  return "application/octet-stream";
}

async function createApp(pool, secret) {
  const schema = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "schema.sql"), "utf8");
  await pool.query(schema);
  fs.mkdirSync(path.join(DATA, "eboeger"), { recursive: true });

  const adminEmail = loginEmail(process.env.HYLDEST_ADMIN_EMAIL);
  const adminPass = String(process.env.HYLDEST_ADMIN_PASSWORD || "");
  if (adminEmail && adminPass.length >= 8) {
    const exists = await pool.query(`select 1 from app.users where email = $1`, [adminEmail]);
    if (!exists.rows.length) {
      const id = crypto.randomUUID();
      await pool.query(`insert into app.users (id, email, password_hash) values ($1, $2, $3)`, [id, adminEmail, hashPassword(adminPass)]);
      await pool.query(
        `insert into profiles (id, navn, rolle, email, ai_tilladt) values ($1, $2, 'admin', $3, true)`,
        [id, process.env.HYLDEST_ADMIN_NAME || "Admin", adminEmail],
      );
      console.log("første admin oprettet:", adminEmail);
    }
  }

  function sessionCookie(sid, secure) {
    const flags = [`sid=${encodeURIComponent(sid)}`, "HttpOnly", "SameSite=Strict", "Path=/", `Max-Age=${DAY}`];
    if (secure) flags.push("Secure");
    return flags.join("; ");
  }

  async function userBySession(req) {
    const sid = cookie(req, "sid");
    if (!/^[A-Za-z0-9_-]{40,80}$/.test(sid)) return null;
    const { rows } = await pool.query(
      `select u.id, u.email, p.navn, p.rolle, p.ai_tilladt
       from app.sessions s
       join app.users u on u.id = s.user_id
       join profiles p on p.id = u.id
       where s.id = $1 and s.expires > now()`,
      [sid],
    );
    return rows[0] || null;
  }

  async function erAdmin(me) {
    return me?.rolle === "admin";
  }

  async function noteFailure(key) {
    await pool.query(
      `insert into app.login_failures (key, n, until) values ($1, 1, now() + interval '15 minutes')
       on conflict (key) do update set n = case when app.login_failures.until < now() then 1 else app.login_failures.n + 1 end,
         until = now() + interval '15 minutes'`,
      [key],
    );
  }

  async function login(req, res, body) {
    if (!httpsRequest(req)) return json(res, 400, { fejl: "Login kræver en krypteret forbindelse." });
    const email = loginEmail(body.email);
    const password = String(body.password || "");
    if (!email || !password || password.length > 200) return json(res, 401, { fejl: "Forkert e-mail eller adgangskode." });
    const key = clientKey(req, secret, email);
    const limited = await pool.query(`select 1 from app.login_failures where key = $1 and until > now() and n >= 8`, [key]);
    if (limited.rows.length) return json(res, 429, { fejl: "For mange forsøg. Vent et kvarter." });
    const found = await pool.query(`select id, password_hash from app.users where email = $1`, [email]);
    if (!found.rows.length || !(await checkPassword(pool, password, found.rows[0].password_hash))) {
      await noteFailure(key);
      return json(res, 401, { fejl: "Forkert e-mail eller adgangskode." });
    }
    await pool.query(`delete from app.login_failures where key = $1`, [key]);
    await pool.query(`update app.users set last_sign_in_at = now() where id = $1`, [found.rows[0].id]);
    const sid = token();
    await pool.query(`insert into app.sessions (id, user_id, expires) values ($1, $2, now() + interval '24 hours')`, [sid, found.rows[0].id]);
    return json(res, 200, { ok: true }, { "set-cookie": sessionCookie(sid, httpsRequest(req)) });
  }

  async function acceptInvite(req, res, body) {
    const invite = String(body.token || "").trim();
    const password = String(body.password || "");
    if (!invite || invite.length < 20) return json(res, 400, { fejl: "Ugyldigt invitationslink." });
    if (password.length < 8 || password.length > 200) return json(res, 400, { fejl: "Adgangskoden skal være mindst 8 tegn." });
    const { rows } = await pool.query(`select * from invitationer where token = $1 and brugt is null`, [invite]);
    if (!rows.length) return json(res, 404, { fejl: "Invitationen findes ikke eller er brugt." });
    const inv = rows[0];
    const id = crypto.randomUUID();
    await pool.query(`insert into app.users (id, email, password_hash, last_sign_in_at) values ($1, $2, $3, now())`, [id, inv.email, hashPassword(password)]);
    await pool.query(
      `insert into profiles (id, navn, rolle, email) values ($1, $2, $3, $4)`,
      [id, inv.navn || inv.email.split("@")[0], inv.rolle, inv.email],
    );
    await pool.query(`update invitationer set brugt = now(), token = null where email = $1`, [inv.email]);
    const sid = token();
    await pool.query(`insert into app.sessions (id, user_id, expires) values ($1, $2, now() + interval '24 hours')`, [sid, id]);
    return json(res, 200, { ok: true }, { "set-cookie": sessionCookie(sid, httpsRequest(req)) });
  }

  async function logAdmin(adminId, ejer, handling, bog, felter = []) {
    if (!adminId || adminId === ejer) return;
    await pool.query(
      `insert into admin_log (admin, bruger, handling, bog_id, titel, felter) values ($1, $2, $3, $4, $5, $6)`,
      [adminId, ejer, handling, bog?.id || null, bog?.titel || null, felter],
    );
  }

  async function handler(req, res) {
    try {
      const url = new URL(req.url || "/", "http://lokal");
      const pathname = decodeURIComponent(url.pathname);

      if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        return send(res, 200, fs.readFileSync(path.join(ROOT, "index.html")), "text/html; charset=utf-8");
      }
      if (req.method === "GET" && pathname.startsWith("/vendor/")) {
        const file = path.normalize(pathname.slice(1));
        if (!file.startsWith("vendor" + path.sep) && !file.startsWith("vendor/")) {
          return send(res, 404, "Ikke fundet.\n", "text/plain; charset=utf-8");
        }
        const full = path.join(ROOT, file);
        if (!full.startsWith(path.join(ROOT, "vendor") + path.sep) || !fs.existsSync(full)) {
          return send(res, 404, "Ikke fundet.\n", "text/plain; charset=utf-8");
        }
        return send(res, 200, fs.readFileSync(full), mime(file));
      }
      if (req.method === "GET" && PUBLIC.has(pathname.slice(1))) {
        const name = pathname.slice(1);
        return send(res, 200, fs.readFileSync(path.join(ROOT, name)), mime(name));
      }

      if (!pathname.startsWith("/api/")) return send(res, 404, "Ikke fundet.\n", "text/plain; charset=utf-8");

      let body = {};
      if (req.method !== "GET" && req.method !== "HEAD") {
        if (!sameOrigin(req) && req.headers.origin) return json(res, 403, { fejl: "Afvist." });
        body = await readBody(req);
      }

      if (req.method === "POST" && pathname === "/api/login") return login(req, res, body);
      if (req.method === "POST" && pathname === "/api/invite/accept") return acceptInvite(req, res, body);

      // Engangsimport fra Supabase — kræver MIGRATE_TOKEN, ikke session
      if (req.method === "POST" && pathname === "/api/migrate") {
        const secret = process.env.MIGRATE_TOKEN || "";
        if (!secret || body.token !== secret) return json(res, 403, { fejl: "Afvist." });
        const dump = body.dump || {};
        let users = 0, books = 0, ebooks = 0;
        for (const u of dump.users || []) {
          await pool.query(
            `insert into app.users (id, email, password_hash, last_sign_in_at, oprettet)
             values ($1, $2, $3, $4, coalesce($5::timestamptz, now()))
             on conflict (id) do update set email = excluded.email, password_hash = excluded.password_hash,
               last_sign_in_at = excluded.last_sign_in_at`,
            [u.id, u.email, u.password_hash, u.last_sign_in_at || null, u.oprettet || null],
          );
          users++;
        }
        for (const p of dump.profiles || []) {
          await pool.query(
            `insert into profiles (id, navn, rolle, email, ai_tilladt, oprettet)
             values ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()))
             on conflict (id) do update set navn = excluded.navn, rolle = excluded.rolle, email = excluded.email, ai_tilladt = excluded.ai_tilladt`,
            [p.id, p.navn || "", p.rolle === "admin" ? "admin" : "bruger", p.email, !!p.ai_tilladt, p.oprettet || null],
          );
        }
        for (const b of dump.boeger || []) {
          const r = tilRaekke(b);
          await pool.query(
            `insert into boeger (id, ejer, isbn, titel, undertitel, originaltitel, forfattere, forlag, udgivet, udgave, format, sider, sprog, serie, serie_nr, beskrivelse, cover, hylde, laesestatus, laest_dato, bedoemmelse, noter, tags, kilde, oprettet, opdateret)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,coalesce($25::timestamptz, now()), coalesce($26::timestamptz, now()))
             on conflict (id) do update set titel = excluded.titel, forfattere = excluded.forfattere, cover = excluded.cover,
               hylde = excluded.hylde, laesestatus = excluded.laesestatus, laest_dato = excluded.laest_dato, opdateret = excluded.opdateret`,
            [b.id, b.ejer, r.isbn, r.titel, r.undertitel, r.originaltitel, r.forfattere, r.forlag, r.udgivet, r.udgave, r.format, r.sider, r.sprog, r.serie, r.serie_nr, r.beskrivelse, r.cover, r.hylde || "reol", r.laesestatus || "ulaest", r.laest_dato, r.bedoemmelse, r.noter, r.tags, r.kilde, b.oprettet, b.opdateret],
          );
          books++;
        }
        for (const e of dump.eboeger || []) {
          await pool.query(
            `insert into eboeger (bog_id, ejer, sti, format, filnavn, stoerrelse, position, procent, oprettet, opdateret)
             values ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9::timestamptz, now()), coalesce($10::timestamptz, now()))
             on conflict (bog_id) do update set sti = excluded.sti, format = excluded.format, filnavn = excluded.filnavn,
               stoerrelse = excluded.stoerrelse, position = excluded.position, procent = excluded.procent`,
            [e.bog_id, e.ejer, e.sti, e.format, e.filnavn || null, e.stoerrelse || null, e.position || null, e.procent ?? null, e.oprettet, e.opdateret],
          );
          ebooks++;
        }
        await pool.query(`delete from app.users where email = 'hans@hrc-fotos.dk'`);
        await pool.query(`delete from profiles where email = 'hans@hrc-fotos.dk'`);
        return json(res, 200, { ok: true, users, books, ebooks });
      }

      if (req.method === "POST" && pathname === "/api/migrate/fil") {
        const secret = process.env.MIGRATE_TOKEN || "";
        if (!secret || body.token !== secret) return json(res, 403, { fejl: "Afvist." });
        const sti = String(body.sti || "");
        if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(epub|pdf)$/i.test(sti)) return json(res, 400, { fejl: "Ugyldig sti." });
        const data = String(body.data || "");
        if (!data) return json(res, 400, { fejl: "Mangler fil." });
        const full = path.join(DATA, "eboeger", sti);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, Buffer.from(data, "base64"));
        return json(res, 200, { ok: true, bytes: fs.statSync(full).size });
      }

      const me = await userBySession(req);

      if (req.method === "POST" && pathname === "/api/logout") {
        const sid = cookie(req, "sid");
        if (sid) await pool.query(`delete from app.sessions where id = $1`, [sid]);
        return json(res, 200, { ok: true }, { "set-cookie": "sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
      }

      if (req.method === "GET" && pathname === "/api/me") {
        if (!me) return json(res, 401, { fejl: "Ikke logget ind." });
        return json(res, 200, { id: me.id, email: me.email, navn: me.navn, rolle: me.rolle, ai_tilladt: me.ai_tilladt });
      }

      if (!me) return json(res, 401, { fejl: "Ikke logget ind." });

      if (req.method === "POST" && pathname === "/api/password") {
        const password = String(body.password || "");
        if (password.length < 8 || password.length > 200) return json(res, 400, { fejl: "Adgangskoden skal være mindst 8 tegn." });
        await pool.query(`update app.users set password_hash = $2 where id = $1`, [me.id, hashPassword(password)]);
        await pool.query(`delete from app.sessions where user_id = $1 and id <> $2`, [me.id, cookie(req, "sid")]);
        return json(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/profil/navn") {
        const navn = String(body.navn || "").trim().slice(0, 100);
        await pool.query(`update profiles set navn = $2 where id = $1`, [me.id, navn]);
        return json(res, 200, { ok: true, navn });
      }

      // ----- bøger -----
      if (req.method === "GET" && pathname === "/api/boeger") {
        const ejer = String(url.searchParams.get("ejer") || me.id);
        if (ejer !== me.id && !(await erAdmin(me))) return json(res, 403, { fejl: "Kun admin kan åbne andres reol." });
        const { rows } = await pool.query(`select * from boeger where ejer = $1 order by oprettet desc`, [ejer]);
        return json(res, 200, { boeger: rows });
      }

      if (req.method === "POST" && pathname === "/api/boeger") {
        const ejer = String(body.ejer || me.id);
        if (ejer !== me.id && !(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const r = tilRaekke(body);
        const cols = Object.keys(r);
        const vals = cols.map((c) => r[c]);
        const { rows } = await pool.query(
          `insert into boeger (${["ejer", ...cols].join(",")}) values (${["$1", ...cols.map((_, i) => `$${i + 2}`)].join(",")}) returning *`,
          [ejer, ...vals],
        );
        await logAdmin(me.id, ejer, "oprettet", rows[0]);
        return json(res, 200, { bog: rows[0] });
      }

      const bogId = pathname.match(/^\/api\/boeger\/([0-9a-f-]{36})$/i);
      if (bogId) {
        const id = bogId[1];
        const cur = await pool.query(`select * from boeger where id = $1`, [id]);
        if (!cur.rows.length) return json(res, 404, { fejl: "Bogen findes ikke." });
        const bog = cur.rows[0];
        if (bog.ejer !== me.id && !(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });

        if (req.method === "PATCH") {
          const r = tilRaekke(body);
          const cols = Object.keys(r);
          if (!cols.length) return json(res, 200, { bog });
          const sets = cols.map((c, i) => `${c} = $${i + 2}`);
          const { rows } = await pool.query(
            `update boeger set ${sets.join(", ")}, opdateret = now() where id = $1 returning *`,
            [id, ...cols.map((c) => r[c])],
          );
          await logAdmin(me.id, bog.ejer, "rettet", rows[0], cols);
          return json(res, 200, { bog: rows[0] });
        }
        if (req.method === "DELETE") {
          await pool.query(`delete from boeger where id = $1`, [id]);
          await logAdmin(me.id, bog.ejer, "slettet", bog);
          return json(res, 200, { ok: true });
        }
      }

      if (req.method === "POST" && pathname === "/api/boeger/import") {
        const ejer = String(body.ejer || me.id);
        if (ejer !== me.id && !(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const liste = Array.isArray(body.liste) ? body.liste.slice(0, 500) : [];
        let n = 0;
        for (const bog of liste) {
          const r = tilRaekke(bog);
          const cols = Object.keys(r);
          await pool.query(
            `insert into boeger (${["ejer", ...cols].join(",")}) values (${["$1", ...cols.map((_, i) => `$${i + 2}`)].join(",")})`,
            [ejer, ...cols.map((c) => r[c])],
          );
          n++;
        }
        return json(res, 200, { ok: true, antal: n });
      }

      // ----- bogopslag -----
      if (req.method === "POST" && pathname === "/api/bogopslag") {
        const svar = await bogopslag(pool, me, body);
        return json(res, svar.ok === false ? 400 : 200, svar);
      }

      // ----- deling -----
      if (pathname === "/api/deling") {
        if (req.method === "GET") {
          const { rows } = await pool.query(`select token from deling where ejer = $1`, [me.id]);
          return json(res, 200, { token: rows[0]?.token || null });
        }
        if (req.method === "POST") {
          await pool.query(`delete from deling where ejer = $1`, [me.id]);
          const t = token(18);
          await pool.query(`insert into deling (ejer, token) values ($1, $2)`, [me.id, t]);
          return json(res, 200, { token: t });
        }
        if (req.method === "DELETE") {
          await pool.query(`delete from deling where ejer = $1`, [me.id]);
          return json(res, 200, { ok: true });
        }
      }

      if (req.method === "GET" && pathname.startsWith("/api/delt/")) {
        const t = pathname.slice("/api/delt/".length);
        if (t.length < 32) return json(res, 400, { fejl: "Ugyldigt link." });
        const { rows } = await pool.query(
          `select p.navn,
             coalesce(json_agg(json_build_object(
               'titel', b.titel, 'undertitel', b.undertitel, 'forfattere', b.forfattere, 'isbn', b.isbn,
               'udgivet', b.udgivet, 'forlag', b.forlag,
               'cover', case when b.cover ~ '^https://' then b.cover else null end,
               'serie', b.serie, 'serie_nr', b.serie_nr
             ) order by b.udgivet nulls last, b.titel) filter (where b.id is not null), '[]'::json) as boeger
           from deling d
           join profiles p on p.id = d.ejer
           left join boeger b on b.ejer = d.ejer and b.hylde = 'oensket'
           where d.token = $1
           group by p.navn`,
          [t],
        );
        if (!rows.length) return json(res, 404, { fejl: "Linket virker ikke." });
        return json(res, 200, rows[0]);
      }

      // ----- brugere (admin) -----
      if (req.method === "GET" && pathname === "/api/brugere") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Kun en admin kan styre brugere." });
        const [p, i] = await Promise.all([
          pool.query(`select id, navn, rolle, email, oprettet, ai_tilladt from profiles order by oprettet`),
          pool.query(`select email, navn, rolle, oprettet, brugt from invitationer order by oprettet`),
        ]);
        return json(res, 200, { profiler: p.rows, invitationer: i.rows });
      }

      if (req.method === "POST" && pathname === "/api/brugere") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Kun en admin kan styre brugere." });

        if (body.slet) {
          const email = loginEmail(body.slet.email);
          const id = body.slet.id ? String(body.slet.id) : null;
          if (id === me.id) return json(res, 400, { fejl: "Du kan ikke fjerne din egen adgang." });
          if (id) {
            const { rows } = await pool.query(`select rolle, email from profiles where id = $1`, [id]);
            if (!rows.length) return json(res, 404, { fejl: "Brugeren findes ikke." });
            if (rows[0].rolle === "admin") {
              const { rows: c } = await pool.query(`select count(*)::int as n from profiles where rolle = 'admin'`);
              if (c[0].n <= 1) return json(res, 400, { fejl: "Der skal være mindst én admin." });
            }
            await pool.query(`delete from app.users where id = $1`, [id]);
            if (rows[0].email) await pool.query(`delete from invitationer where email = $1`, [rows[0].email]);
            return json(res, 200, { ok: true });
          }
          if (email) {
            await pool.query(`delete from invitationer where email = $1`, [email]);
            return json(res, 200, { ok: true });
          }
          return json(res, 400, { fejl: "Mangler oplysninger." });
        }

        const i = body.inviter;
        if (!i) return json(res, 400, { fejl: "Mangler oplysninger." });
        const email = loginEmail(i.email);
        if (!email) return json(res, 400, { fejl: "Skriv en gyldig e-mail." });
        const rolle = i.rolle === "admin" ? "admin" : "bruger";
        const navn = String(i.navn || "").trim().slice(0, 100) || null;
        const findes = await pool.query(`select id from app.users where email = $1`, [email]);
        if (findes.rows.length && !body.igen) return json(res, 409, { fejl: "Den e-mail har allerede en bruger." });
        const inviteToken = token(24);
        await pool.query(
          `insert into invitationer (email, rolle, navn, inviteret_af, token, brugt)
           values ($1, $2, $3, $4, $5, null)
           on conflict (email) do update set rolle = excluded.rolle, navn = excluded.navn, token = excluded.token, brugt = null, oprettet = now()`,
          [email, rolle, navn, me.id, inviteToken],
        );
        const base = process.env.HYLDEST_URL || `https://${req.headers.host}`;
        const link = `${base}/#invite=${inviteToken}`;
        return json(res, 200, { ok: true, mail: false, link, fejl: "Mail er ikke sat op endnu. Send linket selv." });
      }

      if (req.method === "POST" && pathname === "/api/brugere/navn") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        await pool.query(`update profiles set navn = $2 where id = $1`, [body.id, String(body.navn || "").trim().slice(0, 100)]);
        return json(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/brugere/rolle") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const rolle = body.rolle === "admin" ? "admin" : "bruger";
        if (body.id === me.id && rolle !== "admin") {
          const { rows: c } = await pool.query(`select count(*)::int as n from profiles where rolle = 'admin'`);
          if (c[0].n <= 1) return json(res, 400, { fejl: "Der skal være mindst én admin." });
        }
        await pool.query(`update profiles set rolle = $2 where id = $1`, [body.id, rolle]);
        return json(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/brugere/ai") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        await pool.query(`update profiles set ai_tilladt = $2 where id = $1`, [body.id, !!body.til]);
        return json(res, 200, { ok: true });
      }

      if (req.method === "GET" && pathname === "/api/admin/oversigt") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const { rows } = await pool.query(
          `select p.id, p.navn, p.email, p.rolle, p.oprettet, u.last_sign_in_at as sidst_logget_ind,
             count(b.id)::bigint as boeger,
             count(b.id) filter (where b.hylde = 'reol')::bigint as paa_reolen,
             count(b.id) filter (where b.laesestatus = 'laest')::bigint as laest,
             count(b.id) filter (where b.laesestatus = 'laest' and extract(year from b.laest_dato) = extract(year from now()))::bigint as laest_i_aar,
             count(b.id) filter (where b.laesestatus in ('skal_laeses', 'laeser'))::bigint as vil_laese,
             count(b.id) filter (where b.hylde = 'oensket')::bigint as oenskes_koebt,
             coalesce(sum(b.sider) filter (where b.laesestatus = 'laest'), 0)::bigint as sider_laest,
             max(b.opdateret) as sidst_aktiv
           from profiles p
           left join app.users u on u.id = p.id
           left join boeger b on b.ejer = p.id
           group by p.id, u.last_sign_in_at
           order by p.navn`,
        );
        return json(res, 200, { oversigt: rows });
      }

      if (req.method === "GET" && pathname === "/api/admin/log") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const { rows } = await pool.query(`select tid, admin, bruger, handling, titel, felter from admin_log order by tid desc limit 300`);
        return json(res, 200, { log: rows });
      }

      if (req.method === "GET" && pathname === "/api/admin/ai-forbrug") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const { rows } = await pool.query(`select tid, bruger, model, input_tokens, output_tokens, cache_laes, cache_skriv, pris_usd, resultat, forslag, ms from ai_forbrug order by tid desc limit 5000`);
        return json(res, 200, { forbrug: rows });
      }

      if (req.method === "GET" && pathname === "/api/admin/ai-budget") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const { rows } = await pool.query(
          `with m as (select (date_trunc('month', now() at time zone 'Europe/Copenhagen') at time zone 'Europe/Copenhagen') as start)
           select coalesce((select sum(pris_usd) from ai_forbrug, m where tid >= m.start), 0)::numeric as forbrugt,
                  (select ai_graense_usd from app_indstillinger where id = 1) as graense,
                  (select start from m) as maaned_start`,
        );
        return json(res, 200, rows[0] || { forbrugt: 0, graense: 3, maaned_start: null });
      }

      if (req.method === "POST" && pathname === "/api/admin/ai-graense") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const v = Math.min(1000, Math.max(0, Number(body.usd) || 0));
        await pool.query(`update app_indstillinger set ai_graense_usd = $1, opdateret = now() where id = 1`, [v]);
        return json(res, 200, { graense: v });
      }

      if (req.method === "GET" && pathname === "/api/admin/beskeder") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        const { rows } = await pool.query(`select id, tid, type, noegle, tekst, set_af, set_tid from admin_beskeder order by tid desc limit 50`);
        return json(res, 200, { beskeder: rows });
      }

      if (req.method === "POST" && pathname === "/api/admin/beskeder/marker") {
        if (!(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });
        await pool.query(`update admin_beskeder set set_af = $2, set_tid = now() where id = $1`, [Number(body.id), me.id]);
        return json(res, 200, { ok: true });
      }

      // ----- e-bøger (filer på disk) -----
      if (req.method === "GET" && pathname === "/api/eboeger") {
        const { rows } = await pool.query(
          `select e.bog_id, e.format, e.filnavn, e.stoerrelse, e.position, e.procent, b.titel
           from eboeger e join boeger b on b.id = e.bog_id
           where e.ejer = $1 or b.ejer = $1
           order by e.opdateret desc`,
          [me.id],
        );
        return json(res, 200, { eboeger: rows });
      }

      const ebogId = pathname.match(/^\/api\/eboeger\/([0-9a-f-]{36})(?:\/(fil|position))?$/i);
      if (ebogId) {
        const id = ebogId[1];
        const del = ebogId[2] || "";
        const cur = await pool.query(
          `select e.*, b.ejer as bog_ejer from eboeger e join boeger b on b.id = e.bog_id where e.bog_id = $1`,
          [id],
        );
        const bog = await pool.query(`select * from boeger where id = $1`, [id]);
        if (!bog.rows.length) return json(res, 404, { fejl: "Bogen findes ikke." });
        if (bog.rows[0].ejer !== me.id && !(await erAdmin(me))) return json(res, 403, { fejl: "Afvist." });

        if (req.method === "GET" && !del) {
          if (!cur.rows.length) return json(res, 200, { ebog: null });
          const e = cur.rows[0];
          return json(res, 200, { ebog: { bog_id: e.bog_id, format: e.format, filnavn: e.filnavn, position: e.position, procent: e.procent, sti: e.sti } });
        }

        if (req.method === "GET" && del === "fil") {
          if (!cur.rows.length) return json(res, 404, { fejl: "Ingen e-bog." });
          const full = path.join(DATA, "eboeger", cur.rows[0].sti);
          if (!full.startsWith(path.join(DATA, "eboeger") + path.sep) || !fs.existsSync(full)) {
            return json(res, 404, { fejl: "Filen mangler." });
          }
          const buf = fs.readFileSync(full);
          const type = cur.rows[0].format === "pdf" ? "application/pdf" : "application/epub+zip";
          return send(res, 200, buf, type, { "content-disposition": `inline; filename="${(cur.rows[0].filnavn || "bog").replace(/"/g, "")}"` });
        }

        if (req.method === "POST" && !del) {
          const format = body.format === "pdf" ? "pdf" : body.format === "epub" ? "epub" : "";
          if (!format) return json(res, 400, { fejl: "Kun PDF eller EPUB." });
          const data = String(body.data || "");
          if (!data || data.length > 70_000_000) return json(res, 413, { fejl: "Filen er for stor." });
          const ejer = bog.rows[0].ejer;
          const sti = `${ejer}/${id}.${format}`;
          const dir = path.join(DATA, "eboeger", ejer);
          fs.mkdirSync(dir, { recursive: true });
          const full = path.join(DATA, "eboeger", sti);
          fs.writeFileSync(full, Buffer.from(data, "base64"));
          const filnavn = String(body.filnavn || `bog.${format}`).slice(0, 200);
          const stoerrelse = fs.statSync(full).size;
          await pool.query(
            `insert into eboeger (bog_id, ejer, sti, format, filnavn, stoerrelse, oprettet, opdateret)
             values ($1, $2, $3, $4, $5, $6, now(), now())
             on conflict (bog_id) do update set sti = excluded.sti, format = excluded.format, filnavn = excluded.filnavn,
               stoerrelse = excluded.stoerrelse, opdateret = now()`,
            [id, ejer, sti, format, filnavn, stoerrelse],
          );
          return json(res, 200, { ok: true, sti, stoerrelse });
        }

        if (req.method === "POST" && del === "position") {
          if (!cur.rows.length) return json(res, 404, { fejl: "Ingen e-bog." });
          await pool.query(
            `update eboeger set position = $2, procent = $3, opdateret = now() where bog_id = $1`,
            [id, body.position == null ? null : String(body.position).slice(0, 2000), body.procent == null ? null : Number(body.procent)],
          );
          return json(res, 200, { ok: true });
        }

        if (req.method === "DELETE") {
          if (cur.rows.length) {
            const full = path.join(DATA, "eboeger", cur.rows[0].sti);
            if (full.startsWith(path.join(DATA, "eboeger") + path.sep) && fs.existsSync(full)) {
              const others = await pool.query(`select 1 from eboeger where sti = $1 and bog_id <> $2 limit 1`, [cur.rows[0].sti, id]);
              if (!others.rows.length) fs.unlinkSync(full);
            }
            await pool.query(`delete from eboeger where bog_id = $1`, [id]);
          }
          return json(res, 200, { ok: true });
        }
      }

      return json(res, 404, { fejl: "Ukendt kald." });
    } catch (error) {
      console.error("hyldest", error);
      return json(res, error.status || 500, { fejl: error.status ? error.message : "Noget gik galt." });
    }
  }

  return handler;
}

async function main() {
  const url = process.env.DATABASE_URL;
  const secret = process.env.SESSION_SECRET;
  if (!url) throw new Error("DATABASE_URL mangler");
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET skal være mindst 32 tegn");
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on("error", (e) => console.error("database", e.code || "lukket"));
  const handler = await createApp(pool, secret);
  const port = Number(process.env.PORT || 3000);
  http.createServer(handler).listen(port, () => console.log(`hyldest på :${port}`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

export { createApp, hashPassword, checkPassword, loginEmail };
