// Fotovagt: døgnrapporten som en side pr. dag på hrc-fotos.dk (WordPress), så den kan findes på Google.
// Siden lægges under "Døgnrapport"-siden: https://hrc-fotos.dk/doegnrapport/ÅÅÅÅ-MM-DD/
// Indhold: kun det offentlige fra databasefunktionen doegnrapport() (kategori, by/område, vejr, nyhedslinks,
// offentlige kommentarer) – aldrig adresser, navne eller interne noter.
//
// Sidens HTML er bygget, så WordPress' rensning (wp_kses) ikke fjerner noget: ingen <script> og ingen <iframe>
// (temaet fjerner dem – det gav "addEventListener(…)" som synlig tekst). Kun almindelige tags med inline-stil.
// Det interaktive kort er et link til vagt.hrc-fotos.dk/doegn.html?dag=…
//
// Kaldes af pg_cron hver morgen for i går (og kan kaldes med {"dag":"ÅÅÅÅ-MM-DD"} eller {"dage":30} for at efterfylde).
// Kræver headeren x-fotovagt-secret (samme hemmelighed som push), eller en bruger med rollen "kontor".
// Hemmeligheder i Supabase → Edge Functions → Secrets (lægges ind af ejeren, aldrig i koden):
//   WP_URL       fx https://hrc-fotos.dk
//   WP_APP_KODE  samme hemmelige kode som i WordPress-pluginet "Fotovagt Døgnrapport"
// (WP_BRUGER bruges ikke længere – Simply.com fjerner Authorization-headeren.)
// Deploy med verify_jwt = false (adgangen tjekkes her).
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const WP = (Deno.env.get("WP_URL") || "https://hrc-fotos.dk").replace(/\/+$/, "");
const KODE = (Deno.env.get("WP_APP_KODE") || "").replace(/\s+/g, "");
const APP = "https://vagt.hrc-fotos.dk";
const MIN_HAENDELSER = 3;   // dage med meget lidt indhold får ingen side (tynde sider skader placeringen)
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const TZ = "Europe/Copenhagen";

async function adgang(req: Request) {
  const hemmelig = req.headers.get("x-fotovagt-secret");
  if (hemmelig) {
    const { data } = await db.from("intern").select("cron_secret").eq("id", 1).single();
    return !!data?.cron_secret && hemmelig === data.cron_secret;
  }
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const { data } = await db.auth.getUser(token);
  if (!data?.user) return false;
  const { data: p } = await db.from("profiles").select("rolle").eq("id", data.user.id).single();
  return p?.rolle === "kontor";
}

async function wpPlugin(path: string, init: RequestInit = {}) {
  const r = await fetch(`${WP}/wp-json/fotovagt/v1/${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "x-fotovagt-wp-secret": KODE, ...(init.headers || {}) },
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`WordPress ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : {};
}

const dagTekst = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("da-DK", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const kl = (iso: string) => new Date(iso).toLocaleTimeString("da-DK", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
const time = (iso: string) => +new Intl.DateTimeFormat("da-DK", { hour: "numeric", hourCycle: "h23", timeZone: TZ }).format(new Date(iso));
const flyt = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const GRUPPE_FLERTAL: Record<string, string> = { Brand: "brande", Trafik: "trafikhændelser", Politi: "politisager", Redning: "redningsopgaver", Lægehelikopter: "lægehelikopterudkald", Indsatsleder: "indsatsledere sendt", Miljø: "miljøhændelser", Vejr: "vejrhændelser", Forsyning: "forsyningsfejl", Andet: "andre hændelser" };
const IKON: Record<string, string> = { Brand: "🔥", Trafik: "🚗", Politi: "🚓", Redning: "🛟", Lægehelikopter: "🚁", Indsatsleder: "🧑‍🚒", Miljø: "☣️", Vejr: "🌧️", Forsyning: "🔧", Andet: "📍" };
const FARVE: Record<string, string> = { Brand: "#ff5a1f", Trafik: "#e8343a", Politi: "#2f6fe4", Redning: "#f59e0b", Lægehelikopter: "#e11d48", Indsatsleder: "#c2410c", Miljø: "#16a34a", Vejr: "#0ea5e9", Forsyning: "#8b5cf6", Andet: "#8c8c96" };
// deno-lint-ignore no-explicit-any
const gruppe = (h: any) => h.ikon === "helikopter" ? "Lægehelikopter" : h.ikon === "isl" ? "Indsatsleder" : (h.kategori || "Andet");
// deno-lint-ignore no-explicit-any
const overskrift = (h: any) => (!h.overskrift || h.overskrift === h.kategori || h.overskrift === "Hændelse") ? (gruppe(h) === "Andet" ? "Hændelse" : gruppe(h)) : h.overskrift;
const komma = (x: unknown) => String(x).replace(".", ",");
// deno-lint-ignore no-explicit-any
const vejr = (v: any) => !v ? "" : [v.tekst, v.temp != null ? `${komma(v.temp)} °C` : "", v.vind != null ? `${komma(v.vind)} m/s${v.retning && v.retning !== "?" ? ` fra ${v.retning}` : ""}` : ""].filter(Boolean).join(" · ");
// "9300 Syvsten" → "Syvsten" (postnummer er støj i en offentlig oversigt)
const by = (s: string) => String(s || "").replace(/\b\d{4}\s+/g, "").trim();

// Fælles inline-stil (WordPress tillader style-attributter; farver med gennemsigtighed virker i lyst og mørkt tema)
const S = {
  kort: "border:1px solid rgba(127,127,127,.28);border-radius:14px;padding:14px 16px;background:rgba(127,127,127,.06);",
  lille: "font-size:.85rem;opacity:.75;",
  pille: (f: string) => `display:inline-block;font-size:.8rem;font-weight:700;padding:3px 10px;border-radius:99px;border:1px solid ${f};color:${f};margin:0 6px 6px 0;white-space:nowrap;`,
  knap: "display:inline-block;background:#2f80ff;color:#fff;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:12px;",
  knap2: "display:inline-block;border:1px solid rgba(127,127,127,.4);font-weight:600;text-decoration:none;padding:9px 14px;border-radius:10px;margin:0 8px 8px 0;",
};
const TIDSRUM = [
  { navn: "Nat", fra: 0, til: 6, ikon: "🌙" }, { navn: "Morgen og formiddag", fra: 6, til: 12, ikon: "🌅" },
  { navn: "Eftermiddag", fra: 12, til: 18, ikon: "☀️" }, { navn: "Aften", fra: 18, til: 24, ikon: "🌆" },
];

// deno-lint-ignore no-explicit-any
function række(h: any) {
  const g = gruppe(h), f = FARVE[g] || FARVE.Andet;
  // deno-lint-ignore no-explicit-any
  const nyheder = (h.nyheder || []).filter((n: any) => /^https?:\/\//i.test(n.url));
  const detaljer = [
    vejr(h.vejr) ? `🌡️ ${esc(vejr(h.vejr))}` : "",
    h.paa_stedet ? "📷 HRC-Fotos var på stedet" : "",
    // deno-lint-ignore no-explicit-any
    nyheder.length ? `📰 ${nyheder.map((n: any) => `<a href="${esc(n.url)}" target="_blank" rel="noopener nofollow">${esc(n.kilde || "nyhed")}</a>`).join(" · ")}` : "",
  ].filter(Boolean);
  const galleri = /^https:\/\//i.test(h.galleri?.url || '')
    ? `<div style="margin-top:6px;"><a href="${esc(h.galleri.url)}" style="display:inline-block;background:#2f80ff;color:#fff;font-weight:700;text-decoration:none;padding:6px 12px;border-radius:9px;font-size:.9rem;">📸 Se billederne fra stedet</a></div>` : "";
  // deno-lint-ignore no-explicit-any
  const kommentarer = (h.kommentarer || []).map((k: any) => `<div style="${S.lille}margin-top:4px;"><em>kl. ${kl(k.tid)}:</em> ${esc(k.tekst)}</div>`).join("");
  return `<div style="display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-top:1px solid rgba(127,127,127,.2);">
<div style="flex:none;width:58px;font-weight:800;font-variant-numeric:tabular-nums;padding-top:2px;">${kl(h.tid)}</div>
<div style="flex:none;width:34px;height:34px;border-radius:10px;text-align:center;line-height:34px;font-size:18px;background:rgba(127,127,127,.12);border-left:3px solid ${f};">${IKON[g] || "📍"}</div>
<div style="flex:1;min-width:0;"><div style="font-weight:700;">${esc(overskrift(h))}${h.sted ? ` <span style="font-weight:400;opacity:.8;">– ${esc(by(h.sted))}</span>` : ""}</div>
${detaljer.length ? `<div style="${S.lille}">${detaljer.join(" &nbsp;·&nbsp; ")}</div>` : ""}${kommentarer}${galleri}</div></div>`;
}

// deno-lint-ignore no-explicit-any
function sideIndhold(dag: string, data: any) {
  // deno-lint-ignore no-explicit-any
  const hs = [...(data.haendelser || [])].sort((a: any, b: any) => a.tid.localeCompare(b.tid));
  const antal: Record<string, number> = {};
  for (const h of hs) antal[gruppe(h)] = (antal[gruppe(h)] || 0) + 1;
  const sorteret = Object.entries(antal).sort((a, b) => b[1] - a[1]);
  const fordeling = sorteret.map(([k, n]) => `${n} ${n === 1 ? k.toLowerCase() : (GRUPPE_FLERTAL[k] || k.toLowerCase())}`);
  // deno-lint-ignore no-explicit-any
  const byer = [...new Set(hs.map((h: any) => by(h.sted)).filter(Boolean))] as string[];
  const fotoPåStedet = hs.filter((h) => h.paa_stedet).length;
  const medBilleder = hs.filter((h) => /^https:\/\//i.test(h.galleri?.url || ""));
  const dt = dagTekst(dag), Dt = dt[0].toUpperCase() + dt.slice(1);
  const kortLink = `${APP}/doegn.html?dag=${dag}`;

  // 1. Indledning (til Google og læsere) + nøgletal
  const intro = `<p><strong>${esc(Dt)}</strong> registrerede HRC-Fotos ${hs.length} hændelser fra beredskab, politi og trafik i Danmark: ${esc(fordeling.join(", "))}.${fotoPåStedet ? ` HRC-Fotos var på stedet ved ${fotoPåStedet} af dem.` : ""}${medBilleder.length ? ` Se billederne: ${medBilleder.map((h) => `<a href="${esc(h.galleri.url)}">${esc(h.galleri.titel || overskrift(h))}</a>`).join(", ")}.` : ""}</p>`;
  const tal = `<div style="display:flex;flex-wrap:wrap;gap:10px;margin:18px 0;">
<div style="${S.kort}flex:1 1 130px;"><div style="font-size:2rem;font-weight:800;line-height:1;">${hs.length}</div><div style="${S.lille}">hændelser i alt</div></div>
${sorteret.slice(0, 4).map(([k, n]) => `<div style="${S.kort}flex:1 1 130px;border-top:3px solid ${FARVE[k] || FARVE.Andet};"><div style="font-size:1.6rem;font-weight:800;line-height:1;">${IKON[k] || "📍"} ${n}</div><div style="${S.lille}">${esc(n === 1 ? k.toLowerCase() : (GRUPPE_FLERTAL[k] || k.toLowerCase()))}</div></div>`).join("")}
</div>`;
  // 2. Kort-knap (det interaktive kort ligger i Fotovagt – en ramme her ville blive fjernet af WordPress)
  const kort = `<div style="${S.kort}display:flex;flex-wrap:wrap;align-items:center;gap:12px;justify-content:space-between;margin:0 0 24px;">
<div><div style="font-weight:700;">📍 Se døgnets hændelser på kort</div><div style="${S.lille}">Interaktivt kort med filtre for brand, trafik, politi og redning.</div></div>
<a href="${kortLink}" target="_blank" rel="noopener" style="${S.knap}">Åbn kortet</a></div>`;
  // 3. Hændelserne grupperet efter tidspunkt på døgnet
  const grupper = TIDSRUM.map((t) => {
    const del = hs.filter((h) => { const x = time(h.tid); return x >= t.fra && x < t.til; });
    if (!del.length) return "";
    return `<h2 style="margin:28px 0 6px;font-size:1.25rem;">${t.ikon} ${t.navn} <span style="font-weight:400;opacity:.65;font-size:.95rem;">· kl. ${String(t.fra).padStart(2, "0")}–${String(t.til === 24 ? 0 : t.til).padStart(2, "0")} · ${del.length} hændelse${del.length === 1 ? "" : "r"}</span></h2>
<div style="border-bottom:1px solid rgba(127,127,127,.2);">${del.map(række).join("")}</div>`;
  }).join("\n");
  // 4. Byer (lokal søgning) og navigation
  const byListe = byer.length ? `<h2 style="margin:28px 0 8px;font-size:1.1rem;">Steder i døgnets rapport</h2>
<p style="${S.lille}">${byer.slice(0, 60).map(esc).join(" · ")}${byer.length > 60 ? " m.fl." : ""}</p>` : "";
  const nav = `<p style="margin-top:24px;"><a href="${WP}/doegnrapport/${flyt(dag, -1)}/" style="${S.knap2}">← Dagen før</a><a href="${WP}/doegnrapport/" style="${S.knap2}">Alle døgnrapporter</a>${flyt(dag, 1) < iDag() ? `<a href="${WP}/doegnrapport/${flyt(dag, 1)}/" style="${S.knap2}">Dagen efter →</a>` : ""}</p>`;
  const fod = `<p style="${S.lille}margin-top:18px;">Oplysningerne kommer fra offentlige meldinger fra beredskab, politi og trafikinformation – bl.a. <a href="http://www.odin.dk/112puls" target="_blank" rel="noopener">ODIN 1-1-2 puls</a> (Beredskabsstyrelsen) – og kan være foreløbige. Placeringer er kun by eller område. Vejrdata: MET Norway (CC BY 4.0) og DMI. Ved akut fare: ring 112.</p>`;
  return `${intro}\n${tal}\n${kort}\n${grupper}\n${byListe}\n${nav}\n${fod}`;
}
const iDag = () => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date());

async function lavSide(dag: string) {
  const { data, error } = await db.rpc("doegnrapport", { dag });
  if (error) throw new Error(error.message);
  const n = (data?.haendelser || []).length;
  if (n < MIN_HAENDELSER) return { dag, sprunget_over: true, haendelser: n };
  const dt = dagTekst(dag);
  const titel = `Døgnrapport ${dt} – ${n} hændelser`;
  // menu_order: nyeste dag først i listen på "Døgnrapport"-siden
  const r = await wpPlugin("side", {
    method: "POST",
    body: JSON.stringify({ dag, title: titel, content: sideIndhold(dag, data), menu_order: 100000 - Math.round(Date.parse(dag + "T12:00:00Z") / 864e5) }),
  });
  return { dag, haendelser: n, id: r.id, link: r.link, ny: !!r.ny };
}

Deno.serve(async (req) => {
  if (!(await adgang(req))) return json({ ok: false, fejl: "Ikke adgang" }, 401);
  if (!KODE) return json({ ok: false, fejl: "WP_APP_KODE mangler i Supabase → Edge Functions → Secrets." }, 503);
  const body = await req.json().catch(() => ({}));
  if (body.test) {
    try {
      // Tom/ukendt dag: pluginet skal svare med 400 (adgang OK) – ikke 401/404 på selve auth.
      const r = await fetch(`${WP}/wp-json/fotovagt/v1/side`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-fotovagt-wp-secret": KODE },
        body: JSON.stringify({ dag: "test", title: "test", content: "test" }),
      });
      const t = await r.text();
      const adgangOk = r.status !== 401 && r.status !== 403;
      return json({ ok: adgangOk, hemmeligheder: { kode_sat: !!KODE, kode_længde: KODE.length, url: WP }, plugin: { status: r.status, svar: t.slice(0, 300) } }, adgangOk ? 200 : 502);
    } catch (e) {
      return json({ ok: false, hemmeligheder: { kode_sat: !!KODE, kode_længde: KODE.length, url: WP }, fejl: String((e as Error).message || e) }, 502);
    }
  }
  // Forhåndsvisning uden at gemme: {"vis":"ÅÅÅÅ-MM-DD"} giver HTML'en tilbage
  if (/^\d{4}-\d{2}-\d{2}$/.test(body.vis || "")) {
    const { data, error } = await db.rpc("doegnrapport", { dag: body.vis });
    if (error) return json({ ok: false, fejl: error.message }, 500);
    return new Response(sideIndhold(body.vis, data), { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  const dage: string[] = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(body.dag || "")) dage.push(body.dag);
  else {
    const antal = Math.min(Math.max(parseInt(body.dage, 10) || 1, 1), 60);
    for (let i = antal; i >= 1; i--) dage.push(flyt(iDag(), -i));   // i går og bagud – en færdig dag ad gangen
  }
  const resultat = [];
  for (const d of dage) {
    try { resultat.push(await lavSide(d)); } catch (e) { resultat.push({ dag: d, fejl: String((e as Error).message || e) }); }
  }
  return json({ ok: resultat.every((r) => !("fejl" in r)), resultat });
});
