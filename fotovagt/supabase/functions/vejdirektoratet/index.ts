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
import { blevAlvorligere, datexMaaLukke, erStatsvej, findEksisterende, muligDatex, parseFil, vurderAntal } from "./datex.js";

// Pushover kan komme før Vejdirektoratet. Vent så længe, før en statsvej-hændelse
// lukkes, bare fordi den ikke står i Datex-filen endnu.
const STATSVEJ_GRACE_MS = 20 * 60e3;
// Har der ikke været en vellykket kørsel så længe, tæller et tidligere fald ikke med.
const HUL_MS = 10 * 60e3;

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
    signal: AbortSignal.timeout(8000),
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
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${await adgangstoken()}`, Accept: "application/xml", "User-Agent": "Fotovagt/1.0" },
  });
  if (!r.ok) throw new Error(`Feed 1206 svarede ${r.status}`);
  const xml = await r.text();
  if (!xml.includes("SituationPublication")) throw new Error("Svaret var ikke Datex II");
  return xml;
}

async function log(haendelseId: string, handling: string) {
  const { error } = await db.from("logbog").insert({ haendelse_id: haendelseId, handling });
  if (error) throw new Error(error.message);
}

// Supabase giver højst 1000 rækker pr. kald. Hent resten, så ingen kobling mangler.
async function alleVdUheld(kunÅbne: boolean) {
  const rækker: Array<{ situation_id: string; haendelse_id: string | null }> = [];
  for (let fra = 0; ; fra += 1000) {
    let q = db.from("vd_uheld").select("situation_id,haendelse_id").order("situation_id").range(fra, fra + 999);
    if (kunÅbne) q = q.is("lukket_tid", null);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    rækker.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return rækker;
}

async function frigørFotograf(haendelseId: string, nu: string, fotoId?: string | null) {
  let q = db.from("profiles").update({
    haendelse_id: null, status: "ledig", status_tid: nu,
  }).eq("haendelse_id", haendelseId);
  if (fotoId) q = q.eq("id", fotoId);
  const { error } = await q;
  if (error) throw new Error(error.message);
}

function sammeTid(a: string | null | undefined, b: string | null | undefined) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return new Date(a).getTime() === new Date(b).getTime();
}

function medTagetTid<T extends { eq: (kolonne: string, værdi: string) => T; is: (kolonne: string, værdi: null) => T }>(q: T, tagetTid: string | null) {
  return tagetTid ? q.eq("taget_tid", tagetTid) : q.is("taget_tid", null);
}

// Frigør kun, hvis hændelsen stadig er lukket med den tildeling, lukningen læste.
// Samme fotograf kan nå at få opgaven igen. Den nye tildeling har et nyt taget_tid.
async function frigørHvisLukningenStadigGælder(haendelseId: string, nu: string, fotoId: string, tagetTid: string | null) {
  const { data: før, error } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", haendelseId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!før || (før.status !== "afsluttet" && før.status !== "annulleret")) return;
  if (!sammeTid(før.taget_tid, tagetTid)) return;
  await frigørFotograf(haendelseId, nu, fotoId);
  await gendanHvisNyTildeling(fotoId, haendelseId, nu, tagetTid);
}

// Frigørelsen kan ramme en ny tildeling, hvis samme fotograf fik opgaven igen.
// En log er ikke nok: opgaven kan være sluppet, eller kontoret kan have givet den til en anden.
// En hændelse, der står som ny, sættes ikke tilbage. Samme tilstand opstår, mens opgaven slippes.
async function gendanHvisNyTildeling(fotoId: string, haendelseId: string, nu: string, tagetTid: string | null) {
  const { data: efter, error: efterFejl } = await db.from("haendelser").select("status,taget_af,taget_tid,ankommet_tid").eq("id", haendelseId).maybeSingle();
  if (efterFejl) throw new Error(efterFejl.message);
  if (efter && ["taget", "ankommet"].includes(efter.status) && efter.taget_af === fotoId && !sammeTid(efter.taget_tid, tagetTid)) {
    await gendanGemtTildeling(fotoId, haendelseId, nu, efter);
    return;
  }
  await slipHvisHændelsenIkkePasser(fotoId, haendelseId, nu);
}

// Den gamle fotograf må ikke blive siddende, når hændelsen er givet til en anden.
// En hændelse, der står som ny, kan være en tagning, fejningen lige har sat tilbage.
// Den frigøres ikke her. En levende tildeling har status taget eller ankommet.
async function frigørHvisOpgavenErGivetVidere(fotoId: string, haendelseId: string, nu: string) {
  const { data: h, error } = await db.from("haendelser").select("status,taget_af").eq("id", haendelseId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!h || h.status === "ny") return;
  if (h.taget_af === fotoId && ["taget", "ankommet"].includes(h.status)) return;
  const { data: foto, error: fotoFejl } = await db.from("profiles").select("haendelse_id").eq("id", fotoId).maybeSingle();
  if (fotoFejl) throw new Error(fotoFejl.message);
  if (foto?.haendelse_id !== haendelseId) return;
  // Læs igen. Samme fotograf kan nå at få opgaven, efter første læsning.
  const { data: igen, error: igenFejl } = await db.from("haendelser").select("status,taget_af").eq("id", haendelseId).maybeSingle();
  if (igenFejl) throw new Error(igenFejl.message);
  if (!igen || igen.status === "ny") return;
  if (igen.taget_af === fotoId && ["taget", "ankommet"].includes(igen.status)) return;
  await frigørFotograf(haendelseId, nu, fotoId);
}

async function gendanGemtTildeling(fotoId: string, haendelseId: string, nu: string, gemt: { status: string; taget_tid: string | null; ankommet_tid: string | null }) {
  // Knyt ikke fotografen igen, før hændelsen stadig viser den tildeling, vi så.
  // Er opgaven sluppet, står hændelsen som ny, og en ledig fotograf må ikke sættes på.
  const { data: før, error: førFejl } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", haendelseId).maybeSingle();
  if (førFejl) throw new Error(førFejl.message);
  if (!før || !["taget", "ankommet"].includes(før.status) || før.taget_af !== fotoId || !sammeTid(før.taget_tid, gemt.taget_tid)) {
    await slipHvisHændelsenIkkePasser(fotoId, haendelseId, nu);
    return;
  }
  const { data: foto, error: fotoFejl } = await db.from("profiles").select("haendelse_id").eq("id", fotoId).maybeSingle();
  if (fotoFejl) throw new Error(fotoFejl.message);
  // Fotografen har en anden opgave. Den nye tildeling må ikke blive stående uden fotograf.
  if (foto?.haendelse_id && foto.haendelse_id !== haendelseId) {
    await slipHvisUdenFotograf(haendelseId, fotoId);
    return;
  }
  if (foto?.haendelse_id !== haendelseId) {
    const { data: rettet, error: retFejl } = await db.from("profiles").update({
      haendelse_id: haendelseId,
      status: gemt.status === "ankommet" ? "ankommet" : "optaget",
      status_tid: nu,
    }).eq("id", fotoId).is("haendelse_id", null).select("id");
    if (retFejl) throw new Error(retFejl.message);
    if (!rettet?.length) {
      const { data: igenFoto, error: igenFotoFejl } = await db.from("profiles").select("haendelse_id").eq("id", fotoId).maybeSingle();
      if (igenFotoFejl) throw new Error(igenFotoFejl.message);
      if (igenFoto?.haendelse_id !== haendelseId) {
        await slipHvisUdenFotograf(haendelseId, fotoId);
        return;
      }
    }
  }
  const { data: nuH, error: nuFejl } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", haendelseId).maybeSingle();
  if (nuFejl) throw new Error(nuFejl.message);
  if (nuH && ["taget", "ankommet"].includes(nuH.status) && nuH.taget_af === fotoId && sammeTid(nuH.taget_tid, gemt.taget_tid)) return;
  await slipHvisHændelsenIkkePasser(fotoId, haendelseId, nu);
}

// Hvis lukningen ikke sker, skal den fotograf, vi lige har frigjort, have opgaven igen.
// Kun hvis hændelsen stadig er åben, stadig peger på samme fotograf, og fotografen er ledig.
async function gendanFotograf(fotoId: string, haendelseId: string, nu: string) {
  const { data: h, error } = await db.from("haendelser").select("status,taget_af").eq("id", haendelseId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!h || h.taget_af !== fotoId || !["taget", "ankommet"].includes(h.status)) return;
  const { data: foto, error: fotoFejl } = await db.from("profiles").select("haendelse_id").eq("id", fotoId).maybeSingle();
  if (fotoFejl) throw new Error(fotoFejl.message);
  // Fotografen har taget en anden opgave. Den gamle hændelse må ikke blive stående som taget uden fotograf.
  if (foto?.haendelse_id && foto.haendelse_id !== haendelseId) {
    await slipHvisUdenFotograf(haendelseId, fotoId);
    return;
  }
  if (foto?.haendelse_id !== haendelseId) {
    const { data: rettet, error: retFejl } = await db.from("profiles").update({
      haendelse_id: haendelseId,
      status: h.status === "ankommet" ? "ankommet" : "optaget",
      status_tid: nu,
    }).eq("id", fotoId).is("haendelse_id", null).select("id");
    if (retFejl) throw new Error(retFejl.message);
    if (!rettet?.length) {
      const { data: igenFoto, error: igenFotoFejl } = await db.from("profiles").select("haendelse_id").eq("id", fotoId).maybeSingle();
      if (igenFotoFejl) throw new Error(igenFotoFejl.message);
      if (igenFoto?.haendelse_id !== haendelseId) {
        await slipHvisUdenFotograf(haendelseId, fotoId);
        return;
      }
    }
  }
  // Også når fotografen allerede var knyttet: lukning eller ny tildeling kan være sket efter første læsning.
  await slipHvisHændelsenIkkePasser(fotoId, haendelseId, nu);
}

// Fotografen kan nå at tage hændelsen, mens profilen ryddes. Så skal profilen sættes tilbage.
async function knytHvisFotografenHarTaget(fotoId: string, haendelseId: string, nu: string) {
  const { data: efter, error: efterFejl } = await db.from("haendelser").select("status,taget_af,ankommet_tid").eq("id", haendelseId).maybeSingle();
  if (efterFejl) throw new Error(efterFejl.message);
  if (!efter || efter.taget_af !== fotoId || !["taget", "ankommet"].includes(efter.status)) return false;
  const { data: foto, error: fotoFejl } = await db.from("profiles").select("haendelse_id").eq("id", fotoId).maybeSingle();
  if (fotoFejl) throw new Error(fotoFejl.message);
  if (foto?.haendelse_id && foto.haendelse_id !== haendelseId) return false;
  if (foto?.haendelse_id !== haendelseId) {
    const { error: retFejl } = await db.from("profiles").update({
      haendelse_id: haendelseId,
      status: efter.status === "ankommet" ? "ankommet" : "optaget",
      status_tid: nu,
    }).eq("id", fotoId).is("haendelse_id", null);
    if (retFejl) throw new Error(retFejl.message);
  }
  return true;
}

async function slipHvisHændelsenIkkePasser(fotoId: string, haendelseId: string, nu: string) {
  const { data: igen, error: igenFejl } = await db.from("haendelser").select("status,taget_af,taget_tid,ankommet_tid").eq("id", haendelseId).maybeSingle();
  if (igenFejl) throw new Error(igenFejl.message);
  if (igen && igen.taget_af === fotoId && ["taget", "ankommet"].includes(igen.status)) return;
  await frigørFotograf(haendelseId, nu, fotoId);
  if (!await knytHvisFotografenHarTaget(fotoId, haendelseId, nu)) return;
  const { data: slut, error: slutFejl } = await db.from("haendelser").select("status,taget_af").eq("id", haendelseId).maybeSingle();
  if (slutFejl) throw new Error(slutFejl.message);
  if (slut && slut.taget_af === fotoId && ["taget", "ankommet"].includes(slut.status)) return;
  await frigørFotograf(haendelseId, nu, fotoId);
  // Den anden frigørelse kan også ramme en ny tagning. Læs igen, og sæt profilen tilbage.
  // Frigør ikke en tredje gang her. Næste kørsel rydder en profil, der ikke passer.
  await knytHvisFotografenHarTaget(fotoId, haendelseId, nu);
}

// Åben hændelse uden tilknyttet fotograf sættes tilbage til ny, så en anden kan tage den.
async function slipHvisUdenFotograf(haendelseId: string, fotoId: string) {
  const { data: knyttet, error } = await db.from("profiles").select("id").eq("haendelse_id", haendelseId);
  if (error) throw new Error(error.message);
  if (knyttet?.length) return;
  const { data: før, error: førFejl } = await db.from("haendelser").select("status,taget_tid,ankommet_tid").eq("id", haendelseId).maybeSingle();
  if (førFejl) throw new Error(førFejl.message);
  const { error: slipFejl } = await db.from("haendelser").update({
    status: "ny", taget_af: null, taget_tid: null, ankommet_tid: null,
  }).eq("id", haendelseId).eq("taget_af", fotoId).in("status", ["taget", "ankommet"]);
  if (slipFejl) throw new Error(slipFejl.message);
  // Hvis fotografen blev knyttet igen, mens vi satte hændelsen til ny, skal den ikke stå som ny.
  const { data: igen, error: igenFejl } = await db.from("profiles").select("id,status").eq("haendelse_id", haendelseId);
  if (igenFejl) throw new Error(igenFejl.message);
  if ((igen?.length ?? 0) > 1) {
    const nu = new Date().toISOString();
    const { data: nuH, error: nuFejl } = await db.from("haendelser").select("status,taget_af").eq("id", haendelseId).maybeSingle();
    if (nuFejl) throw new Error(nuFejl.message);
    // Behold den fotograf, hændelsen peger på. De andre må ikke blive siddende, og den nye må ikke slippes.
    const behold = nuH && ["taget", "ankommet"].includes(nuH.status) ? nuH.taget_af : null;
    for (const p of igen ?? []) {
      if (p.id !== behold) await frigørFotograf(haendelseId, nu, p.id);
    }
    return;
  }
  if (igen?.length === 1) {
    const ankommet = før?.status === "ankommet" || igen[0].status === "ankommet";
    const { error: tilbageFejl } = await db.from("haendelser").update({
      status: ankommet ? "ankommet" : "taget",
      taget_af: igen[0].id,
      taget_tid: før?.taget_tid ?? new Date().toISOString(),
      ankommet_tid: ankommet ? (før?.ankommet_tid ?? new Date().toISOString()) : null,
    }).eq("id", haendelseId).eq("status", "ny");
    if (tilbageFejl) throw new Error(tilbageFejl.message);
  }
}

// Fotografer, der stadig peger på en lukket hændelse, frigøres ved hver kørsel.
// Det gælder også, når Datex-filen er halv, eller situationen er kommet igen.
// En åben hændelse, som ingen fotograf længere peger på, rettes også.
async function retHaengendeFotografer() {
  const { data: profiler, error } = await db.from("profiles").select("id,haendelse_id").not("haendelse_id", "is", null);
  if (error) throw new Error(error.message);
  const ids = [...new Set((profiler ?? []).map((p) => p.haendelse_id).filter(Boolean))];
  const nu = new Date().toISOString();
  if (ids.length) {
    const { data: lukkede, error: hFejl } = await db.from("haendelser").select("id,status,taget_af").in("id", ids);
    if (hFejl) throw new Error(hFejl.message);
    for (const h of lukkede ?? []) {
      if (h.status === "afsluttet" || h.status === "annulleret") await frigørFotograf(h.id, nu);
      // En hændelse, der står som ny, sættes ikke tilbage til fotografen.
      // slip_haendelse og genåbning har samme tilstand, før profilen er ryddet.
      // Peger fotografen stadig, frigøres vedkommende. Ellers bliver fotografen siddende.
      if (h.status === "ny" && !h.taget_af) {
        const peger = (profiler ?? []).filter((p) => p.haendelse_id === h.id);
        for (const p of peger) await slipHvisHændelsenIkkePasser(p.id, h.id, nu);
      }
    }
  }
  const { data: åbne, error: åbneFejl } = await db.from("haendelser").select("id,status,taget_af,taget_tid").in("status", ["taget", "ankommet"]).not("taget_af", "is", null);
  if (åbneFejl) throw new Error(åbneFejl.message);
  // Knyt ikke fotografen igen her. En lukning, der er i gang, har lige frigjort fotografen,
  // og en ny tilknytning kan blive siddende, når hændelsen lukkes.
  for (const h of åbne ?? []) {
    if (!h.taget_af) continue;
    const { data: nuH, error: nuFejl } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", h.id).maybeSingle();
    if (nuFejl) throw new Error(nuFejl.message);
    if (!nuH?.taget_af || !["taget", "ankommet"].includes(nuH.status)) continue;
    const { data: knyttet, error: kFejl } = await db.from("profiles").select("id").eq("haendelse_id", h.id);
    if (kFejl) throw new Error(kFejl.message);
    // Peger mindst én fotograf på hændelsen, røres den ikke. Efter en sammenlægning kan to fotografer dele den,
    // og kontorets tildeling frigør selv den tidligere fotograf.
    if (knyttet?.length) continue;
    const { data: igenH, error: igenFejl } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", h.id).maybeSingle();
    if (igenFejl) throw new Error(igenFejl.message);
    if (!igenH || igenH.taget_af !== nuH.taget_af || !["taget", "ankommet"].includes(igenH.status)) continue;
    // En helt ny tildeling sættes ikke til ny. Læsningerne her sker hver for sig og kan have set den halvt.
    if (igenH.taget_tid && Date.now() - new Date(igenH.taget_tid).getTime() < 2 * 60 * 1000) continue;
    const { data: sent, error: sentFejl } = await db.from("profiles").select("id").eq("haendelse_id", h.id);
    if (sentFejl) throw new Error(sentFejl.message);
    if (sent?.length) continue;
    await slipHvisUdenFotograf(h.id, nuH.taget_af);
  }
}

// Genåbn kun, når det var Datex, der lukkede. En lukning fra kontoret eller fotografen bliver stående.
async function datexLukkede(haendelseId: string) {
  const { data: logs, error } = await db.from("logbog").select("handling").eq("haendelse_id", haendelseId).order("tid", { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  const seneste = (logs ?? []).find((l) => /^(lukket automatisk|lukket:|afsluttede opgaven|satte hændelsen til)/i.test(l.handling || ""));
  return !!seneste && /^(lukket: Vejdirektoratet meldte uheldet ophørt|lukket: ingen melding hos Vejdirektoratet \(statsvej\))$/.test(seneste.handling || "");
}

// Har kontoret genåbnet hændelsen efter den seneste lukning? Så bestemmer kontoret, og Datex lukker den ikke igen.
async function kontoretGenåbnede(haendelseId: string) {
  const { data: logs, error } = await db.from("logbog").select("handling").eq("haendelse_id", haendelseId).order("tid", { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  const seneste = (logs ?? []).find((l) => /^(genåbne|lukket|afsluttede opgaven|satte hændelsen til)/i.test(l.handling || ""));
  return /^genåbnede hændelsen$/i.test(seneste?.handling || "");
}

async function lukHaendelse(haendelseId: string | null, handling: string) {
  if (!haendelseId) return false;
  const nu = new Date().toISOString();
  const { data: h, error: læsFejl } = await db.from("haendelser").select("id,status,kilde,kategori,taget_af,taget_tid").eq("id", haendelseId).maybeSingle();
  if (læsFejl) throw new Error(læsFejl.message);
  if (!h || !["ny", "taget", "ankommet"].includes(h.status)) return false;
  if (!datexMaaLukke(h)) return false;
  // En tidligere genlukning kan have nulstillet taget_af, mens fotografen stadig peger på hændelsen.
  let fotoId = h.taget_af;
  if (!fotoId) {
    const { data: hængende, error: hængeFejl } = await db.from("profiles").select("id").eq("haendelse_id", h.id);
    if (hængeFejl) throw new Error(hængeFejl.message);
    if (hængende?.length === 1) fotoId = hængende[0].id;
  }
  // Luk før fotografen frigøres. Ellers kan en anden kørsel nå at sætte den åbne hændelse tilbage til ny.
  // taget_tid skifter, når samme fotograf får opgaven igen. Den nye tildeling må ikke lukkes med.
  let lukQuery = db.from("haendelser").update({ status: "afsluttet", afsluttet_tid: nu }).eq("id", h.id).eq("status", h.status);
  lukQuery = h.taget_af ? lukQuery.eq("taget_af", h.taget_af) : lukQuery.is("taget_af", null);
  lukQuery = medTagetTid(lukQuery, h.taget_tid ?? null);
  const { data: ændret, error: lukFejl } = await lukQuery.select("id");
  if (lukFejl) throw new Error(lukFejl.message);
  if (!ændret?.length) return false;
  // Loggen skrives med det samme. Ellers kan en senere fejl lukke koblingen uden den log, genåbningen kræver.
  await log(h.id, handling);
  // Frigør kun den fotograf, lukningen gjaldt. En ny tildeling må ikke rives af.
  if (fotoId) await frigørHvisLukningenStadigGælder(h.id, nu, fotoId, h.taget_tid ?? null);
  // slip_haendelse og meld_status tjekker ikke, om hændelsen allerede er lukket.
  const { data: efter, error: efterFejl } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", h.id).maybeSingle();
  if (efterFejl) throw new Error(efterFejl.message);
  if (efter && ["ny", "taget", "ankommet"].includes(efter.status)) {
    const { data: knyttet, error: kFejl } = await db.from("profiles").select("id").eq("haendelse_id", h.id);
    if (kFejl) throw new Error(kFejl.message);
    const samme = !efter.taget_af || efter.taget_af === fotoId;
    const nyTildeling = !!efter.taget_tid && !sammeTid(efter.taget_tid, h.taget_tid);
    // meld_status('ankommet') kan sætte den lukkede hændelse tilbage, mens fotografen stadig er knyttet.
    // Det er samme tildeling, ikke en ny. Luk igen, og frigør bagefter. taget_af bliver stående, til fotografen er frigjort.
    const kunSammeFotograf = !knyttet?.length || (knyttet.length === 1 && knyttet[0].id === fotoId);
    if (kunSammeFotograf && samme && !nyTildeling) {
      let igen = db.from("haendelser").update({ status: "afsluttet", afsluttet_tid: nu }).eq("id", h.id).eq("status", efter.status);
      igen = efter.taget_af ? igen.eq("taget_af", efter.taget_af) : igen.is("taget_af", null);
      igen = medTagetTid(igen, efter.taget_tid ?? null);
      const { data: lukketIgen, error: igenFejl } = await igen.select("id");
      if (igenFejl) throw new Error(igenFejl.message);
      if (lukketIgen?.length && fotoId) await frigørHvisLukningenStadigGælder(h.id, nu, fotoId, h.taget_tid ?? null);
    }
  }
  // Står samme tildeling stadig åben, eller hænger fotografen, må koblingen ikke lukkes. Næste kørsel prøver igen.
  const { data: slut, error: slutFejl } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", h.id).maybeSingle();
  if (slutFejl) throw new Error(slutFejl.message);
  if (slut && ["ny", "taget", "ankommet"].includes(slut.status)) {
    const ny = !!slut.taget_tid && !sammeTid(slut.taget_tid, h.taget_tid);
    const anden = !!slut.taget_af && slut.taget_af !== fotoId;
    if (!ny && !anden) return false;
    if (fotoId && anden) await frigørHvisOpgavenErGivetVidere(fotoId, h.id, nu);
  }
  if (slut && (slut.status === "afsluttet" || slut.status === "annulleret") && fotoId && sammeTid(slut.taget_tid, h.taget_tid)) {
    const { data: stadigKnyttet, error: stadigFejl } = await db.from("profiles").select("id").eq("haendelse_id", h.id).eq("id", fotoId);
    if (stadigFejl) throw new Error(stadigFejl.message);
    if (stadigKnyttet?.length) {
      await frigørHvisLukningenStadigGælder(h.id, nu, fotoId, h.taget_tid ?? null);
      const { data: efterFrigør, error: efterFrigørFejl } = await db.from("profiles").select("id").eq("haendelse_id", h.id).eq("id", fotoId);
      if (efterFrigørFejl) throw new Error(efterFrigørFejl.message);
      if (efterFrigør?.length) {
        const { data: igen, error: igenFejl } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", h.id).maybeSingle();
        if (igenFejl) throw new Error(igenFejl.message);
        const ny = !!igen?.taget_tid && !sammeTid(igen.taget_tid, h.taget_tid);
        const anden = !!igen?.taget_af && igen.taget_af !== fotoId;
        if (ny || anden) {
          if (anden) await frigørHvisOpgavenErGivetVidere(fotoId, h.id, nu);
          return true;
        }
        return false;
      }
    }
  }
  if (fotoId) await frigørHvisOpgavenErGivetVidere(fotoId, h.id, nu);
  return true;
}

async function lukKobling(situationId: string) {
  const { error } = await db.from("vd_uheld").update({ lukket_tid: new Date().toISOString() }).eq("situation_id", situationId);
  if (error) throw new Error(error.message);
}

async function luk(haendelseId: string | null, situationId: string) {
  const nu = new Date().toISOString();
  let lukketNu = false;
  if (haendelseId) {
    lukketNu = await lukHaendelse(haendelseId, "lukket: Vejdirektoratet meldte uheldet ophørt");
    if (!lukketNu) {
      const { data: h, error } = await db.from("haendelser").select("status,kilde,kategori").eq("id", haendelseId).maybeSingle();
      if (error) throw new Error(error.message);
      if (h && ["ny", "taget", "ankommet"].includes(h.status)) {
        // Hændelsen er ikke Datex' at lukke, fx et uheld fra Pushover, som en fotograf har taget. Kun koblingen lukkes.
        if (!datexMaaLukke(h)) await lukKobling(situationId);
        return false;
      }
      // En tidligere kørsel kan have lukket hændelsen og derefter fejlet, før fotografen blev frigjort.
      // Frigør ikke, hvis hændelsen er åben igen og en fotograf har taget den.
      if (h?.status === "afsluttet") {
        const { data: stadig, error: stadigFejl } = await db.from("haendelser").select("status,taget_af,taget_tid").eq("id", haendelseId).maybeSingle();
        if (stadigFejl) throw new Error(stadigFejl.message);
        if (stadig?.status === "afsluttet" && stadig.taget_af) {
          await frigørHvisLukningenStadigGælder(haendelseId, nu, stadig.taget_af, stadig.taget_tid ?? null);
        } else if (stadig?.status === "afsluttet") {
          await frigørFotograf(haendelseId, nu);
        }
      }
    }
  }
  await lukKobling(situationId);
  return lukketNu;
}

// Efter et lykkedes Datex-kald: luk trafik på statsveje, der ikke står i filen.
// Kun når filen er gyldig. Et fejlende kald lukker ingenting.
async function lukUdenDatex(situationer: Array<{ id: string; slut: boolean }>, beskyttet: Set<string>) {
  const siden = new Date(Date.now() - 12 * 3600e3).toISOString();
  const egne = await alleVdUheld(false);
  const datexIds = new Set(egne.map((r) => r.haendelse_id).filter(Boolean));
  const { data: aktive, error: aktiveFejl } = await db.from("haendelser")
    .select("id,status,kategori,kilde,titel,adresse,tekst,lat,lon,oprettet")
    .eq("status", "ny")
    .eq("kategori", "Trafik")
    .gt("oprettet", siden);
  if (aktiveFejl) throw new Error(aktiveFejl.message);
  let lukket = 0;
  const nu = Date.now();
  const lukketTid = new Date().toISOString();
  for (const h of aktive ?? []) {
    if (h.kilde !== "Vejdirektoratet" && !datexIds.has(h.id)) continue;
    if (!erStatsvej(h)) continue;
    if (nu - new Date(h.oprettet).getTime() < STATSVEJ_GRACE_MS) continue;
    if (beskyttet.has(h.id)) continue;
    if (muligDatex(h, situationer)) continue;
    if (await kontoretGenåbnede(h.id)) continue;
    // Luk kun, mens hændelsen stadig er ny. Er den taget imens, må fotografen ikke frigøres.
    const { data: ændret, error } = await db.from("haendelser").update({ status: "afsluttet", afsluttet_tid: lukketTid }).eq("id", h.id).eq("status", "ny").select("id");
    if (error) throw new Error(error.message);
    if (!ændret?.length) continue;
    await frigørFotograf(h.id, lukketTid);
    await log(h.id, "lukket: ingen melding hos Vejdirektoratet (statsvej)");
    lukket++;
  }
  return lukket;
}

// Genåbn en hændelse, som Datex selv har lukket, når meldingen er i filen igen.
async function genåbnHvisDatexLukkede(haendelseId: string, nu: string) {
  const { data: h, error: hFejl } = await db.from("haendelser").select("id,status").eq("id", haendelseId).maybeSingle();
  if (hFejl) throw new Error(hFejl.message);
  if (h?.status !== "afsluttet" || !(await datexLukkede(h.id))) return;
  const { data: åbnet, error: åbnFejl } = await db.from("haendelser").update({
    status: "ny", afsluttet_tid: null, taget_af: null, taget_tid: null, ankommet_tid: null,
  }).eq("id", h.id).eq("status", "afsluttet").select("id");
  if (åbnFejl) throw new Error(åbnFejl.message);
  if (!åbnet?.length) return;
  // Slip kun de fotografer, der hænger fra før. En, der når at tage hændelsen nu, bliver siddende.
  const { data: hænger, error: hængerFejl } = await db.from("profiles").select("id").eq("haendelse_id", h.id);
  if (hængerFejl) throw new Error(hængerFejl.message);
  for (const p of hænger ?? []) await slipHvisHændelsenIkkePasser(p.id, h.id, nu);
  await log(h.id, "genåbnet: Vejdirektoratet har meldingen igen");
}

// Bliver en kø til et uheld, mens hændelsen er åben, skal den vise uheldet. Feltet opgraderet udløser push til fotograferne.
async function opgraderHvisAlvorligere(haendelseId: string, s: { titel: string; prioritet: number }) {
  const { data: h, error } = await db.from("haendelser").select("titel,status").eq("id", haendelseId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!h || !["ny", "taget", "ankommet"].includes(h.status) || !blevAlvorligere(s, h)) return;
  const { data: ændret, error: retFejl } = await db.from("haendelser").update({
    titel: s.titel, prioritet: s.prioritet, opgraderet: new Date().toISOString(),
  }).eq("id", haendelseId).eq("titel", h.titel).select("id");
  if (retFejl) throw new Error(retFejl.message);
  if (ændret?.length) await log(haendelseId, `opgraderet: Vejdirektoratet melder nu "${s.titel}"`);
}

// En kø uden egen hændelse, eller hvis hændelse er lukket, kan blive til et uheld. Så skal uheldet frem som nyt.
async function skalHaveNyHændelse(haendelseId: string | null, s: { titel: string; alvorlig: boolean }) {
  if (!s.alvorlig) return false;
  if (!haendelseId) return true;
  const { data: h, error } = await db.from("haendelser").select("titel,status").eq("id", haendelseId).maybeSingle();
  if (error) throw new Error(error.message);
  return !!h && ["afsluttet", "annulleret"].includes(h.status) && blevAlvorligere(s, h);
}

async function opretEllerKnyt(s: {
  id: string; titel: string; tekst: string; adresse: string; kategori: string; prioritet: number;
  lat: number | null; lon: number | null; kommentar: string; vej: string; gade: string; alvorlig: boolean;
}) {
  const { data: kendt, error: kendtFejl } = await db.from("vd_uheld").select("situation_id,haendelse_id,lukket_tid").eq("situation_id", s.id).maybeSingle();
  if (kendtFejl) throw new Error(kendtFejl.message);
  if (kendt) {
    const nu = new Date().toISOString();
    // Genåbn før koblingen åbnes. Fejler det, står lukket_tid stadig, og næste kørsel prøver igen.
    if (kendt.haendelse_id) await genåbnHvisDatexLukkede(kendt.haendelse_id, nu);
    if (!(await skalHaveNyHændelse(kendt.haendelse_id, s))) {
      const { error: setFejl } = await db.from("vd_uheld").update({ lukket_tid: null, set_sidst: nu }).eq("situation_id", s.id);
      if (setFejl) throw new Error(setFejl.message);
      if (kendt.haendelse_id) await opgraderHvisAlvorligere(kendt.haendelse_id, s);
      return "kendt";
    }
  }
  const siden = new Date(Date.now() - 6 * 3600e3).toISOString();
  const { data: aktive, error: aktiveFejl } = await db.from("haendelser").select("id,status,kategori,titel,adresse,tekst,lat,lon")
    .in("status", ["ny", "taget", "ankommet"]).gt("oprettet", siden);
  if (aktiveFejl) throw new Error(aktiveFejl.message);
  const match = findEksisterende(s, aktive ?? []);
  if (match?.flertydig) return "flertydig";
  if (match?.følge) {
    // Gem køen som kendt uden hændelse. Ellers dukker den op som ny, når uheldet bliver afsluttet.
    const { error: følgeFejl } = await db.from("vd_uheld").upsert({
      situation_id: s.id, haendelse_id: null, set_sidst: new Date().toISOString(), lukket_tid: null,
    });
    if (følgeFejl) throw new Error(følgeFejl.message);
    return "følge";
  }
  let haendelseId = match?.id ?? null;
  let oprettet = false;
  if (match) {
    const felter: Record<string, unknown> = {};
    if (s.kommentar && !String(match.tekst || "").includes(s.kommentar)) {
      felter.tekst = [match.tekst, `— Vejdirektoratet: ${s.kommentar}`].filter(Boolean).join("\n");
    }
    if (match.lat == null && s.lat != null) { felter.lat = s.lat; felter.lon = s.lon; felter.cirka = false; }
    if (Object.keys(felter).length) {
      const { error: retFejl } = await db.from("haendelser").update(felter).eq("id", match.id);
      if (retFejl) throw new Error(retFejl.message);
    }
  } else {
    const række = {
      titel: s.titel, tekst: s.tekst, adresse: s.adresse, kategori: s.kategori, prioritet: s.prioritet,
      lat: s.lat, lon: s.lon, cirka: false, kilde: "Vejdirektoratet", app: "Vejdirektoratet",
      // Var meldingen en kø, er vd:<id> brugt af den lukkede hændelse.
      ekstern_id: kendt ? `vd:${s.id}:uheld` : `vd:${s.id}`,
    };
    const { data, error } = await db.from("haendelser").insert(række).select("id").single();
    if (error) {
      if (!/duplicate|unique/i.test(error.message)) throw new Error(error.message);
      const { data: eks, error: eksFejl } = await db.from("haendelser").select("id").eq("ekstern_id", række.ekstern_id).maybeSingle();
      if (eksFejl) throw new Error(eksFejl.message);
      haendelseId = eks?.id ?? null;
    } else {
      haendelseId = data.id;
      oprettet = true;
    }
  }
  if (!haendelseId) return "uden-hændelse";
  // Koblingen gemmes før loggen. Ellers kan en logfejl efterlade en hændelse, som Datex ikke kan lukke.
  const { error: koblingFejl } = await db.from("vd_uheld").upsert({
    situation_id: s.id, haendelse_id: haendelseId, set_sidst: new Date().toISOString(), lukket_tid: null,
  });
  if (koblingFejl) throw new Error(koblingFejl.message);
  if (match) await opgraderHvisAlvorligere(match.id, s);
  if (match) await log(match.id, "ekstra melding fra Vejdirektoratet");
  else if (oprettet) await log(haendelseId, "ny hændelse fra Vejdirektoratet");
  return match ? "knyttet" : "ny";
}

type VdStatus = { sidst_ok?: string | null; sidst_antal?: number | null; lavt_siden?: string | null };

// Kunne en melding ikke gemmes i denne kørsel, må en hændelse lige ved den ikke lukkes. Næste kørsel afgør det.
async function måskeStadigMeldt(haendelseId: string | null, fejlede: Array<{ id: string; slut: boolean }>) {
  if (!haendelseId || !fejlede.length) return false;
  const { data: h, error } = await db.from("haendelser").select("id,status,kategori,titel,adresse,tekst,lat,lon").eq("id", haendelseId).maybeSingle();
  if (error) throw new Error(error.message);
  return !!h && muligDatex(h, fejlede);
}

async function hent() {
  // Ret hængende fotografer, før feedet hentes. En nede eller ugyldig fil må ikke lade dem stå.
  // Fejler det, hentes feedet alligevel. Næste kørsel prøver igen.
  let rækkeFejl = "";
  try {
    await retHaengendeFotografer();
  } catch (e) {
    rækkeFejl = String((e as Error).message ?? e).slice(0, 500);
  }
  // Kolonnerne sidst_antal og lavt_siden mangler, indtil datex.sql er kørt.
  // Uden sidst_antal lukkes intet. Uden lavt_siden lukkes intet, så længe antallet er faldet.
  let status: VdStatus | null = null;
  let harAntal = false;
  let harLavt = false;
  for (const kolonner of ["sidst_ok,sidst_antal,lavt_siden", "sidst_ok,sidst_antal", "sidst_ok"]) {
    const { data, error } = await db.from("vd_status").select(kolonner).eq("id", 1).maybeSingle();
    if (!error) {
      status = data as unknown as VdStatus | null;
      harAntal = kolonner.includes("sidst_antal");
      harLavt = kolonner.includes("lavt_siden");
      break;
    }
    // Kun en manglende kolonne må springes over. Andre læsefejl stopper kørslen.
    const manglerKolonne = error.code === "42703" || /column .*(sidst_antal|lavt_siden)/i.test(error.message || "");
    if (!manglerKolonne || kolonner === "sidst_ok") {
      await db.from("vd_status").upsert({ id: 1, fejl: error.message.slice(0, 500) });
      return { ok: false, fejl: error.message };
    }
  }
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
  const situationer = fil.situationer ?? [];
  const setIFilen = new Set(fil.ids ?? situationer.map((s) => s.id));
  let nye = 0, knyttet = 0, lukket = 0;
  const fejlede: typeof situationer = [];
  for (const s of situationer.filter((x) => !x.slut)) {
    // Én melding, der fejler, må ikke stoppe resten. Den prøves igen ved næste kørsel.
    try {
      const resultat = await opretEllerKnyt(s);
      if (resultat === "ny") nye++;
      if (resultat === "knyttet") knyttet++;
    } catch (e) {
      rækkeFejl = String((e as Error).message ?? e).slice(0, 500);
      fejlede.push(s);
    }
  }
  const antal = situationer.length;
  // Uden kolonnen kan sidste antal ikke læses. Så lukkes intet, men nye hændelser oprettes.
  const nuMs = Date.now();
  const hul = !status?.sidst_ok || nuMs - new Date(status.sidst_ok).getTime() > HUL_MS;
  const vurdering = vurderAntal(antal, status?.sidst_antal ?? null, hul ? null : status?.lavt_siden ?? null, nuMs, setIFilen.size);
  const skalLukke = harAntal && vurdering.luk;
  let lukkeFejl = "";
  if (skalLukke) {
    const åbne = await alleVdUheld(true);
    // Først: hvilke hændelser har stadig mindst én situation i filen? De må ikke lukkes,
    // selv om en anden situation på samme hændelse er forsvundet.
    const beskyttet = new Set<string>();
    const forsvundne: typeof åbne = [];
    for (const row of åbne) {
      const iFilen = situationer.find((s) => s.id === row.situation_id);
      // Stadig i filen, men filtreret fra, er ikke det samme som at meldingen er væk.
      const stadigÅben = iFilen ? !iFilen.slut : setIFilen.has(row.situation_id);
      if (!stadigÅben) forsvundne.push(row);
      else if (row.haendelse_id) beskyttet.add(row.haendelse_id);
    }
    for (const row of forsvundne) {
      try {
        if (row.haendelse_id && beskyttet.has(row.haendelse_id)) await lukKobling(row.situation_id);
        else if (await måskeStadigMeldt(row.haendelse_id, fejlede)) continue;
        else if (await luk(row.haendelse_id, row.situation_id)) lukket++;
      } catch (e) {
        lukkeFejl = String((e as Error).message ?? e).slice(0, 500);
      }
    }
    try {
      lukket += await lukUdenDatex(situationer, beskyttet);
    } catch (e) {
      lukkeFejl = String((e as Error).message ?? e).slice(0, 500);
    }
  }
  rækkeFejl = lukkeFejl || rækkeFejl;
  const gemt: Record<string, unknown> = { id: 1, sidst_ok: new Date().toISOString(), fejl: rækkeFejl || null };
  const { error: gemFejl } = await db.from("vd_status").upsert(gemt);
  if (gemFejl) throw new Error(gemFejl.message);
  // Gem grundlaget kun, hvis ingen anden kørsel har nået at skrive et nyere tal.
  // Fejlede en lukning, beholdes det gamle grundlag, så lukningen prøves igen.
  if (harAntal && !lukkeFejl) await gemGrundlag(status, vurdering, harLavt);
  if (rækkeFejl) return { ok: false, fejl: rækkeFejl, i_filen: antal, nye, knyttet, lukket, luk_sprunget: !skalLukke };
  return { ok: true, i_filen: antal, nye, knyttet, lukket, luk_sprunget: !skalLukke };
}

async function gemGrundlag(læst: VdStatus | null, ny: { grundlag: number | null; lavtSiden: string | null }, harLavt: boolean) {
  const fra = læst?.sidst_antal ?? null;
  const felter: Record<string, unknown> = {};
  if (ny.grundlag !== fra) felter.sidst_antal = ny.grundlag;
  if (harLavt && ny.lavtSiden !== (læst?.lavt_siden ?? null)) felter.lavt_siden = ny.lavtSiden;
  if (!Object.keys(felter).length) return;
  // Har en anden kørsel nået at skrive et andet grundlag, står dens tal. Næste kørsel vurderer igen.
  let q = db.from("vd_status").update(felter).eq("id", 1);
  q = fra == null ? q.is("sidst_antal", null) : q.eq("sidst_antal", fra);
  const { error } = await q;
  if (error) throw new Error(error.message);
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
    const fejl = String((e as Error).message ?? e).slice(0, 500);
    await db.from("vd_status").upsert({ id: 1, fejl });
    return json({ ok: false, fejl }, 500);
  }
});
