// Hyldest: bogopslag for indloggede brugere.
//  { q, max } → Google Books med hemmelig nøgle (GOOGLE_BOOKS_KEY under Edge Functions → Secrets).
//               Uden nøgle deler alle apps én fælles daglig kvote hos Google, som ofte er brugt op.
//  { isbn }   → dansk opslag hos Bog & idé (udgave, format, sider, forlag, dato, originaltitel, stort cover),
//               som Google og Open Library sjældent har for danske udgaver. Bogen bruges kun, hvis ISBN matcher.
// Der sendes kun søgeord/ISBN videre – aldrig brugerdata.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const APP = Deno.env.get("HYLDEST_URL") || "https://hyldest.hrc-fotos.dk";
const NOEGLE = Deno.env.get("GOOGLE_BOOKS_KEY") || "";
const CORS = {
  "Access-Control-Allow-Origin": APP,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Vary": "Origin",
};
const UA = { "User-Agent": "Mozilla/5.0 (compatible; Hyldest-bogopslag/1.0)" };
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json" } });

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

    // Specifikationer (Udgave, Format, Originaltitel …) fra sidens tekst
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
    try { return json({ status: 200, data: await bogIde(isbn) }); } catch { return json({ status: 504, data: null }); }
  }
  const q = String(body.q || "").trim().slice(0, 200);
  const max = Math.min(Math.max(Number(body.max) || 10, 1), 20);
  if (!q) return json({ fejl: "Mangler søgeord." }, 400);
  return json(await google(q, max));
});
