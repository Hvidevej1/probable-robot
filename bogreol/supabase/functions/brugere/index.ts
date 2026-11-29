// Ex Libris: en admin inviterer nye brugere eller fjerner adgang.
// Invitationen gemmes, og Supabase sender en mail med et link til appen. Den nye trykker på linket,
// er logget ind og vælger sin adgangskode. Kan mailen ikke sendes (fx Supabases grænse for mails pr. time),
// svares der med et link, som admin selv kan sende.
// Kun brugere med rollen "admin" kan kalde funktionen (tjekkes her – deploy med --no-verify-jwt).
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const APP = Deno.env.get("EXLIBRIS_URL") || "https://exlibris.hrc-fotos.dk";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function admin(req: Request) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data } = await db.auth.getUser(token);
  if (!data?.user) return null;
  const { data: p } = await db.from("profiles").select("id, rolle").eq("id", data.user.id).single();
  return p?.rolle === "admin" ? p.id : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const mig = await admin(req);
  if (!mig) return json({ ok: false, fejl: "Kun en admin kan styre brugere." }, 401);
  const body = await req.json().catch(() => ({}));

  // ---- fjern adgang ----
  if (body.slet) {
    const email = String(body.slet.email || "").trim().toLowerCase();
    const id = body.slet.id ? String(body.slet.id) : null;
    if (id === mig) return json({ ok: false, fejl: "Du kan ikke fjerne din egen adgang." }, 400);
    if (id) {
      const { data: p } = await db.from("profiles").select("rolle").eq("id", id).maybeSingle();
      if (p?.rolle === "admin") {
        const { count } = await db.from("profiles").select("id", { count: "exact", head: true }).eq("rolle", "admin");
        if ((count ?? 0) <= 1) return json({ ok: false, fejl: "Der skal være mindst én admin." }, 400);
      }
      const { error } = await db.auth.admin.deleteUser(id); // bøger og profil slettes med (on delete cascade)
      if (error) return json({ ok: false, fejl: error.message }, 500);
    }
    if (email) await db.from("invitationer").delete().eq("email", email);
    return json({ ok: true });
  }

  // ---- inviter (eller send igen) ----
  const i = body.inviter;
  if (!i) return json({ ok: false, fejl: "Mangler oplysninger." }, 400);
  const email = String(i.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, fejl: "Skriv en gyldig e-mail." }, 400);
  const rolle = i.rolle === "admin" ? "admin" : "bruger";

  const { data: findes } = await db.from("invitationer").select("email, brugt").eq("email", email).maybeSingle();
  if (findes?.brugt) return json({ ok: false, fejl: "Den e-mail har allerede en bruger." }, 409);
  if (findes && !body.igen) return json({ ok: false, fejl: "Den e-mail er allerede inviteret. Brug \"Send igen\"." }, 409);
  const række = { email, rolle, inviteret_af: mig, navn: String(i.navn || "").trim().slice(0, 100) || null };
  const gem = findes
    ? await db.from("invitationer").update(body.igen ? { inviteret_af: mig } : række).eq("email", email)
    : await db.from("invitationer").insert(række);
  if (gem.error) return json({ ok: false, fejl: gem.error.message }, 500);

  const redirectTo = `${APP}/`;
  const { error } = await db.auth.admin.inviteUserByEmail(email, { redirectTo, data: { name: række.navn } });
  if (!error) return json({ ok: true, mail: true });

  let link: string | undefined;
  for (const type of ["invite", "magiclink"] as const) {
    const r = await db.auth.admin.generateLink({ type, email, options: { redirectTo } });
    if (!r.error) { link = r.data.properties?.action_link; break; }
  }
  const grund = /rate|limit/i.test(error.message) ? "Supabase har sendt for mange mails den seneste time."
    : /already|registered|exists/i.test(error.message) ? "Brugeren findes allerede, men har ikke logget ind endnu."
    : error.message;
  return json({ ok: true, mail: false, link, fejl: grund });
});
