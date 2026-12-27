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
    if (m && !m.flertydig && m.id === h.id) return true;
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

// En Datex-melding må kun kobles til trafik. Ellers kan en bygningsbrand ved vejen blive lukket sammen med et havari.
// Brand og redning tæller med, når titlen selv handler om et køretøj eller et færdselsuheld,
// eller når Datex melder et køretøj i brand, og branden ikke er i en bygning.
const KØRETØJ = /(?<!\p{L})(?:\p{L}*bil(?:en|er|erne|brand|uheld)?|\p{L}*vogn(?:en|e|brand|uheld)?|vogntog\p{L}*|køretøj\p{L}*|motorcykel\p{L}*|mc|knallert\p{L}*|scooter\p{L}*|\p{L}*camper\p{L}*|traktor\p{L}*|trailer\p{L}*|\p{L}*bus(?:sen|ser|brand|uheld)?|færdsel\p{L}*|trafik\p{L}*|fuh)(?!\p{L})/iu;
const BYGNING = /byg(?:ning|n)|hus|villa|lejlighed|etage|lade|gård|stald|skur|garage|carport|industri|butik|skole|værksted|institution|kælder|tag(?:brand|et)/i;
function kanVæreTrafik(h, ny) {
  const titel = h.titel || "";
  if (!h.kategori || h.kategori === "Trafik" || h.kategori === ny.kategori) return true;
  if (BYGNING.test(titel)) return false; // også "Bygn.brand-Garage med bil"
  return KØRETØJ.test(titel) || (h.kategori === "Brand" && /^Køretøj i brand/.test(ny.titel || ""));
}

// Hvad der er sket, uden stedet. Titlerne er "Kø – 30 Brandevej", og et vejnavn må ikke ligne en brand.
const hvadSker = (h) => String(h.titel || "").split(/\s[–-]\s/)[0];
const ULYKKE = /uheld|ulykke|fastklemt|kollision|påkør|brand(?!e)|væltet|fuh/i;

// En kø eller et havari ved et uheld er ikke selve uheldet. Kobles de, lukkes uheldet, når køen er væk.
function kunFølgeAf(ny, h) {
  return ULYKKE.test(hvadSker(h)) && !ULYKKE.test(hvadSker(ny));
}

// Er en kø eller et havari blevet til et uheld? Kun titler, Datex selv bruger, så kontorets egne titler bliver stående.
const MINDRE = /^(?:kø|havareret køretøj|tabt gods|genstand på vejen|dyr på vejen|trafikhændelse)$/i;
export function blevAlvorligere(ny, h) {
  return ny.titel !== h.titel && MINDRE.test(hvadSker(h).trim()) && ULYKKE.test(hvadSker(ny));
}

// Find en hændelse, Pushover allerede har oprettet, så den samme ulykke ikke kommer to gange.
// To lige gode kandidater, eller en kø ved et uheld, giver { flertydig: true }: så oprettes ingen ny, og ingen lukkes ved en fejl.
export function findEksisterende(ny, aktive) {
  const kandidater = [];
  for (const h of aktive || []) {
    if (!["ny", "taget", "ankommet"].includes(h.status)) continue;
    if (!kanVæreTrafik(h, ny)) continue;
    const d = afstandKm(ny, h);
    const sammeVej = !!(ny.vej && vejNøgle(`${h.titel} ${h.adresse} ${h.tekst}`) === ny.vej);
    if (d != null && sammeVej && d < 2) kandidater.push({ h, d });
    else if (d != null && d < 0.4) kandidater.push({ h, d });
    else if (d == null && sammeVej && tekstHarVej(h, ny.gade)) kandidater.push({ h, d: 1.9 });
  }
  // En følge af et uheld må ikke kobles til det, men skal heller ikke have sin egen hændelse.
  if (kandidater.some((k) => kunFølgeAf(ny, k.h))) return { flertydig: true };
  kandidater.sort((a, b) => a.d - b.d);
  if (!kandidater.length) return null;
  if (kandidater.length > 1 && kandidater[1].d - kandidater[0].d < 0.4) return { flertydig: true };
  return kandidater[0].h;
}
