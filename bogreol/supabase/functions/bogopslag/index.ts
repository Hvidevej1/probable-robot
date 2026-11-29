// Hyldest: opslag i Google Books med en hemmelig nøgle (GOOGLE_BOOKS_KEY under Edge Functions → Secrets).
// Uden nøgle deler alle apps én fælles daglig kvote hos Google, som ofte er brugt op – derfor går opslag herigennem.
// Kun indloggede brugere kan bruge den, så fremmede ikke kan bruge kvoten. Der sendes kun søgeord/ISBN til Google.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const APP = Deno.env.get("HYLDEST_URL") || "https://hyldest.hrc-fotos.dk";
const NOEGLE = Deno.env.get("GOOGLE_BOOKS_KEY") || "";
const CORS = {
  "Access-Control-Allow-Origin": APP,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Vary": "Origin",
};
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ fejl: "Kun POST." }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: u } = token ? await db.auth.getUser(token) : { data: null };
  if (!u?.user) return json({ fejl: "Log ind først." }, 401);

  const body = await req.json().catch(() => ({}));
  const q = String(body.q || "").trim().slice(0, 200);
  const max = Math.min(Math.max(Number(body.max) || 10, 1), 20);
  if (!q) return json({ fejl: "Mangler søgeord." }, 400);

  const url = new URL("https://www.googleapis.com/books/v1/volumes");
  url.searchParams.set("q", q);
  url.searchParams.set("maxResults", String(max));
  url.searchParams.set("printType", "books");
  if (NOEGLE) url.searchParams.set("key", NOEGLE);

  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (r.status === 429 || r.status === 403) return json({ status: 429, data: null });
    if (!r.ok) return json({ status: r.status, data: null });
    return json({ status: 200, data: await r.json() });
  } catch {
    return json({ status: 504, data: null });
  }
});
