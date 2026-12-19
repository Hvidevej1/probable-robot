// Bogopslag uden Supabase. Bruger egen Postgres + hemmeligheder i miljøet.
// Dækker: { q, max }, { isbn }, { forslag }, { covers }. AI/foto kræver ANTHROPIC_API_KEY.

const UA = { "User-Agent": "Mozilla/5.0 (compatible; Hyldest-bogopslag/1.0)" };
const DBH = "https://dinboghandel.dk";

const paenTitel = (t) => (t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t);
const navneForm = (n) => (n === n.toUpperCase()
  ? n.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
  : n);

function norm(s) {
  return String(s || "")
    .normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/[^a-z0-9æøå]+/gi, " ").trim();
}

const lyd = (w) => w.replace(/ph/g, "f").replace(/th/g, "t").replace(/ch/g, "k").replace(/c/g, "k").replace(/q/g, "k")
  .replace(/w/g, "v").replace(/z/g, "s").replace(/x/g, "ks").replace(/(.)\1+/g, "$1");

function afstand(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let forrige = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const nu = [i];
    for (let j = 1; j <= b.length; j++) nu[j] = Math.min(forrige[j] + 1, nu[j - 1] + 1, forrige[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    forrige = nu;
  }
  return forrige[b.length];
}

const tilladt = (w) => (w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0);
const passerPaa = (q) => {
  const ordene = norm(q).split(" ").filter(Boolean).map((w) => (w.length === 1 ? w : lyd(w)));
  return (tekst) => {
    const ord = norm(tekst).split(" ").map(lyd);
    const raa = norm(tekst).split(" ");
    return ordene.every((w, i) => (w.length === 1
      ? raa.some((o) => (i === ordene.length - 1 ? o.startsWith(w) : o === w))
      : ord.some((o) => {
        if (o === w || afstand(w, o) <= tilladt(w)) return true;
        return i === ordene.length - 1 && (o.startsWith(w) || (w.length >= 4 && afstand(w, o.slice(0, w.length)) <= 1));
      })));
  };
};

async function google(q, max, sprog = "") {
  const url = new URL("https://www.googleapis.com/books/v1/volumes");
  url.searchParams.set("q", q);
  url.searchParams.set("maxResults", String(max));
  url.searchParams.set("printType", "books");
  if (sprog) url.searchParams.set("langRestrict", sprog);
  const key = process.env.GOOGLE_BOOKS_KEY || "";
  if (key) url.searchParams.set("key", key);
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (r.status === 429 || r.status === 403) return { status: 429, data: null };
    if (!r.ok) return { status: r.status, data: null };
    return { status: 200, data: await r.json() };
  } catch {
    return { status: 504, data: null };
  }
}

function googleTilBog(item) {
  const i = item.volumeInfo || {};
  const ids = i.industryIdentifiers || [];
  const isbn13 = ids.find((x) => x.type === "ISBN_13")?.identifier;
  const isbn10 = ids.find((x) => x.type === "ISBN_10")?.identifier;
  return {
    id: item.id,
    kilde: "google",
    isbn: isbn13 || isbn10 || null,
    titel: paenTitel(String(i.title || "")),
    undertitel: i.subtitle || null,
    forfattere: (i.authors || []).map(navneForm),
    forlag: i.publisher || null,
    udgivet: i.publishedDate || null,
    sider: i.pageCount || null,
    sprog: i.language || null,
    beskrivelse: i.description || null,
    cover: i.imageLinks?.thumbnail?.replace("http:", "https:") || i.imageLinks?.smallThumbnail?.replace("http:", "https:") || null,
    volumeInfo: i,
  };
}

async function katalogIsbn(pool, isbn) {
  const { rows } = await pool.query(`select data from udgaver where isbn = $1`, [isbn]);
  return rows[0]?.data || null;
}

async function gemKatalog(pool, isbn, data, bekraeftet = false) {
  if (!isbn) return;
  await pool.query(
    `insert into udgaver (isbn, data, bekraeftet, opdateret) values ($1, $2::jsonb, $3, now())
     on conflict (isbn) do update set data = excluded.data, bekraeftet = udgaver.bekraeftet or excluded.bekraeftet, opdateret = now()`,
    [isbn, JSON.stringify(data), bekraeftet],
  );
}

function dbhForfattere(tags) {
  return (tags || [])
    .map((t) => String(t).replace(/^forfatter[_:]?/i, "").trim())
    .filter((t) => t && !/^(new|ny|bog|paperback|indbundet)$/i.test(t))
    .map(navneForm)
    .slice(0, 5);
}

const slug = (t) => t.toLowerCase().replace(/æ/g, "ae").replace(/ø/g, "oe").replace(/å/g, "aa")
  .normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function butikSoeg(q, max = 8) {
  const hent1 = (base, v) => fetch(
    `${base}/search/suggest.json?q=${encodeURIComponent(v)}&resources%5Btype%5D=product&resources%5Blimit%5D=${Math.min(max, 10)}`,
    { headers: UA, signal: AbortSignal.timeout(6000) },
  ).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const varianter = [...new Set([q, q.replace(/c(?=[aouAOU])/g, "k"), q.replace(/k(?=[aouAOU])/g, "c")])];
  const hent = async (base) => {
    const svar = await Promise.all(varianter.map((v) => hent1(base, v)));
    const set = new Set();
    return svar.flatMap((r) => r?.resources?.results?.products || [])
      .filter((p) => !set.has(String(p.id)) && set.add(String(p.id)));
  };
  try {
    const [dbh, bi] = await Promise.all([hent(DBH), hent("https://www.bog-ide.dk")]);
    const ok = passerPaa(q);
    const ud = [];
    for (const p of dbh) {
      const titel = paenTitel(String(p.title || "").replace(/\s+-\s+NEW LOOK$/i, "").trim());
      if (!titel) continue;
      const img = String(p.image || "").replace(/^\/\//, "https:").replace(/^http:/, "https:");
      const isbn = (img.match(/\/files\/(97[89]\d{10})[_.]/) || [])[1] || null;
      const forfattere = dbhForfattere(p.tags);
      if (!forfattere.length || !ok(`${titel} ${forfattere.join(" ")}`)) continue;
      ud.push({
        id: `dbh-${p.id}`, kilde: "Din Boghandel", isbn, titel, forfattere,
        cover: img ? `${img.split("?")[0]}?width=300` : null, sprog: "da",
      });
    }
    for (const p of bi) {
      const titel = String(p.title || "").trim();
      const h = String(p.handle || "");
      if (!titel || /-(lydbog|ebog|e-bog)-\d+$/.test(h)) continue;
      let forfattere = [];
      const t = slug(titel);
      const m = h.startsWith(`${t}-`)
        ? h.slice(t.length + 1).match(/^(.+?)-(paperback|indbundet|hardback|haeftet|hardcover|bog|board-book|spiralryg|kartonneret)(-.+)?-\d+$/)
        : null;
      if (m) forfattere = [m[1].split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ")];
      if (!ok(`${titel} ${forfattere.join(" ")}`)) continue;
      const img = String(p.image || p.featured_image?.url || "").replace(/^\/\//, "https:").replace(/^http:/, "https:");
      ud.push({
        id: `bi-${p.id}`, kilde: "Bog & idé", isbn: null, titel: paenTitel(titel), forfattere,
        cover: img ? `${img.split("?")[0]}?width=300` : null, sprog: "da",
      });
    }
    return ud.slice(0, max);
  } catch {
    return [];
  }
}

async function dinBoghandel(isbn) {
  try {
    const s = await fetch(
      `${DBH}/search/suggest.json?q=${isbn}&resources%5Btype%5D=product&resources%5Blimit%5D=3`,
      { headers: UA, signal: AbortSignal.timeout(6000) },
    );
    if (!s.ok) return null;
    const j = await s.json();
    const p = j?.resources?.results?.products?.[0];
    if (!p) return null;
    const handle = p.handle || (String(p.url || "").match(/\/products\/([^/?#]+)/) || [])[1];
    if (!handle) return null;
    const vare = await fetch(`${DBH}/products/${handle}.js`, { headers: UA, signal: AbortSignal.timeout(6000) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const titel = paenTitel(String(vare?.title || p.title || "").replace(/\s+-\s+NEW LOOK$/i, "").trim());
    if (!titel) return null;
    const img = String(vare?.featured_image || p.image || "").replace(/^\/\//, "https:").replace(/^http:/, "https:");
    const forfattere = dbhForfattere(vare?.tags || p.tags);
    return {
      isbn, titel, forfattere, forlag: null, sider: null, udgivet: null,
      cover: img ? `${img.split("?")[0]}?width=300` : null, kilde: "Din Boghandel",
    };
  } catch {
    return null;
  }
}

async function openLibraryCover(isbn) {
  try {
    const r = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const j = await r.json();
    const b = j[`ISBN:${isbn}`];
    return b?.cover?.large || b?.cover?.medium || null;
  } catch {
    return null;
  }
}

export async function bogopslag(pool, bruger, body) {
  const q = String(body.q || "").trim();
  const max = Math.min(20, Math.max(1, Number(body.max) || 8));
  const isbn = String(body.isbn || "").replace(/\D/g, "");
  const forslag = String(body.forslag || "").trim();
  const covers = body.covers;

  if (isbn && isbn.length >= 10) {
    if (body.kunButik) {
      const butik = await dinBoghandel(isbn);
      if (butik) {
        const kat = await katalogIsbn(pool, isbn);
        if (!kat) await gemKatalog(pool, isbn, butik, true);
      }
      return { ok: true, data: butik || null };
    }
    const kat = await katalogIsbn(pool, isbn);
    if (kat) return { ok: true, data: kat };
    const butik = await dinBoghandel(isbn);
    if (butik) {
      await gemKatalog(pool, isbn, butik, true);
      return { ok: true, data: butik };
    }
    const g = await google(`isbn:${isbn}`, 3);
    const item = g.data?.items?.[0];
    if (item) {
      const bog = googleTilBog(item);
      if (!bog.cover) bog.cover = await openLibraryCover(isbn);
      await gemKatalog(pool, isbn, bog, false);
      return { ok: true, data: bog };
    }
    return { ok: true, data: null };
  }

  if (covers && typeof covers === "object") {
    const titel = String(covers.titel || "").trim();
    const forfatter = String(covers.forfatter || "").trim();
    if (!titel) return { ok: true, covers: [] };
    const g = await google(`${titel} ${forfatter}`.trim(), 10, "da");
    const liste = (g.data?.items || []).map(googleTilBog).map((b) => b.cover).filter(Boolean);
    return { ok: true, covers: [...new Set(liste)].slice(0, 12) };
  }

  if (forslag) {
    const ok = passerPaa(forslag);
    const [g, butik, katRows] = await Promise.all([
      google(forslag, 10, "da"),
      butikSoeg(forslag, 8),
      pool.query(`select data from udgaver where data->>'titel' ilike $1 limit 8`, [`%${forslag.slice(0, 40)}%`]),
    ]);
    const hits = (g.data?.items || []).map(googleTilBog).filter((b) => ok(`${b.titel} ${(b.forfattere || []).join(" ")}`));
    const kat = katRows.rows.map((r) => r.data).filter((b) => ok(`${b.titel || ""} ${(b.forfattere || []).join(" ")}`));
    const set = new Map();
    for (const b of [...kat, ...butik, ...hits]) {
      const k = b.isbn || `${norm(b.titel)}|${norm((b.forfattere || [])[0] || "")}`;
      if (!set.has(k)) set.set(k, b);
    }
    return { ok: true, forslag: [...set.values()].slice(0, 12) };
  }

  if (q) {
    const [gDa, butik] = await Promise.all([google(q, max, "da"), butikSoeg(q, max)]);
    let items = gDa.data?.items || [];
    if (items.length < 3) {
      const g = await google(q, max);
      items = [...items, ...(g.data?.items || [])];
    }
    const ok = passerPaa(q);
    const liste = [
      ...butik,
      ...items.map(googleTilBog).filter((b) => ok(`${b.titel} ${(b.forfattere || []).join(" ")}`)),
    ];
    const set = new Map();
    for (const b of liste) {
      const k = b.isbn || b.id || `${norm(b.titel)}|${norm((b.forfattere || [])[0] || "")}`;
      if (!set.has(k)) set.set(k, b);
    }
    return { ok: true, items: [...set.values()].slice(0, max), bruger: bruger?.id || null };
  }

  if (body.ai || body.foto) {
    if (!process.env.ANTHROPIC_API_KEY) {
      return { ok: false, fejl: "AI er ikke sat op på serveren endnu." };
    }
    return { ok: false, fejl: "AI-opslag flyttes snart. Brug søgning eller ISBN indtil da." };
  }

  return { ok: false, fejl: "Mangler søgeord." };
}
