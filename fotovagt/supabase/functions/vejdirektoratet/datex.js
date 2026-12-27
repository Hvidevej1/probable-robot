// Læser Vejdirektoratets Datex II v3 (datasæt 1206) og finder de hændelser,
// fotograferne skal køre ud til: uheld, havarerede køretøjer, tabt gods og kø.
// Vind, vejarbejde og rene spor-beskeder bliver ikke til en opgave.
// Samme fil bruges af testen (node datex.test.mjs) og af Edge Function "vejdirektoratet".

const ENTITETER = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Datex-filen koder afkørselsnumre to gange (&amp;lt;36&amp;gt;). De fjernes fra teksten.
export function afkod(s) {
  let cur = String(s || "");
  for (let i = 0; i < 3; i++) {
    const næste = cur.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      const k = e.toLowerCase();
      if (ENTITETER[k] != null) return ENTITETER[k];
      if (e[0] === "#") {
        const cp = (e[1] === "x" ? parseInt(e.slice(2), 16) : +e.slice(1));
        return cp >= 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : m;
      }
      return m;
    });
    if (næste === cur) break;
    cur = næste;
  }
  return cur.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function felt(blok, tag) {
  const m = blok.match(new RegExp(`<(?:[\\w]+:)?${tag}\\b[^>]*>([^<]*)</(?:[\\w]+:)?${tag}>`, "i"));
  return m ? afkod(m[1]) : "";
}

function dansk(blok, tag) {
  const m = blok.match(new RegExp(`<(?:[\\w]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w]+:)?${tag}>`, "i"));
  if (!m) return "";
  const da = m[1].match(/<(?:[\w]+:)?value\b[^>]*\blang="da[^"]*"[^>]*>([\s\S]*?)<\/(?:[\w]+:)?value>/i)
    || m[1].match(/<(?:[\w]+:)?value\b[^>]*>([\s\S]*?)<\/(?:[\w]+:)?value>/i);
  return afkod(da ? da[1] : "");
}

// Det, der kan blive en fotoopgave. Rækkefølgen bruges kun, når en situation har flere poster.
const PRIMÆR = ["Accident", "VehicleObstruction", "GeneralObstruction", "AbnormalTraffic", "AnimalPresenceObstruction"];

const TITEL = [
  ["vehicleOnFire", "Køretøj i brand"],
  ["accidentInvolvingHazardousMaterials", "Uheld med farligt gods"],
  ["accidentInvolvingHeavyLorries", "Uheld med lastbil"],
  ["accidentInvolvingBuses", "Uheld med bus"],
  ["accidentInvolvingVehicleTransportingDangerousGoods", "Uheld med farligt gods"],
  ["brokenDownVehicle", "Havareret køretøj"],
  ["shedLoad", "Tabt gods"],
  ["objectOnTheRoad", "Genstand på vejen"],
  ["obstructionOnTheRoad", "Genstand på vejen"],
  ["accident", "Uheld"],
  ["stationaryTraffic", "Kø"],
  ["queuingTraffic", "Kø"],
  ["slowTraffic", "Kø"],
  ["animalsOnTheRoad", "Dyr på vejen"],
];

const iDK = (lat, lon) => lat > 54.4 && lat < 57.9 && lon > 7.8 && lon < 15.3;

function koordinater(blok) {
  const lats = [...blok.matchAll(/<(?:[\w]+:)?latitude>([^<]+)<\/(?:[\w]+:)?latitude>/gi)].map((m) => +m[1]);
  const lons = [...blok.matchAll(/<(?:[\w]+:)?longitude>([^<]+)<\/(?:[\w]+:)?longitude>/gi)].map((m) => +m[1]);
  for (let i = 0; i < Math.min(lats.length, lons.length); i++) {
    if (iDK(lats[i], lons[i])) return { lat: lats[i], lon: lons[i] };
  }
  return { lat: null, lon: null };
}

function vejNøgle(tekst) {
  const e = String(tekst || "").match(/\bE\s?(\d{1,3})\b/i);
  if (e) return "e" + e[1];
  const r = String(tekst || "").match(/\brute\s*(\d{1,3})\b/i);
  if (r) return "rute " + r[1];
  return "";
}

function kortTitel(hvad, vejNr, vejNavn) {
  const vej = [vejNr, vejNavn].filter(Boolean).join(" ");
  let titel = vej ? `${hvad} – ${vej}` : hvad;
  if (titel.length > 80) titel = titel.slice(0, 80).replace(/[\s,;:+\-–]+\S*$/, "") + " …";
  return titel;
}

function recordSlut(blok, nu) {
  const status = felt(blok, "validityStatus").toLowerCase();
  if (status === "suspended") return true;
  const slut = felt(blok, "overallEndTime");
  if (!slut) return false;
  const t = Date.parse(slut);
  return Number.isFinite(t) && t <= nu.getTime();
}

// Slutter filen med rodelementets eget slut-tag? Ellers er den klippet over undervejs.
function erHel(xml) {
  const uden = xml.replace(/<!--[\s\S]*?-->/g, "").trim();
  const rod = (uden.match(/<([A-Za-z_][\w:.-]*)/) || [])[1];
  return !!rod && new RegExp(`</${rod.replace(/[.]/g, "\\.")}\\s*>$`).test(uden);
}

// Gyldig Datex II-fil -> listen af hændelser. En fejlfil giver ok: false, så intet lukkes.
export function parseFil(xml, nu = new Date()) {
  const tekst = String(xml || "");
  if (!/SituationPublication/.test(tekst)) return { ok: false, fejl: "Ikke en Datex II SituationPublication" };
  if (!erHel(tekst)) return { ok: false, fejl: "Datex-filen er afkortet" };
  const situationer = [];
  const ids = [];
  for (const s of tekst.matchAll(/<(?:[\w]+:)?situation\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w]+:)?situation>/gi)) {
    ids.push(s[1]);
    const h = læsSituation(s[1], s[2], nu);
    if (h) situationer.push(h);
  }
  return { ok: true, situationer, ids };
}

function læsSituation(id, krop, nu) {
  const info = felt(krop, "informationStatus").toLowerCase();
  if (info && info !== "real") return null;
  const poster = [];
  for (const r of krop.matchAll(/<(?:[\w]+:)?situationRecord\b([^>]*)>([\s\S]*?)<\/(?:[\w]+:)?situationRecord>/gi)) {
    const type = (r[1].match(/xsi:type="(?:[\w]+:)?([^"]+)"/i) || [])[1] || "";
    if (!PRIMÆR.includes(type)) continue;
    const sandsynlighed = felt(r[2], "probabilityOfOccurrence").toLowerCase();
    if (sandsynlighed && sandsynlighed !== "certain" && sandsynlighed !== "probable") continue;
    poster.push({ type, blok: r[2], slut: recordSlut(r[2], nu) });
  }
  if (!poster.length) return null;
  const åbne = poster.filter((p) => !p.slut);
  const valgt = (åbne.length ? åbne : poster).slice().sort((a, b) => PRIMÆR.indexOf(a.type) - PRIMÆR.indexOf(b.type))[0];
  // Titlen kommer fra den vigtigste slags post. Ellers bliver et uheld med kø i samme melding til "Kø".
  const undertyper = (åbne.length ? åbne : poster).filter((p) => p.type === valgt.type).map((p) =>
    felt(p.blok, "accidentType") || felt(p.blok, "vehicleObstructionType")
    || felt(p.blok, "obstructionType") || felt(p.blok, "abnormalTrafficType")
    || felt(p.blok, "animalPresenceType"));
  const hvad = TITEL.find(([kode]) => undertyper.includes(kode))?.[1]
    || (valgt.type === "Accident" ? "Uheld" : valgt.type === "AbnormalTraffic" ? "Kø" : "Trafikhændelse");
  const vejNr = felt(valgt.blok, "roadNumber");
  const vejNavn = felt(valgt.blok, "roadName");
  const sted = dansk(valgt.blok, "locationDescription") || [vejNr, vejNavn].filter(Boolean).join(" ");
  const kommentarer = [...new Set(poster.map((p) => dansk(p.blok, "generalPublicComment")).filter(Boolean))];
  const pos = koordinater(valgt.blok);
  const alvorlig = hvad === "Køretøj i brand" || valgt.type === "Accident" || /farligt gods/.test(hvad);
  return {
    id,
    titel: kortTitel(hvad, vejNr, vejNavn),
    tekst: [...kommentarer, sted, "Kilde: Vejdirektoratet"].filter(Boolean).join("\n"),
    adresse: sted,
    kategori: "Trafik",
    prioritet: alvorlig ? 1 : 0,
    lat: pos.lat,
    lon: pos.lon,
    cirka: false,
    gade: vejNavn.toLowerCase(),
    vej: vejNøgle(`${vejNr} ${vejNavn} ${sted}`),
    kommentar: kommentarer[0] || "",
    alvorlig,
    slut: åbne.length === 0,
  };
}

export function afstandKm(a, b) {
  if (a?.lat == null || b?.lat == null || a?.lon == null || b?.lon == null) return null;
  return Math.hypot((a.lat - b.lat) * 111, (a.lon - b.lon) * 111 * Math.cos((b.lat * Math.PI) / 180));
}

// Statsvej / Storebælt: E-veje, ruter og motorveje. Kommunale veje lukkes ikke via Datex.
export function erStatsvej(h) {
  const t = `${h?.titel || ""} ${h?.adresse || ""} ${h?.tekst || ""}`;
  // "motorvej" må ikke ramme et vejnavn som Motorvejsvej.
  return /\bE\s?\d{1,3}\b|\brute\s*\d{1,3}\b|motorvej(?!svej)|\bstorebælt|\bstorebaelt|\bmtv\b/i.test(t);
}

// Tom fil, intet gemt grundlag, eller under halvdelen af sidste kørsel, må ikke lukke noget.
export function maaLukke(antal, sidstAntal) {
  if (!antal) return false;
  if (sidstAntal == null) return false;
  if (antal < sidstAntal / 2) return false;
  return true;
}

// Så længe skal et lavt antal holde, før det bliver det nye grundlag, og der må lukkes igen.
export const FALD_VENT_MS = 30 * 60e3;
// Nedre grænse: er under en tiendedel tilbage af en stor fil, er den næsten sikkert afkortet.
export const STORT_FALD_VENT_MS = 6 * 3600e3;
const STOR_FIL = 20;

// Må denne kørsel lukke noget, og hvad skal gemmes til næste gang?
// Under halvdelen af grundlaget: luk ikke, behold grundlaget, og husk hvornår faldet begyndte.
// En tom fil eller et normalt antal nulstiller uret, så faldet skal være sammenhængende.
// iFilen er alle meldinger, også dem vi ikke bruger (fx vind). Er der meldinger, men ingen uheld,
// er filen ikke tom: det sidste uheld kan være væk, og så gælder samme ventetid som ved andre fald.
export function vurderAntal(antal, grundlag, lavtSiden, nu = Date.now(), iFilen = antal) {
  if (!iFilen || (!antal && !grundlag)) return { luk: false, grundlag: grundlag ?? null, lavtSiden: null };
  if (grundlag == null) return { luk: false, grundlag: antal, lavtSiden: null };
  if (maaLukke(antal, grundlag)) return { luk: true, grundlag: antal, lavtSiden: null };
  const start = lavtSiden ? new Date(lavtSiden).getTime() : NaN;
  if (!Number.isFinite(start) || start > nu) return { luk: false, grundlag, lavtSiden: new Date(nu).toISOString() };
  const vent = grundlag >= STOR_FIL && antal < grundlag / 10 ? STORT_FALD_VENT_MS : FALD_VENT_MS;
  if (nu - start >= vent) return { luk: true, grundlag: antal, lavtSiden: null };
  return { luk: false, grundlag, lavtSiden };
}

// Er hændelsen dækket af mindst én åben post i den gyldige Datex-fil?
export function dækketAfDatex(h, situationer) {
  for (const s of situationer || []) {
    if (s.slut) continue;
    const m = findEksisterende(s, [h]);
    if (m && m.id === h.id) return true;
  }
  return false;
}

// Et usikkert match må ikke lukke hændelsen. Tæt på, eller samme vej uden koordinater, tæller som stadig meldt.
export function muligDatex(h, situationer) {
  if (dækketAfDatex(h, situationer)) return true;
  for (const s of situationer || []) {
    if (s.slut) continue;
    const d = afstandKm(s, h);
    if (d != null && d < 2) return true;
    const sammeVej = !!(s.vej && vejNøgle(`${h.titel} ${h.adresse} ${h.tekst}`) === s.vej);
    if (d == null && sammeVej) return true;
  }
  return false;
}

function tekstHarVej(h, vejNavn) {
  if (!vejNavn || vejNavn.length < 6) return false;
  return `${h.titel || ""} ${h.adresse || ""} ${h.tekst || ""}`.toLowerCase().includes(vejNavn.toLowerCase());
}

// Er det noget alvorligt (uheld eller køretøj i brand)? Datex-meldinger ved det selv fra posttypen.
// I titler fra Datex tæller kun delen før " – ", så et vejnavn ikke ligner en brand.
const ULYKKE = /uheld|ulykke|fastklemt|frigørelse|kollision|sammenstød|påkør|væltet|(?<!\p{L})fuh|brand(?:en|e)?(?!\p{L})/iu;
const hvadSker = (h) => String(h.titel || "").split(/\s–\s/)[0].trim();
const erUlykke = (h) => ULYKKE.test(hvadSker(h));
const erAlvorlig = (s) => s.alvorlig ?? erUlykke(s);

const KØRETØJ = /(?<!\p{L})(?!mobil|barnevogn|indkøbsvogn|klapvogn)(?:\p{L}*bil(?:en|er|erne|brand|uheld)?|\p{L}*vogn(?:en|e|brand|uheld)?|vogntog\p{L}*|køretøj\p{L}*|motorcykel\p{L}*|mc|knallert\p{L}*|scooter\p{L}*|\p{L}*camper\p{L}*|traktor\p{L}*|trailer\p{L}*|\p{L}*bus(?:sen|ser|brand|uheld)?|færdsel\p{L}*|trafik\p{L}*|fuh|fastklemt\p{L}*|frigørelse)(?!\p{L})/iu;
// Hele ord, så Aarhus, Nygård, husbil og skolebus ikke tæller som en bygning.
const IKKE_TRAFIK = /(?<!\p{L})(?:bygn\p{L}*|villa\p{L}*|\p{L}*hus(?:et|brand)|(?:række|sommer|parcel|kolonihave|bolig|plejehjem)?hus|lejlighed\p{L}*|etage\p{L}*|lade(?:n|brand)?|gård(?:en|brand)?|stald\p{L}*|skur\p{L}*|garage\p{L}*|carport\p{L}*|industri\p{L}*|butik\p{L}*|skole(?:n|brand)?|\p{L}*værksted\p{L}*|institution\p{L}*|kælder\p{L}*|tagbrand|skorsten\p{L}*|natur\p{L}*|mark(?:en|brand)?|skov\p{L}*|hede\p{L}*|container\p{L}*|skrald(?:e|ebrand)?|aba|automatisk|brandalarm|eftersyn)(?!\p{L})/iu;

// Kan hændelsen være det samme, som Datex melder? Brand og redning kun ved et uheld eller et køretøj i brand.
function kanVæreTrafik(h, ny) {
  if (!h.kategori || h.kategori === "Trafik" || h.kategori === ny.kategori) return true;
  const titel = h.titel || "";
  if (!erAlvorlig(ny) || IKKE_TRAFIK.test(titel)) return false;
  return KØRETØJ.test(titel) || (h.kategori === "Brand" && /i brand/i.test(hvadSker(ny)));
}

// Er en kø eller et havari blevet til et uheld? Kun titler, Datex selv bruger, så kontorets egne titler bliver stående.
const MINDRE = /^(?:kø|havareret køretøj|tabt gods|genstand på vejen|dyr på vejen|trafikhændelse)$/i;
export function blevAlvorligere(ny, h) {
  return ny.titel !== h.titel && MINDRE.test(hvadSker(h)) && erAlvorlig(ny);
}

// Må Datex lukke hændelsen? Sine egne altid. Andres kun, når det er trafik, som ingen har taget.
// Så kan en forkert kobling højst skjule en dublet. Den kan ikke lukke en brand eller tage en opgave fra en fotograf.
export function datexMaaLukke(h) {
  return h.kilde === "Vejdirektoratet" || (h.status === "ny" && h.kategori === "Trafik");
}

// Find en hændelse, Pushover allerede har oprettet, så den samme ulykke ikke kommer to gange.
// { flertydig: true }: to lige gode kandidater. Så oprettes ingen ny, og ingen lukkes ved en fejl.
// { følge: true }: en kø eller et havari ved et uheld. Den får ikke sin egen hændelse og kobles ikke til uheldet.
export function findEksisterende(ny, aktive) {
  const kandidater = [];
  let følge = false;
  for (const h of aktive || []) {
    if (!["ny", "taget", "ankommet"].includes(h.status)) continue;
    const d = afstandKm(ny, h);
    const sammeVej = !!(ny.vej && vejNøgle(`${h.titel} ${h.adresse} ${h.tekst}`) === ny.vej);
    const nær = d != null ? d < 0.4 || (sammeVej && d < 2) : sammeVej && tekstHarVej(h, ny.gade);
    if (!nær || !kanVæreTrafik(h, ny)) continue;
    if (erUlykke(h) && !erAlvorlig(ny)) { følge = true; continue; }
    kandidater.push({ h, d: d ?? 1.9 });
  }
  kandidater.sort((a, b) => a.d - b.d);
  if (!kandidater.length) return følge ? { følge: true } : null;
  if (kandidater.length > 1 && kandidater[1].d - kandidater[0].d < 0.4) return { flertydig: true };
  return kandidater[0].h;
}
