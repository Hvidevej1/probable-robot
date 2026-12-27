// Adfærdstest: kører den rigtige index.ts mod en falsk database og et falsk Datex-feed.
// Kør: node adfaerd.test.mjs (Node 22.18 eller nyere). Ingen netværk og ingen rigtige data.
import { registerHooks } from "node:module";

registerHooks({
  resolve(spec, ctx, next) {
    if (!spec.startsWith("npm:@supabase/supabase-js")) return next(spec, ctx);
    return { url: "data:text/javascript,export const createClient = () => globalThis.falskDb;", shortCircuit: true };
  },
});

let ur = Date.parse("2026-12-20T10:00:00Z");
const RigtigDate = Date;
globalThis.Date = class extends RigtigDate {
  constructor(...a) { super(...(a.length ? a : [ur])); }
  static now() { return ur; }
};

let tabeller;
let manglerKolonner = [];
let førKald = null; // lader en test ændre data lige før et kald, som når to ting sker samtidig
class Forespørgsel {
  constructor(navn) { this.navn = navn; this.filtre = []; this.art = "select"; }
  select(kol) {
    if (this.art === "select") this.kol = kol;
    this.vis = true;
    return this;
  }
  update(v) { this.art = "update"; this.værdi = v; return this; }
  insert(v) { this.art = "insert"; this.værdi = v; return this; }
  upsert(v) { this.art = "upsert"; this.værdi = v; return this; }
  eq(k, v) { this.filtre.push((r) => r[k] === v); return this; }
  is(k, v) { this.filtre.push((r) => (r[k] ?? null) === v); return this; }
  in(k, v) { this.filtre.push((r) => v.includes(r[k])); return this; }
  gt(k, v) { this.filtre.push((r) => r[k] > v); return this; }
  not(k, op, v) { this.filtre.push((r) => (r[k] ?? null) !== v); return this; }
  order(k, o) { this.sorter = [k, o?.ascending === false ? -1 : 1]; return this; }
  limit(n) { this.til = n; return this; }
  range(a, b) { this.fra = a; this.til = b + 1; return this; }
  maybeSingle() { this.én = true; return this; }
  single() { this.én = true; return this; }
  udfør() {
    if (førKald) førKald(this);
    const t = tabeller[this.navn];
    const ukendt = manglerKolonner.find((k) => (this.kol || "").includes(k) || (this.værdi && k in this.værdi));
    if (this.navn === "vd_status" && ukendt) return { data: null, error: { code: "42703", message: `column vd_status.${ukendt} does not exist` } };
    let rækker;
    if (this.art === "insert") {
      rækker = [{ id: `${this.navn}-${t.length + 1}`, oprettet: new Date().toISOString(), tid: new Date().toISOString(), status: "ny", nr: t.length, ...this.værdi }];
      t.push(...rækker);
    } else if (this.art === "upsert") {
      const nøgle = this.navn === "vd_uheld" ? "situation_id" : "id";
      const findes = t.find((r) => r[nøgle] === this.værdi[nøgle]);
      if (findes) Object.assign(findes, this.værdi); else t.push({ ...this.værdi });
      rækker = [];
    } else {
      rækker = t.filter((r) => this.filtre.every((f) => f(r)));
      if (this.art === "update") rækker.forEach((r) => Object.assign(r, this.værdi));
    }
    if (this.sorter) {
      const [k, retning] = this.sorter;
      rækker = [...rækker].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : a.nr - b.nr) * retning);
    }
    rækker = rækker.slice(this.fra ?? 0, this.til).map((r) => ({ ...r }));
    return { data: this.én ? rækker[0] ?? null : rækker, error: null };
  }
  then(ok, fejl) { return Promise.resolve().then(() => this.udfør()).then(ok, fejl); }
}
globalThis.falskDb = { from: (navn) => new Forespørgsel(navn) };

let handler;
globalThis.Deno = {
  env: { get: (k) => ({ SUPABASE_URL: "http://falsk", SUPABASE_SERVICE_ROLE_KEY: "falsk", FOTOVAGT_SECRET: "test", VD_CLIENT_ID: "a", VD_CLIENT_SECRET: "b", VD_TENANT_ID: "c" })[k] },
  serve: (h) => { handler = h; },
};

let iFilen = [];
let klip = 1; // hvor stor en del af filen, der når frem
let vind = false; // en melding, vi ikke bruger
const VIND = `<sit:situation id="vind"><sit:situationRecord xsi:type="sit:PoorEnvironmentConditions" id="vind.1"></sit:situationRecord></sit:situation>`;
const situation = (id, n, kø) => `<sit:situation id="${id}"><sit:headerInformation><com:informationStatus>real</com:informationStatus></sit:headerInformation>
  <sit:situationRecord xsi:type="sit:${kø ? "AbnormalTraffic" : "Accident"}" id="${id}.1"><sit:probabilityOfOccurrence>certain</sit:probabilityOfOccurrence>
  ${kø ? "<sit:abnormalTrafficType>queuingTraffic</sit:abnormalTrafficType>" : "<sit:accidentType>accident</sit:accidentType>"}
  <loc:roadInformation><loc:roadNumber>E${n}</loc:roadNumber><loc:roadName>Testvejen ${n}</loc:roadName></loc:roadInformation>
  <loc:coordinatesForDisplay><loc:latitude>${(54.6 + n * 0.03).toFixed(3)}</loc:latitude><loc:longitude>10.5</loc:longitude></loc:coordinatesForDisplay>
  </sit:situationRecord></sit:situation>`;
globalThis.fetch = async (url) => {
  if (String(url).includes("oauth2")) return new Response(JSON.stringify({ access_token: "x", expires_in: 1e9 }));
  if (iFilen === "nede") return new Response("", { status: 503 });
  const xml = `<?xml version="1.0"?><d2:payload xsi:type="sit:SituationPublication">${iFilen.map(([id, n, kø]) => situation(id, n, kø)).join("")}${vind ? VIND : ""}</d2:payload>`;
  return new Response(xml.slice(0, Math.ceil(xml.length * klip)));
};

await import("./index.ts");

let fejl = 0;
const tjek = (navn, ok) => { if (ok) console.log("ok", navn); else { fejl++; console.error("FEJL:", navn); } };
async function kør(minutter = 1) {
  let svar;
  for (let i = 0; i < minutter; i++) {
    ur += 60e3;
    const r = await handler(new Request("http://x", { method: "POST", headers: { "x-fotovagt-secret": "test" }, body: JSON.stringify({ hent: true }) }));
    svar = await r.json();
  }
  return svar;
}
const nulstil = () => {
  tabeller = { haendelser: [], profiles: [], vd_uheld: [], vd_status: [{ id: 1, sidst_ok: null, sidst_antal: null, lavt_siden: null }], logbog: [] };
  manglerKolonner = [];
};
const fil = (n) => Array.from({ length: n }, (_, i) => [`s${i}`, i + 1]);
const tag = (h, foto) => {
  Object.assign(h, { status: "taget", taget_af: foto, taget_tid: new Date().toISOString() });
  tabeller.profiles.push({ id: foto, haendelse_id: h.id, status: "optaget" });
};
const åbne = () => tabeller.haendelser.filter((h) => h.status !== "afsluttet").length;

// 1. To situationer på samme hændelse.
nulstil();
iFilen = [["A", 5], ["C", 9], ["D", 14]];
await kør();
const h = tabeller.haendelser.find((x) => x.ekstern_id === "vd:A");
iFilen = [["A", 5], ["B", 5], ["C", 9], ["D", 14]];
await kør();
tjek("B knyttes til samme hændelse som A", tabeller.vd_uheld.find((r) => r.situation_id === "B")?.haendelse_id === h.id && tabeller.haendelser.length === 3);
tag(h, "f1");
iFilen = [["B", 5], ["C", 9], ["D", 14]];
await kør(3);
tjek("A forsvinder: hændelsen bliver åben hos fotografen", h.status === "taget" && h.taget_af === "f1" && tabeller.profiles[0].haendelse_id === h.id);
tjek("A forsvinder: kun A's kobling lukkes", !!tabeller.vd_uheld.find((r) => r.situation_id === "A").lukket_tid && !tabeller.vd_uheld.find((r) => r.situation_id === "B").lukket_tid);
iFilen = [["C", 9], ["D", 14]];
await kør();
tjek("B forsvinder også: hændelsen lukkes, og fotografen er ledig", h.status === "afsluttet" && tabeller.profiles[0].haendelse_id === null);
iFilen = [["B", 5], ["C", 9], ["D", 14]];
await kør();
tjek("B kommer igen: hændelsen genåbnes", h.status === "ny" && h.taget_af === null);

// 2. Afkortet fil i 10 minutter og derefter en normal fil.
nulstil();
iFilen = fil(40);
await kør(2);
tag(tabeller.haendelser[30], "f1");
const før = JSON.stringify(tabeller.haendelser);
iFilen = fil(5);
await kør(10);
tjek("afkortet fil i 10 minutter lukker intet", JSON.stringify(tabeller.haendelser) === før && tabeller.vd_status[0].sidst_antal === 40);
iFilen = fil(40);
await kør();
tjek("normal fil bagefter ændrer intet og nulstiller uret", JSON.stringify(tabeller.haendelser) === før && tabeller.profiles[0].haendelse_id && tabeller.vd_status[0].lavt_siden === null);

// 3. Et ægte fald lukker efter 30 minutter, men et hul i driften tæller ikke med.
iFilen = fil(15);
await kør(29);
tjek("fald i 29 minutter lukker intet", åbne() === 40);
await kør(2);
tjek("fald i 30 minutter lukker de forsvundne", åbne() === 15 && tabeller.vd_status[0].sidst_antal === 15);
nulstil();
iFilen = fil(40);
await kør(2);
iFilen = fil(15);
await kør(5);
iFilen = "nede";
await kør(60);
iFilen = fil(15);
await kør(2);
tjek("feed nede i en time tæller ikke som et vedvarende fald", åbne() === 40);

// 4. Næsten alt væk: 6 timer.
nulstil();
iFilen = fil(40);
await kør(2);
iFilen = fil(1);
await kør(120);
tjek("1 af 40 lukker intet i 2 timer", åbne() === 40);

// 5. Databasen mangler de nye kolonner.
nulstil();
manglerKolonner = ["lavt_siden"];
iFilen = fil(10);
await kør(2);
iFilen = fil(8);
await kør();
tjek("uden lavt_siden virker almindelig lukning", åbne() === 8);
iFilen = fil(2);
await kør(60);
tjek("uden lavt_siden lukkes intet efter et fald", åbne() === 8);
manglerKolonner = ["lavt_siden", "sidst_antal"];
iFilen = fil(7);
const svar = await kør();
tjek("uden sidst_antal lukkes intet, men kørslen lykkes", svar.ok === true && svar.luk_sprunget === true && åbne() === 8);

// 6. Kontoret genåbner en hændelse, Datex har lukket.
nulstil();
iFilen = fil(10);
await kør(25);
iFilen = fil(9);
await kør();
const genåbnet = tabeller.haendelser[9];
tjek("Datex lukker den forsvundne", genåbnet.status === "afsluttet");
Object.assign(genåbnet, { status: "ny", afsluttet_tid: null, taget_af: null });
tabeller.logbog.push({ haendelse_id: genåbnet.id, handling: "genåbnede hændelsen", tid: new Date().toISOString(), nr: 999 });
await kør(30);
tjek("kontorets genåbning står ved magt", genåbnet.status === "ny");
iFilen = fil(10);
await kør();
iFilen = fil(9);
await kør();
tjek("kommer meldingen igen og forsvinder, lukkes hændelsen", genåbnet.status === "afsluttet");

// 7. Det sidste uheld forsvinder, men filen har stadig andre meldinger.
nulstil();
vind = true;
iFilen = fil(1);
await kør(2);
const sidste = tabeller.haendelser[0];
tag(sidste, "f1");
iFilen = [];
await kør(29);
tjek("sidste uheld væk i 29 minutter lukker intet", sidste.status === "taget");
await kør(3);
tjek("sidste uheld væk i 30 minutter lukkes, og fotografen er ledig", sidste.status === "afsluttet" && tabeller.profiles[0].haendelse_id === null);
iFilen = fil(3);
await kør(2);
tjek("nye uheld bagefter oprettes og bliver åbne", åbne() === 3);
nulstil();
vind = false;
iFilen = fil(1);
await kør(2);
iFilen = [];
await kør(120);
tjek("en helt tom fil lukker stadig intet", åbne() === 1);

// 8. En fotograf må ikke miste en opgave, der lige er taget.
nulstil();
iFilen = fil(3);
await kør(2);
const lige = tabeller.haendelser[0];
tabeller.profiles.push({ id: "f1", haendelse_id: null, status: "ledig" });
Object.assign(lige, { status: "taget", taget_af: "f1", taget_tid: new Date().toISOString() });
await kør();
tjek("nyt job uden profil endnu bliver stående som taget", lige.status === "taget" && lige.taget_af === "f1");
await kør(2);
tjek("mangler profilen stadig efter 2 minutter, bliver jobbet ledigt", lige.status === "ny" && lige.taget_af === null);

nulstil();
await kør(2);
const givet = tabeller.haendelser[0];
tabeller.profiles.push({ id: "gammel", haendelse_id: givet.id, status: "optaget" }, { id: "ny", haendelse_id: givet.id, status: "optaget" });
Object.assign(givet, { status: "taget", taget_af: "ny", taget_tid: new Date(ur - 600e3).toISOString() });
await kør();
tjek("to fotografer på samme hændelse (sammenlagt) beholder den begge", tabeller.profiles[0].haendelse_id === givet.id && givet.status === "taget" && givet.taget_af === "ny");

nulstil();
await kør(2);
const kamp = tabeller.haendelser[0];
const foto = { id: "f1", haendelse_id: kamp.id, status: "optaget" };
tabeller.profiles.push(foto);
let frigivelser = 0;
const tagIgen = () => Object.assign(kamp, { status: "taget", taget_af: "f1", taget_tid: new Date().toISOString() });
førKald = (q) => {
  if (q.navn === "profiles" && q.art === "update" && q.værdi.haendelse_id === null) {
    frigivelser++;
    tagIgen(); // fotografen tager jobbet, mens profilen ryddes
  } else if (q.navn === "profiles" && q.art === "update" && frigivelser === 1) {
    Object.assign(kamp, { status: "ny", taget_af: null, taget_tid: null }); // og slipper det lige igen
  }
};
await kør();
førKald = null;
tjek("tager fotografen jobbet under anden frigørelse, beholder profilen det", frigivelser === 2 && kamp.taget_af === "f1" && foto.haendelse_id === kamp.id);

// 9. En brand ved vejen må ikke kobles til et havari.
nulstil();
const brand = { id: "brand", nr: 0, status: "taget", taget_af: "f1", taget_tid: new Date(ur).toISOString(), oprettet: new Date(ur).toISOString(), kategori: "Brand", titel: "Bygningsbrand", adresse: "Testvej 9", tekst: "Ved E9", lat: 54.6 + 9 * 0.03 + 0.003, lon: 10.5 };
tabeller.haendelser.push(brand);
tabeller.profiles.push({ id: "f1", haendelse_id: "brand", status: "optaget" });
iFilen = [["H", 9], ["C", 5], ["D", 14]];
await kør(2);
tjek("havari ved en brand får sin egen hændelse", tabeller.vd_uheld.find((r) => r.situation_id === "H").haendelse_id !== "brand");
iFilen = [["C", 5], ["D", 14]];
await kør(2);
tjek("branden og fotografen er urørt, når havariet forsvinder", brand.status === "taget" && tabeller.profiles[0].haendelse_id === "brand");
nulstil();
tabeller.haendelser.push({ ...brand, id: "bilbrand", status: "ny", taget_af: null, titel: "Brand i bil" });
iFilen = [["H", 9]];
await kør();
tjek("en bilbrand kobles stadig til meldingen", tabeller.vd_uheld[0].haendelse_id === "bilbrand" && tabeller.haendelser.length === 1);

// Et uheld fra Pushover: en kø må ikke kobles til det, og Datex må ikke lukke det, når det er taget.
nulstil();
const uheld = { ...brand, id: "uheld", kategori: "Trafik", titel: "Trafikuheld med fastklemte", status: "ankommet" };
tabeller.haendelser.push(uheld);
tabeller.profiles.push({ id: "f1", haendelse_id: "uheld", status: "ankommet" });
iFilen = [["K", 9, true], ["C", 5], ["D", 14]];
await kør(2);
tjek("kø ved et uheld får ingen hændelse", tabeller.vd_uheld.find((r) => r.situation_id === "K").haendelse_id === null && tabeller.haendelser.length === 3);
iFilen = [["U", 9], ["C", 5], ["D", 14]];
await kør(2);
tjek("uheldet selv kobles til Pushover-hændelsen", tabeller.vd_uheld.find((r) => r.situation_id === "U").haendelse_id === "uheld");
iFilen = [["C", 5], ["D", 14]];
await kør(30);
tjek("taget uheld fra Pushover bliver hos fotografen, og koblingen lukkes", uheld.status === "ankommet" && tabeller.profiles[0].haendelse_id === "uheld" && !!tabeller.vd_uheld.find((r) => r.situation_id === "U").lukket_tid);

// En kø bliver til et uheld.
for (const [navn, id] of [["samme melding", "K"], ["ny melding samme sted", "U"]]) {
  nulstil();
  iFilen = [["K", 9, true], ["C", 5]];
  await kør();
  const kø = tabeller.haendelser.find((x) => x.ekstern_id === "vd:K");
  const køFørst = /^Kø/.test(kø.titel) && kø.prioritet === 0;
  iFilen = id === "K" ? [["K", 9], ["C", 5]] : [["K", 9, true], ["U", 9], ["C", 5]];
  await kør(2);
  tjek(`kø bliver til uheld (${navn}): titel, prioritet og push`, køFørst && /^Uheld/.test(kø.titel) && kø.prioritet === 1 && !!kø.opgraderet && tabeller.haendelser.length === 2);
  tjek(`kun én opgradering (${navn})`, tabeller.logbog.filter((l) => /^opgraderet/.test(l.handling)).length === 1);
}

// Køen ligger der stadig, når uheldet er afsluttet, og bliver senere selv til et uheld.
nulstil();
tabeller.haendelser.push({ ...uheld, status: "ny", taget_af: null });
iFilen = [["K", 9, true], ["C", 5]];
await kør(2);
tabeller.haendelser[0].status = "afsluttet";
await kør(2);
tjek("køen bliver ikke til en ny hændelse, når uheldet afsluttes", tabeller.haendelser.length === 2);
iFilen = [["K", 9], ["C", 5]];
await kør(3);
tjek("bliver køen til et uheld, oprettes det én gang", tabeller.haendelser.filter((x) => /^Uheld/.test(x.titel) && x.status === "ny").length === 2);

// En kø er lukket automatisk efter 90 minutter og bliver så til et uheld.
nulstil();
iFilen = [["K", 9, true], ["C", 5]];
await kør(2);
const gammelKø = tabeller.haendelser.find((x) => x.ekstern_id === "vd:K");
gammelKø.status = "afsluttet";
tabeller.logbog.push({ haendelse_id: gammelKø.id, handling: "lukket automatisk", tid: new Date().toISOString(), nr: 999 });
await kør(2);
tjek("en automatisk lukket kø forbliver lukket", gammelKø.status === "afsluttet" && tabeller.haendelser.length === 2);
iFilen = [["K", 9], ["C", 5]];
await kør(3);
tjek("et uheld efter en lukket kø bliver én ny hændelse", tabeller.haendelser.length === 3 && tabeller.haendelser[2].ekstern_id === "vd:K:uheld" && /^Uheld/.test(tabeller.haendelser[2].titel));

// 10. En fil, der er klippet over, afvises helt.
nulstil();
iFilen = fil(40);
await kør(2);
klip = 0.6;
const klippet = await kør(60);
tjek("en klippet fil lukker intet, heller ikke efter en time", klippet.ok === false && åbne() === 40);
klip = 1;

// 11. Fejl i databasen.
nulstil();
iFilen = fil(3);
førKald = (q) => { if (q.navn === "profiles") throw new Error("prøvefejl"); };
const udenOprydning = await kør();
førKald = null;
tjek("fejler oprydningen, oprettes nye hændelser stadig", udenOprydning.ok === false && åbne() === 3);
nulstil();
iFilen = fil(3);
førKald = (q) => { if (q.art === "insert" && q.værdi.ekstern_id === "vd:s0") throw new Error("prøvefejl"); };
const delvis = await kør();
tjek("én melding, der fejler, stopper ikke de andre", delvis.ok === false && åbne() === 2);
førKald = null;
await kør();
tjek("den fejlede melding oprettes ved næste kørsel", åbne() === 3);
nulstil();
vind = true;
iFilen = fil(1);
await kør(2);
iFilen = [];
førKald = (q) => { if (q.navn === "haendelser" && q.art === "update" && q.værdi.status === "afsluttet") throw new Error("prøvefejl"); };
await kør(40);
tjek("fejler lukningen, står hændelsen stadig åben", åbne() === 1);
førKald = null;
await kør(2);
tjek("lukningen af det sidste uheld prøves igen", åbne() === 0);
vind = false;

nulstil();
iFilen = [["A", 5], ["C", 9]];
await kør(2);
iFilen = [["A2", 5], ["C", 9]];
førKald = (q) => { if (q.navn === "vd_uheld" && q.art === "upsert") throw new Error("prøvefejl"); };
await kør();
førKald = null;
tjek("kan den nye melding ikke gemmes, lukkes hændelsen ikke", tabeller.haendelser[0].status === "ny");
await kør(2);
tjek("næste kørsel kobler den nye melding til samme hændelse", tabeller.haendelser[0].status === "ny" && tabeller.haendelser.length === 2);

console.log(fejl ? `\n${fejl} fejl` : "\nAdfærd OK");
process.exit(fejl ? 1 : 0);
