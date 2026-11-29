// Hyldest: bogopslag og forslag for indloggede brugere.
//  { q, max }        → Google Books med hemmelig nøgle (GOOGLE_BOOKS_KEY under Edge Functions → Secrets).
//  { isbn }          → dansk opslag. Først i det fælles katalog (bekræftede data), ellers hos Bog & idé
//                      (udgave, format, sider, forlag, dato, originaltitel, stort cover). Svaret gemmes i kataloget,
//                      så samme bog aldrig slås op i butikken igen (butikker blokerer gentagne automatiske opslag).
//  { forslag }       → hurtige forslag, mens man skriver: kataloget + Google Books.
//  { ai, kandidater }→ AI-tolkning af løse beskrivelser og stavefejl (ANTHROPIC_API_KEY). Kun forslag, der kan
//                      genfindes i kataloget eller hos Google, sendes tilbage.
// Der sendes kun søgeord/ISBN videre – aldrig brugerdata.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import Anthropic from "npm:@anthropic-ai/sdk";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const APP = Deno.env.get("HYLDEST_URL") || "https://hyldest.hrc-fotos.dk";
const NOEGLE = Deno.env.get("GOOGLE_BOOKS_KEY") || "";
const AI_NOEGLE = Deno.env.get("ANTHROPIC_API_KEY") || "";
const CORS = {
  "Access-Control-Allow-Origin": APP,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Vary": "Origin",
};
const UA = { "User-Agent": "Mozilla/5.0 (compatible; Hyldest-bogopslag/1.0)" };
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// ---------- Google Books ----------
async function google(q: string, max: number) {
  const url = new URL("https://www.googleapis.com/books/v1/volumes");
  url.searchParams.set("q", q);
  url.searchParams.set("maxResults", String(max));
  url.searchParams.set("printType", "books");
  if (NOEGLE) url.searchParams.set("key", NOEGLE);
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (r.status === 429 || r.status === 403) return { status: 429, data: null };
    if (!r.ok) return { status: r.status, data: null };
    return { status: 200, data: await r.json() };
  } catch {
    return { status: 504, data: null };
  }
}
type Forslag = { titel: string; forfattere: string[]; isbn?: string; cover?: string; udgivet?: string; forlag?: string; originaltitel?: string; serie?: string; kilde: string; begrundelse?: string };
function fraGoogle(v: { volumeInfo?: Record<string, unknown> }): Forslag | null {
  const i = (v.volumeInfo || {}) as Record<string, any>;
  if (!i.title) return null;
  const ids: { type: string; identifier: string }[] = i.industryIdentifiers || [];
  return {
    titel: String(i.title) + (i.subtitle ? `: ${i.subtitle}` : ""),
    forfattere: i.authors || [],
    isbn: ids.find((x) => x.type === "ISBN_13")?.identifier,
    cover: (i.imageLinks?.thumbnail || i.imageLinks?.smallThumbnail || "").replace(/^http:/, "https:").replace("&edge=curl", "") || undefined,
    udgivet: i.publishedDate,
    forlag: i.publisher,
    kilde: "Google Books",
  };
}

// ---------- Bog & idé (kun ISBN, kun når kataloget ikke har bogen) ----------
const afkod = (s: string) => s
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const MD: Record<string, string> = { januar: "01", februar: "02", marts: "03", april: "04", maj: "05", juni: "06", juli: "07", august: "08", september: "09", oktober: "10", november: "11", december: "12" };
const FORMAT: Record<string, string> = { Paperback: "Paperback", Hardcover: "Indbundet", EBook: "E-bog", AudiobookFormat: "Lydbog", GraphicNovel: "" };

async function bogIde(isbn: string) {
  const s = await fetch(`https://www.bog-ide.dk/search/suggest.json?q=${isbn}&resources%5Btype%5D=product&resources%5Blimit%5D=4`,
    { headers: UA, signal: AbortSignal.timeout(6000) }).then((r) => r.ok ? r.json() : null).catch(() => null);
  const kandidater: string[] = (s?.resources?.results?.products || []).map((p: { url?: string }) => String(p.url || "").split("?")[0]).filter((u: string) => u.startsWith("/products/"));
  for (const sti of kandidater.slice(0, 3)) {
    const html = await fetch(`https://www.bog-ide.dk${sti}`, { headers: UA, signal: AbortSignal.timeout(8000) }).then((r) => r.ok ? r.text() : "").catch(() => "");
    if (!html) continue;
    let ld: Record<string, unknown> | null = null;
    for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
      try {
        const o = JSON.parse(m[1]);
        const t = ([] as string[]).concat(o["@type"] || []);
        if (t.includes("Book") || t.includes("Product")) { ld = o; break; }
      } catch { /* næste */ }
    }
    if (!ld || String(ld.isbn || ld.gtin13 || "") !== isbn) continue; // forkert bog – søgningen giver tilfældige varer ved ukendt ISBN

    const tekst = afkod(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, "\n")).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n");
    const spec = (navn: string) => (tekst.match(new RegExp(`\\n\\s*${navn}\\s*\\n\\s*([^\\n]{1,200})`)) || [])[1]?.trim() || "";
    const og = (p: string) => afkod((html.match(new RegExp(`<meta property="og:${p}" content="([^"]*)"`)) || [])[1] || "");
    const forfattere = ([] as { name?: string }[]).concat((ld.author as { name?: string }[]) || [])
      .map((a) => String(a?.name || "").trim()).filter((n) => n && !/\bLtd\.?$|\bA\/S$|\bApS$/i.test(n));
    let udgivet = String(ld.datePublished || "");
    if (!udgivet) {
      const d = spec("Udgivelsesdato").match(/(\d{1,2})\. (\w+) (\d{4})/);
      if (d && MD[d[2].toLowerCase()]) udgivet = `${d[3]}-${MD[d[2].toLowerCase()]}-${d[1].padStart(2, "0")}`;
    }
    const fmt = String(ld.bookFormat || "").split("/").pop() || "";
    const udgave = spec("Udgave");
    const billede = ([] as string[]).concat((ld.image as string[]) || [])[0] || og("image");
    return {
      isbn,
      titel: afkod(String(ld.name || "")),
      forfattere: [...new Set(forfattere)],
      forlag: afkod(String((ld.publisher as { name?: string })?.name || spec("Forlag") || "")),
      udgivet,
      udgave: /^\d+$/.test(udgave) ? `${udgave}. udgave` : udgave,
      format: FORMAT[fmt] ?? (spec("Format") ? spec("Format").charAt(0) + spec("Format").slice(1).toLowerCase() : ""),
      sider: Number(ld.numberOfPages) || Number(spec("Sideantal")) || null,
      sprog: String(ld.inLanguage || "").slice(0, 5),
      originaltitel: spec("Originaltitel"),
      beskrivelse: og("description"),
      cover: billede.replace(/^http:/, "https:").replace(/width=\d+/, "width=600"),
      kilde: "Bog & idé",
    };
  }
  return null;
}

// ---------- Kataloget ----------
async function fraKatalog(isbn: string) {
  const { data: u } = await db.from("udgaver").select("*, vaerker(titel, originaltitel, serie, serie_nr, vaerk_forfatter(forfattere(navn)))")
    .eq("isbn", isbn).eq("verificeret", true).maybeSingle();
  if (!u || !u.titel || !/Bog & idé/.test(u.kilde || "")) return null; // kun komplette danske data – ellers prøv butikken
  const v = u.vaerker || {};
  return {
    isbn, titel: v.titel || u.titel, undertitel: u.undertitel, forfattere: (v.vaerk_forfatter || []).map((x: any) => x.forfattere?.navn).filter(Boolean),
    forlag: u.forlag, udgivet: u.udgivet, udgave: u.udgave, format: u.format, sider: u.sider, sprog: u.sprog,
    originaltitel: v.originaltitel, serie: v.serie, serie_nr: v.serie_nr, beskrivelse: u.beskrivelse, cover: u.cover, kilde: u.kilde,
  };
}
async function iKatalog(bog: Record<string, unknown>) {
  try { await db.rpc("katalog_gem", { p: bog, bekraeftet: true }); } catch { /* kataloget må ikke spærre opslaget */ }
}
async function katalogSoeg(q: string, antal = 6): Promise<Forslag[]> {
  const { data } = await db.rpc("katalog_soeg", { q, antal });
  return (data || []).map((r: any) => ({
    titel: r.titel, forfattere: r.forfattere || [], isbn: r.isbn || undefined, cover: r.cover || undefined, udgivet: r.udgivet || undefined,
    forlag: r.forlag || undefined, originaltitel: r.originaltitel || undefined, serie: r.serie || undefined, kilde: "Katalog",
  }));
}

// ---------- AI ----------
const ai = AI_NOEGLE ? new Anthropic({ apiKey: AI_NOEGLE }) : null;
const AI_SKEMA = {
  type: "object",
  properties: {
    tolkning: { type: "string", description: "Kort dansk sætning om hvad brugeren sandsynligvis leder efter" },
    forslag: {
      type: "array",
      items: {
        type: "object",
        properties: {
          titel: { type: "string", description: "Bogens titel, helst den danske udgaves titel hvis den findes" },
          forfatter: { type: "string" },
          begrundelse: { type: "string", description: "Højst 12 ord på dansk" },
        },
        required: ["titel", "forfatter", "begrundelse"],
        additionalProperties: false,
      },
    },
  },
  required: ["tolkning", "forslag"],
  additionalProperties: false,
};
const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
const ligner = (a: string, b: string) => { const x = norm(a), y = norm(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };

async function aiForslag(tekst: string, kandidater: Forslag[]) {
  if (!ai) return { status: 503, tolkning: "", forslag: [] as Forslag[] };
  const liste = kandidater.slice(0, 12).map((k, i) => `${i + 1}. ${k.titel} – ${k.forfattere.join(", ")}${k.udgivet ? ` (${k.udgivet.slice(0, 4)})` : ""}`).join("\n");
  const svar = await ai.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 2000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: AI_SKEMA } },
    system:
      "Du hjælper en dansk læser med at finde den bog, hun tænker på, ud fra en løs beskrivelse, et titelbid, en stavefejl eller en handling. " +
      "Foreslå 1-5 rigtige, udgivne bøger, mest sandsynlige først. Brug den danske titel, hvis bogen findes på dansk. " +
      "Opfind aldrig titler. Er du i tvivl, så foreslå færre. Søgeresultater fra kataloget og Google står nedenfor, hvis der er nogen; brug dem, når de passer.",
    messages: [{ role: "user", content: `Brugeren skrev: "${tekst.slice(0, 300)}"\n\nSøgeresultater:\n${liste || "(ingen)"}` }],
  } as any);
  if ((svar as any).stop_reason === "refusal") return { status: 200, tolkning: "", forslag: [] };
  const tekstBlok = (svar.content as any[]).find((b) => b.type === "text");
  let res: { tolkning: string; forslag: { titel: string; forfatter: string; begrundelse: string }[] };
  try { res = JSON.parse(tekstBlok?.text || "{}"); } catch { return { status: 200, tolkning: "", forslag: [] }; }

  // Kontrollér hvert forslag: først mod kandidaterne/kataloget, ellers mod Google. Uden kontrol – intet forslag.
  const kontrolleret: Forslag[] = [];
  for (const f of (res.forslag || []).slice(0, 5)) {
    let fundet = kandidater.find((k) => ligner(k.titel, f.titel) && k.forfattere.some((a) => ligner(a, f.forfatter)));
    if (!fundet) {
      const k = await katalogSoeg(`${f.titel} ${f.forfatter}`, 3);
      fundet = k.find((x) => ligner(x.titel, f.titel));
    }
    if (!fundet) {
      const g = await google(`intitle:${f.titel} inauthor:${f.forfatter}`, 5);
      fundet = (g.data?.items || []).map(fraGoogle).find((x: Forslag | null) => x && ligner(x.titel, f.titel)) || undefined;
    }
    if (fundet && !kontrolleret.some((x) => ligner(x.titel, fundet!.titel))) kontrolleret.push({ ...fundet, begrundelse: f.begrundelse, kilde: `AI · ${fundet.kilde}` });
  }
  return { status: 200, tolkning: res.tolkning || "", forslag: kontrolleret };
}

// ---------- Indgang ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ fejl: "Kun POST." }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: u } = token ? await db.auth.getUser(token) : { data: null };
  if (!u?.user) return json({ fejl: "Log ind først." }, 401);

  const body = await req.json().catch(() => ({}));

  if (body.isbn) {
    const isbn = String(body.isbn).replace(/\D/g, "");
    if (!/^97[89]\d{10}$/.test(isbn)) return json({ fejl: "Ugyldigt ISBN." }, 400);
    try {
      const k = await fraKatalog(isbn);
      if (k) return json({ status: 200, data: k });
      const d = await bogIde(isbn);
      if (d) await iKatalog(d);
      return json({ status: 200, data: d });
    } catch { return json({ status: 504, data: null }); }
  }

  if (typeof body.forslag === "string") {
    const q = body.forslag.trim().slice(0, 200);
    if (q.length < 2) return json({ status: 200, forslag: [] });
    const [k, g] = await Promise.all([katalogSoeg(q, 6), google(q, 8)]);
    const fraG = (g.data?.items || []).map(fraGoogle).filter(Boolean) as Forslag[];
    const alle = [...k];
    for (const x of fraG) if (!alle.some((y) => (x.isbn && y.isbn === x.isbn) || (ligner(y.titel, x.titel) && y.forfattere.some((a) => x.forfattere.some((b) => ligner(a, b)))))) alle.push(x);
    return json({ status: 200, forslag: alle.slice(0, 10), google: g.status, ai: !!ai });
  }

  if (typeof body.ai === "string") {
    const q = body.ai.trim().slice(0, 300);
    if (q.length < 3) return json({ status: 200, tolkning: "", forslag: [] });
    const kandidater: Forslag[] = Array.isArray(body.kandidater) ? body.kandidater.slice(0, 12).filter((x: Forslag) => x && typeof x.titel === "string")
      .map((x: Forslag) => ({ ...x, titel: String(x.titel).slice(0, 300), forfattere: (x.forfattere || []).map(String).slice(0, 10) })) : [];
    try { return json(await aiForslag(q, kandidater)); }
    catch (e) {
      if (e instanceof Anthropic.RateLimitError) return json({ status: 429, tolkning: "", forslag: [] });
      if (e instanceof Anthropic.AuthenticationError) return json({ status: 503, tolkning: "", forslag: [] });
      return json({ status: 502, tolkning: "", forslag: [] });
    }
  }

  const q = String(body.q || "").trim().slice(0, 200);
  const max = Math.min(Math.max(Number(body.max) || 10, 1), 20);
  if (!q) return json({ fejl: "Mangler søgeord." }, 400);
  return json(await google(q, max));
});
