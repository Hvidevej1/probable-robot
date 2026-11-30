// Hyldest: en admin opretter (inviterer) nye brugere eller fjerner adgang.
// Invitationen gemmes, og Supabase sender en mail med et link til appen. Den nye trykker på linket,
// er logget ind og vælger sin adgangskode. Kan mailen ikke sendes (fx Supabases grænse for mails pr. time),
// svares der med et engangslink, som admin selv kan sende – men KUN til konti, der aldrig har været logget ind,
// så en admin ikke kan bruge funktionen til at logge ind som en aktiv bruger.
// Kun brugere med rollen "admin" kan kalde funktionen (tjekkes her – deploy med --no-verify-jwt).
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const APP = Deno.env.get("HYLDEST_URL") || "https://hyldest.hrc-fotos.dk";
const CORS = {
  "Access-Control-Allow-Origin": APP,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Vary": "Origin",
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

// Findes der allerede en konto med denne e-mail – og har den været brugt?
async function konto(email: string) {
  const { data: p } = await db.from("profiles").select("id").eq("email", email).maybeSingle();
  if (!p) return null;
  const { data } = await db.auth.admin.getUserById(p.id);
  return data?.user ? { id: p.id, brugt: !!data.user.last_sign_in_at } : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, fejl: "Kun POST." }, 405);
  const mig = await admin(req);
  if (!mig) return json({ ok: false, fejl: "Kun en admin kan styre brugere." }, 401);
  const body = await req.json().catch(() => ({}));

  // ---- fjern adgang (bruger og/eller invitation) ----
  if (body.slet) {
    const email = String(body.slet.email || "").trim().toLowerCase();
    const id = body.slet.id ? String(body.slet.id) : null;
    if (id === mig) return json({ ok: false, fejl: "Du kan ikke fjerne din egen adgang." }, 400);
    if (id) {
      const { data: p } = await db.from("profiles").select("rolle, email").eq("id", id).maybeSingle();
      if (!p) return json({ ok: false, fejl: "Brugeren findes ikke." }, 404);
      if (p.rolle === "admin") {
        const { count } = await db.from("profiles").select("id", { count: "exact", head: true }).eq("rolle", "admin");
        if ((count ?? 0) <= 1) return json({ ok: false, fejl: "Der skal være mindst én admin." }, 400);
      }
      // Brugerens egne e-bogsfiler slettes først (de ligger i brugerens private mappe i fillageret)
      try {
        const { data: filer } = await db.storage.from("eboeger").list(id, { limit: 1000 });
        if (filer?.length) await db.storage.from("eboeger").remove(filer.map((f) => `${id}/${f.name}`));
      } catch { /* oprydning må ikke spærre for at fjerne brugeren */ }
      const { error } = await db.auth.admin.deleteUser(id); // profil, bøger og e-bogsoplysninger slettes med (on delete cascade)
      if (error) return json({ ok: false, fejl: error.message }, 500);
      if (p.email) await db.from("invitationer").delete().eq("email", p.email);
    } else if (email) {
      if (await konto(email)) return json({ ok: false, fejl: "Der findes en bruger med den e-mail. Fjern brugeren i stedet." }, 409);
      await db.from("invitationer").delete().eq("email", email);
    }
    return json({ ok: true });
  }

  // ---- opret / send igen ----
  const i = body.inviter;
  if (!i) return json({ ok: false, fejl: "Mangler oplysninger." }, 400);
  const email = String(i.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return json({ ok: false, fejl: "Skriv en gyldig e-mail." }, 400);
  const rolle = i.rolle === "admin" ? "admin" : "bruger";
  const navn = String(i.navn || "").trim().slice(0, 100) || null;

  const findes = await konto(email);
  if (findes?.brugt) return json({ ok: false, fejl: "Den e-mail har allerede en aktiv bruger." }, 409);
  if (findes && !body.igen) return json({ ok: false, fejl: "Den e-mail er allerede inviteret. Brug \"Send igen\"." }, 409);

  if (!findes) {
    const { error: e } = await db.from("invitationer").upsert({ email, rolle, navn, inviteret_af: mig, brugt: null }, { onConflict: "email" });
    if (e) return json({ ok: false, fejl: e.message }, 500);
  }

  const redirectTo = `${APP}/`;
  if (!findes) {
    const { error } = await db.auth.admin.inviteUserByEmail(email, { redirectTo, data: { name: navn } });
    if (!error) return json({ ok: true, mail: true });
    return reserve(email, redirectTo, error.message);
  }
  // Send igen: kontoen findes, men har aldrig været brugt → nyt invitations-/loginlink
  const { error } = await db.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo, shouldCreateUser: false } });
  if (!error) return json({ ok: true, mail: true });
  return reserve(email, redirectTo, error.message);
});

async function reserve(email: string, redirectTo: string, besked: string) {
  // Kun konti der aldrig har været logget ind (tjekket ovenfor) – linket virker én gang
  let link: string | undefined;
  for (const type of ["invite", "magiclink"] as const) {
    const r = await db.auth.admin.generateLink({ type, email, options: { redirectTo } });
    if (!r.error) { link = r.data.properties?.action_link; break; }
  }
  const grund = /rate|limit/i.test(besked) ? "Supabase har sendt for mange mails den seneste time." : besked;
  return json({ ok: true, mail: false, link, fejl: grund });
}
