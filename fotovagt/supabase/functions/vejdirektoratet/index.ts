// Supabase Edge Function "vejdirektoratet": henter Datex II-feed 1206 højst én gang i minuttet
// og lægger uheld og trafikbegivenheder ind som hændelser. Pushover kører videre ved siden af.
//
// Kaldes af databasen hvert minut med { hent: true } og headeren x-fotovagt-secret
// (se supabase/datex.sql). "Verify JWT" skal være slået FRA.
//
// Hemmeligheder under Edge Functions -> Secrets (aldrig i koden):
//   VD_CLIENT_ID      servicekonto-ID, samme værdi som Client ID
//   VD_CLIENT_SECRET  adgangskoden fra servicekontoen
//   VD_TENANT_ID      Tenant ID fra boksen Service på datasæt 1206
//   VD_TOKEN_URL      valgfri. Ellers bygges den af Tenant ID.
//   VD_DOWNLOAD_URL   valgfri. Ellers bruges feed 1206.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import { erStatsvej, findEksisterende, muligDatex, parseFil } from "./datex.js";

// Pushover kan komme før Vejdirektoratet. Vent så længe, før en statsvej-hændelse
// lukkes, bare fordi den ikke står i Datex-filen endnu.
const STATSVEJ_GRACE_MS = 20 * 60e3;

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const DOWNLOAD = "https://distribution.dataudveksler.app.vd.dk/api/dataset/1206/latest/DatexII";
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

let nøgle = { token: "", udløb: 0 };

async function adgangstoken() {
  if (nøgle.token && nøgle.udløb > Date.now() + 60_000) return nøgle.token;
  const id = Deno.env.get("VD_CLIENT_ID") || "";
  const secret = Deno.env.get("VD_CLIENT_SECRET") || "";
  const tenant = Deno.env.get("VD_TENANT_ID") || "";
  const tokenUrl = Deno.env.get("VD_TOKEN_URL") || (tenant ? `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token` : "");
  if (!id || !secret || !tokenUrl) throw new Error("Mangler VD_CLIENT_ID, VD_CLIENT_SECRET eller VD_TENANT_ID");
  const r = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: id,
      scope: `${id}/.default`,
      client_secret: secret,
      grant_type: "client_credentials",
    }),
  });
  const svar = await r.json().catch(() => ({}));
  if (!r.ok || !svar.access_token) throw new Error(`Login til Vejdirektoratet fejlede (${r.status})`);
  nøgle = { token: String(svar.access_token), udløb: Date.now() + (Number(svar.expires_in) || 3600) * 1000 };
  return nøgle.token;
}

async function hentXml() {
  const url = Deno.env.get("VD_DOWNLOAD_URL") || DOWNLOAD;
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${await adgangstoken()}`, Accept: "application/xml", "User-Agent": "Fotovagt/1.0" },
  });
  if (!r.ok) throw new Error(`Feed 1206 svarede ${r.status}`);
  const xml = await r.text();
  if (!xml.includes("SituationPublication")) throw new Error("Svaret var ikke Datex II");
  return xml;
}

async function log(haendelseId: string, handling: string) {
  await db.from("logbog").insert({ haendelse_id: haendelseId, handling });
}

// Genåbn kun, når det var Datex, der lukkede. En lukning fra kontoret eller fotografen bliver stående.
async function datexLukkede(haendelseId: string) {
  const { data: logs } = await db.from("logbog").select("handling").eq("haendelse_id", haendelseId).order("tid", { ascending: false }).limit(30);
  const seneste = (logs ?? []).find((l) => /^(lukket automatisk|lukket:|afsluttede opgaven|satte hændelsen til)/i.test(l.handling || ""));
  return !!seneste && /^(lukket: Vejdirektoratet meldte uheldet ophørt|lukket: ingen melding hos Vejdirektoratet \(statsvej\))$/.test(seneste.handling || "");
}

async function lukHaendelse(haendelseId: string | null, handling: string) {
  if (!haendelseId) return false;
  const nu = new Date().toISOString();
  const { data: h } = await db.from("haendelser").select("id,status").eq("id", haendelseId).maybeSingle();
  if (!h || !["ny", "taget", "ankommet"].includes(h.status)) return false;
  await db.from("haendelser").update({ status: "afsluttet", afsluttet_tid: nu }).eq("id", h.id);
  await db.from("profiles").update({
    haendelse_id: null, status: "ledig", status_tid: nu,
  }).eq("haendelse_id", h.id);
  await log(h.id, handling);
  return true;
}

async function luk(haendelseId: string | null, situationId: string) {
  const nu = new Date().toISOString();
  await lukHaendelse(haendelseId, "lukket: Vejdirektoratet meldte uheldet ophørt");
  await db.from("vd_uheld").update({ lukket_tid: nu }).eq("situation_id", situationId);
}

// Efter et lykkedes Datex-kald: luk trafik på statsveje, der ikke står i filen.
// Kun når filen er gyldig. Et fejlende kald lukker ingenting.
async function lukUdenDatex(situationer: Array<{ id: string; slut: boolean }>, beskyttet: Set<string>) {
  const siden = new Date(Date.now() - 12 * 3600e3).toISOString();
  const { data: aktive } = await db.from("haendelser")
    .select("id,status,kategori,titel,adresse,tekst,lat,lon,oprettet")
    .in("status", ["ny", "taget", "ankommet"])
    .eq("kategori", "Trafik")
    .gt("oprettet", siden);
  let lukket = 0;
  const nu = Date.now();
  for (const h of aktive ?? []) {
    if (!erStatsvej(h)) continue;
    if (nu - new Date(h.oprettet).getTime() < STATSVEJ_GRACE_MS) continue;
    if (beskyttet.has(h.id)) continue; // situationen står stadig i filen, også hvis den blev filtreret fra
    if (muligDatex(h, situationer)) continue;
    if (await lukHaendelse(h.id, "lukket: ingen melding hos Vejdirektoratet (statsvej)")) lukket++;
  }
  return lukket;
}

async function opretEllerKnyt(s: {
  id: string; titel: string; tekst: string; adresse: string; kategori: string; prioritet: number;
  lat: number | null; lon: number | null; kommentar: string; vej: string; gade: string;
}) {
  const { data: kendt } = await db.from("vd_uheld").select("situation_id,haendelse_id,lukket_tid").eq("situation_id", s.id).maybeSingle();
  if (kendt) {
    const nu = new Date().toISOString();
    if (kendt.lukket_tid) {
      await db.from("vd_uheld").update({ lukket_tid: null, set_sidst: nu }).eq("situation_id", s.id);
      if (kendt.haendelse_id) {
        const { data: h } = await db.from("haendelser").select("id,status").eq("id", kendt.haendelse_id).maybeSingle();
        if (h?.status === "afsluttet" && await datexLukkede(h.id)) {
          await db.from("haendelser").update({
            status: "ny", afsluttet_tid: null, taget_af: null, taget_tid: null, ankommet_tid: null,
          }).eq("id", h.id);
          await db.from("profiles").update({
            haendelse_id: null, status: "ledig", status_tid: nu,
          }).eq("haendelse_id", h.id);
          await log(h.id, "genåbnet: Vejdirektoratet har meldingen igen");
        }
      }
    } else {
      await db.from("vd_uheld").update({ set_sidst: nu }).eq("situation_id", s.id);
    }
    return "kendt";
  }
  const siden = new Date(Date.now() - 6 * 3600e3).toISOString();
  const { data: aktive } = await db.from("haendelser").select("id,status,kategori,titel,adresse,tekst,lat,lon")
    .in("status", ["ny", "taget", "ankommet"]).gt("oprettet", siden);
  const match = findEksisterende(s, aktive ?? []);
  if (match?.flertydig) return "flertydig";
  let haendelseId = match?.id ?? null;
  if (match) {
    const felter: Record<string, unknown> = {};
    if (s.kommentar && !String(match.tekst || "").includes(s.kommentar)) {
      felter.tekst = [match.tekst, `— Vejdirektoratet: ${s.kommentar}`].filter(Boolean).join("\n");
    }
    if (match.lat == null && s.lat != null) { felter.lat = s.lat; felter.lon = s.lon; felter.cirka = false; }
    if (Object.keys(felter).length) await db.from("haendelser").update(felter).eq("id", match.id);
    await log(match.id, "ekstra melding fra Vejdirektoratet");
  } else {
    const række = {
      titel: s.titel, tekst: s.tekst, adresse: s.adresse, kategori: s.kategori, prioritet: s.prioritet,
      lat: s.lat, lon: s.lon, cirka: false, kilde: "Vejdirektoratet", app: "Vejdirektoratet",
      ekstern_id: `vd:${s.id}`,
    };
    const { data, error } = await db.from("haendelser").insert(række).select("id").single();
    if (error) {
      if (!/duplicate|unique/i.test(error.message)) throw new Error(error.message);
      const { data: eks } = await db.from("haendelser").select("id").eq("ekstern_id", række.ekstern_id).maybeSingle();
      haendelseId = eks?.id ?? null;
    } else {
      haendelseId = data.id;
      await log(data.id, "ny hændelse fra Vejdirektoratet");
    }
  }
  if (!haendelseId) return "uden-hændelse";
  await db.from("vd_uheld").upsert({
    situation_id: s.id, haendelse_id: haendelseId, set_sidst: new Date().toISOString(), lukket_tid: null,
  });
  return match ? "knyttet" : "ny";
}

async function hent() {
  const { data: status } = await db.from("vd_status").select("sidst_ok").eq("id", 1).maybeSingle();
  if (status?.sidst_ok && Date.now() - new Date(status.sidst_ok).getTime() < 50_000) {
    return { ok: true, sprunget_over: true };
  }
  let xml: string;
  try {
    xml = await hentXml();
  } catch (e) {
    const fejl = String((e as Error).message ?? e).slice(0, 500);
    await db.from("vd_status").upsert({ id: 1, fejl });
    return { ok: false, fejl };
  }
  const fil = parseFil(xml);
  if (!fil.ok) {
    await db.from("vd_status").upsert({ id: 1, fejl: fil.fejl });
    return { ok: false, fejl: fil.fejl };
  }
  let nye = 0, knyttet = 0, lukket = 0;
  const setIFilen = new Set(fil.ids ?? fil.situationer.map((s) => s.id));
  for (const s of fil.situationer.filter((x) => !x.slut)) {
    const resultat = await opretEllerKnyt(s);
    if (resultat === "ny") nye++;
    if (resultat === "knyttet") knyttet++;
  }
  const { data: åbne } = await db.from("vd_uheld").select("situation_id,haendelse_id").is("lukket_tid", null);
  const beskyttet = new Set<string>();
  for (const row of åbne ?? []) {
    const iFilen = fil.situationer.find((s) => s.id === row.situation_id);
    if (iFilen && !iFilen.slut) {
      if (row.haendelse_id) beskyttet.add(row.haendelse_id);
      continue;
    }
    if (!iFilen && !setIFilen.has(row.situation_id)) {
      await luk(row.haendelse_id, row.situation_id);
      lukket++;
      continue;
    }
    if (!iFilen && setIFilen.has(row.situation_id) && row.haendelse_id) beskyttet.add(row.haendelse_id);
    if (iFilen?.slut) {
      await luk(row.haendelse_id, row.situation_id);
      lukket++;
    }
  }
  lukket += await lukUdenDatex(fil.situationer, beskyttet);
  await db.from("vd_status").upsert({ id: 1, sidst_ok: new Date().toISOString(), fejl: null });
  return { ok: true, i_filen: fil.situationer.length, nye, knyttet, lukket };
}

async function hemmeligOk(req: Request) {
  const sendt = req.headers.get("x-fotovagt-secret");
  const korrekt = Deno.env.get("FOTOVAGT_SECRET")
    || (await db.from("intern").select("cron_secret").eq("id", 1).single()).data?.cron_secret;
  return !!korrekt && sendt === korrekt;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok");
  const body = await req.json().catch(() => ({}));
  if (!(await hemmeligOk(req)) || !body.hent) return json({ ok: false, fejl: "Ikke adgang" }, 401);
  try {
    return json(await hent());
  } catch (e) {
    return json({ ok: false, fejl: String((e as Error).message ?? e) }, 500);
  }
});
