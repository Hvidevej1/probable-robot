// Tester Datex-læseren. Kør: node datex.test.mjs
// Bruger kun den anonymiserede fil i testdata/. Ingen søgning på en lokal disk.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blevAlvorligere, datexMaaLukke, dækketAfDatex, erStatsvej, findEksisterende, maaLukke, muligDatex, parseFil, vurderAntal } from "./datex.js";

let fejl = 0;
const tjek = (navn, ok) => { if (!ok) { fejl++; console.error("FEJL:", navn); } else console.log("ok", navn); };

const VIND = `<?xml version="1.0"?><d2:payload xsi:type="sit:SituationPublication">
  <sit:situation id="vind-1"><sit:headerInformation><com:informationStatus>real</com:informationStatus></sit:headerInformation>
  <sit:situationRecord xsi:type="sit:WeatherRelatedRoadConditions" id="vind-1.1">
    <sit:probabilityOfOccurrence>certain</sit:probabilityOfOccurrence>
    <sit:generalPublicComment><sit:comment><com:values><com:value lang="da-dk">Kraftig vind på Storebælt</com:value></com:values></sit:comment></sit:generalPublicComment>
  </sit:situationRecord></sit:situation></d2:payload>`;

const SPOR = `<?xml version="1.0"?><d2:payload xsi:type="sit:SituationPublication">
  <sit:situation id="spor-1"><sit:headerInformation><com:informationStatus>real</com:informationStatus></sit:headerInformation>
  <sit:situationRecord xsi:type="sit:RoadOrCarriagewayOrLaneManagement" id="spor-1.1">
    <sit:probabilityOfOccurrence>certain</sit:probabilityOfOccurrence>
    <sit:roadOrCarriagewayOrLaneManagementType>laneClosures</sit:roadOrCarriagewayOrLaneManagementType>
  </sit:situationRecord></sit:situation></d2:payload>`;

const SLUT = `<?xml version="1.0"?><d2:payload xsi:type="sit:SituationPublication">
  <sit:situation id="slut-1"><sit:headerInformation><com:informationStatus>real</com:informationStatus></sit:headerInformation>
  <sit:situationRecord xsi:type="sit:Accident" id="slut-1.1">
    <sit:probabilityOfOccurrence>certain</sit:probabilityOfOccurrence>
    <sit:validity><com:validityStatus>suspended</com:validityStatus></sit:validity>
    <sit:accidentType>accident</sit:accidentType>
    <loc:roadInformation><loc:roadNumber>E20</loc:roadNumber><loc:roadName>Vestmotorvejen</loc:roadName></loc:roadInformation>
    <loc:coordinatesForDisplay><loc:latitude>55.45</loc:latitude><loc:longitude>11.69</loc:longitude></loc:coordinatesForDisplay>
  </sit:situationRecord></sit:situation>
  <sit:situation id="frem-1"><sit:headerInformation><com:informationStatus>real</com:informationStatus></sit:headerInformation>
  <sit:situationRecord xsi:type="sit:Accident" id="frem-1.1">
    <sit:probabilityOfOccurrence>certain</sit:probabilityOfOccurrence>
    <sit:validity><com:validityStatus>definedByValidityTimeSpec</com:validityStatus>
      <com:validityTimeSpecification><com:overallEndTime>2099-01-01T00:00:00Z</com:overallEndTime></com:validityTimeSpecification></sit:validity>
    <sit:accidentType>accident</sit:accidentType>
    <loc:roadNumber>E20</loc:roadNumber>
  </sit:situationRecord></sit:situation></d2:payload>`;

tjek("vind bliver ikke en hændelse", parseFil(VIND).ok && parseFil(VIND).situationer.length === 0);
tjek("spor-besked bliver ikke en hændelse", parseFil(SPOR).situationer.length === 0);
tjek("suspended er ophørt", parseFil(SLUT).situationer.find((s) => s.id === "slut-1")?.slut === true);
tjek("sluttid i fremtiden lukker ikke", parseFil(SLUT).situationer.find((s) => s.id === "frem-1")?.slut === false);
tjek("fejlfil lukker ingenting", parseFil("<html>login</html>").ok === false);

const a = { id: "a", status: "ny", kategori: "Trafik", lat: 55.45, lon: 11.69, titel: "Uheld", adresse: "E20 Vestmotorvejen", tekst: "E20" };
const b = { id: "b", status: "ny", kategori: "Trafik", lat: 55.46, lon: 11.70, titel: "Uheld", adresse: "E20 Vestmotorvejen", tekst: "E20" };
const ny = { titel: "Uheld", vej: "e20", gade: "vestmotorvejen", kategori: "Trafik", lat: 55.449, lon: 11.689 };
for (const titel of ["Brand i elbil", "Brand i tankbil", "Brand i varevogn", "Brand i autocamper", "Brand i campingvogn", "Brand i sættevogn", "Traktorbrand", "Brand", "Brand i bil", "Bil i brand på E20 ved Aarhus", "Brand i husbil", "Brand i skolebus", "Brand i husvogn ved Nygård"]) {
  tjek(`"${titel}" kobles til Køretøj i brand`, findEksisterende({ ...ny, titel: "Køretøj i brand – E20" }, [{ ...a, kategori: "Brand", titel }])?.id === "a");
}
for (const titel of ["Naturbrand-Mindre brand", "ABA12 – automatisk brandalarm", "Skorstensbrand", "Eftersyn", "Brand i barnevogn i rækkehus", "Bygningsbrand", "Brand i hus", "Brand i bilværksted", "Bygn.brand-Garage med bil"]) {
  tjek(`"${titel}" kobles ikke til Køretøj i brand`, findEksisterende({ ...ny, titel: "Køretøj i brand – E20" }, [{ ...a, kategori: "Brand", titel }]) === null);
}
const FLERE = (underType) => `<?xml version="1.0"?><d2:payload xsi:type="sit:SituationPublication"><sit:situation id="m">
  <sit:situationRecord xsi:type="sit:AbnormalTraffic" id="m.1"><sit:abnormalTrafficType>queuingTraffic</sit:abnormalTrafficType></sit:situationRecord>
  <sit:situationRecord xsi:type="sit:Accident" id="m.2"><sit:accidentType>${underType}</sit:accidentType></sit:situationRecord></sit:situation></d2:payload>`;
for (const t of ["accident", "rearCollision", "multivehicleAccident"]) {
  tjek(`uheld (${t}) med kø i samme melding hedder Uheld`, /^Uheld/.test(parseFil(FLERE(t)).situationer[0]?.titel));
}
for (const titel of ["Redn.-Fastklemt person E20", "Uheld med fastklemte", "Redn.-Frigørelse-Bil"]) {
  tjek(`"${titel}" kobles til uheldet`, findEksisterende({ ...ny, titel: "Uheld – E20" }, [{ ...a, kategori: "Redning", titel }])?.id === "a");
}
for (const titel of ["BTBF - Brand-Bil i det fri (112 VB)", "Redn.-Frigørelse-Bil", "Branden i bilen", "Væltet lastbil"]) {
  const m = findEksisterende({ ...ny, titel: "Kø – E20" }, [{ ...a, titel }]);
  tjek(`kø kobles ikke til "${titel}"`, !m?.id);
}
tjek("et havari tættere på vinder over et uheld i nærheden", findEksisterende({ ...ny, titel: "Havareret køretøj – E20" }, [{ ...a, titel: "Uheld" }, { ...b, titel: "Havareret køretøj" }])?.id === "b");
tjek("Datex lukker sine egne og ny trafik, men ikke brand eller tagne opgaver",
  datexMaaLukke({ kilde: "Vejdirektoratet", status: "taget", kategori: "Trafik" }) && datexMaaLukke({ kilde: "1-1-2", status: "ny", kategori: "Trafik" })
  && !datexMaaLukke({ kilde: "1-1-2", status: "ny", kategori: "Brand" }) && !datexMaaLukke({ kilde: "1-1-2", status: "taget", kategori: "Trafik" }));
tjek("vejnavn med brand er ikke et uheld", !blevAlvorligere({ titel: "Kø – 30 Brandevej" }, { titel: "Kø – 30 Brandevej" }) && !blevAlvorligere({ titel: "Havareret køretøj – Brandevej" }, { titel: "Kø – Brandevej" }));
tjek("kø på Brandevej der bliver til et uheld opgraderes", blevAlvorligere({ titel: "Uheld – 30 Brandevej" }, { titel: "Kø – 30 Brandevej" }));
tjek("nærmeste uheld på samme vej matches", findEksisterende(ny, [a, b])?.id === "a");
tjek("to lige nære uheld matches ikke", findEksisterende({ ...ny, lat: 55.455, lon: 11.695 }, [a, b])?.flertydig === true);
tjek("E20 er statsvej", erStatsvej({ titel: "Havareret køretøj – E20 Fynske Motorvej", adresse: "Nyborg" }) === true);
tjek("villavej er ikke statsvej", erStatsvej({ titel: "Uheld", adresse: "Byvej 12, Aarhus" }) === false);
tjek("Motorvejsvej er ikke statsvej", erStatsvej({ titel: "Uheld", adresse: "Motorvejsvej 4, Aarhus" }) === false);
tjek("tom fil lukker ikke", maaLukke(0, 4) === false);
tjek("halveret fil lukker ikke", maaLukke(1, 4) === false);
tjek("første kørsel uden grundlag lukker ikke", maaLukke(3, null) === false);
tjek("hel fil må lukke", maaLukke(3, 4) === true);
tjek("rå id bliver i filen, også når situationen filtreres fra", parseFil(`<?xml version="1.0"?><d2:payload xsi:type="sit:SituationPublication"><situation id="filtreret"><informationStatus>test</informationStatus></situation></d2:payload>`).ids?.includes("filtreret") === true);
tjek("statsvej uden Datex-dækning", dækketAfDatex({ id: "a", status: "ny", kategori: "Trafik", lat: 55.31, lon: 10.81, titel: "Havareret – E20", adresse: "Nyborg", tekst: "E20" }, []) === false);

const filSti = join(dirname(fileURLToPath(import.meta.url)), "testdata", "snapshot.xml");
const xml = readFileSync(filSti, "utf8");
const fil = parseFil(xml, new Date("2026-12-15T17:43:30Z"));
tjek("nær Datex-melding lukkes ikke", muligDatex(
  { id: "a", status: "ny", kategori: "Trafik", lat: 55.45, lon: 11.69, titel: "Uheld", adresse: "E20", tekst: "E20" },
  [{ slut: false, vej: "e20", gade: "vestmotorvejen", kategori: "Trafik", lat: 55.452, lon: 11.691 }],
) === true);
tjek("filen er Datex II", fil.ok === true);
tjek("tre hændelser", fil.situationer.length === 3);
tjek("havareret køretøj på Kalundborgmotorvejen", fil.situationer.some((s) => /Havareret køretøj/.test(s.titel) && /Kalundborgmotorvejen/.test(s.titel)));
tjek("tabt gods på Køge Bugt", fil.situationer.some((s) => /Tabt gods/.test(s.titel) && /Køge Bugt/.test(s.titel)));
tjek("køretøj i brand på Vestmotorvejen", fil.situationer.some((s) => /Køretøj i brand/.test(s.titel) && /Vestmotorvejen/.test(s.titel)));
tjek("teksten er på dansk", fil.situationer.every((s) => /Kilde: Vejdirektoratet/.test(s.tekst) && !/&lt;|&amp;/.test(s.adresse)));
tjek("ingen er ophørt i det snapshot", fil.situationer.every((s) => s.slut === false && s.kategori === "Trafik"));
tjek("koordinater ligger i Danmark", fil.situationer.every((s) => s.lat > 54 && s.lat < 58 && s.lon > 8 && s.lon < 13));

const kilde = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "index.ts"), "utf8");
tjek("luk-variablen skygger ikke funktionen luk", !/\bconst luk\b/.test(kilde) && /\bawait luk\(/.test(kilde));
const opret = kilde.slice(kilde.indexOf("async function opretEllerKnyt"), kilde.indexOf("async function hent()"));
tjek("kobling gemmes før log", opret.indexOf('from("vd_uheld").upsert') >= 0 && opret.indexOf('from("vd_uheld").upsert') < opret.indexOf('await log(haendelseId, "ny hændelse fra Vejdirektoratet")'));
const lukFn = kilde.slice(kilde.indexOf("async function luk("), kilde.indexOf("// Efter et lykkedes Datex-kald"));
tjek("fotograf frigøres også når hændelsen allerede er afsluttet", /status === "afsluttet"/.test(lukFn) && /frigørHvisLukningenStadigGælder/.test(lukFn));
const lukHaendelseFn = kilde.slice(kilde.indexOf("async function lukHaendelse"), kilde.indexOf("async function luk("));
tjek("lukning kræver samme status og samme fotograf", /\.eq\("status", h\.status\)/.test(lukHaendelseFn) && /taget_af/.test(lukHaendelseFn));
tjek("lukning kræver samme tildelingstid", /medTagetTid\(lukQuery, h\.taget_tid/.test(lukHaendelseFn) && /select\("id,status,kilde,kategori,taget_af,taget_tid"\)/.test(lukHaendelseFn));
tjek("hændelsen lukkes før fotografen frigøres", lukHaendelseFn.indexOf('status: "afsluttet"') < lukHaendelseFn.indexOf("await frigørHvisLukningenStadigGælder"));
tjek("lukning der bliver åbnet igen lukkes på ny, hvis ingen fotograf har taget den", /samme/.test(lukHaendelseFn) && /eq\("status", efter\.status\)/.test(lukHaendelseFn) && /nyTildeling/.test(lukHaendelseFn));
tjek("ankomst på samme tildeling lukkes igen, selv om fotografen stadig er knyttet", /kunSammeFotograf/.test(lukHaendelseFn) && /knyttet\[0\]\.id === fotoId/.test(lukHaendelseFn));
tjek("genlukning nulstiller ikke fotografen før frigørelsen", !/taget_af: null/.test(lukHaendelseFn) && /hængende\?\.length === 1/.test(lukHaendelseFn));
tjek("hængende fotograf på lukket hændelse lader ikke koblingen blive lukket", /if \(ny \|\| anden\)/.test(lukHaendelseFn) && /return false/.test(lukHaendelseFn));
tjek("gammel fotograf frigøres når opgaven er givet videre", /frigørHvisOpgavenErGivetVidere\(fotoId, h\.id, nu\)/.test(lukHaendelseFn));
tjek("åben samme tildeling lader ikke Datex-koblingen blive lukket", /if \(!ny && !anden\) return false/.test(lukHaendelseFn));
tjek("lukning frigør kun den fotograf, lukningen gjaldt", /frigørHvisLukningenStadigGælder\(h\.id, nu, fotoId, h\.taget_tid/.test(lukHaendelseFn));
tjek("samme fotografs nye tildeling frigøres ikke", /sammeTid\(før\.taget_tid, tagetTid\)/.test(kilde) && /gendanHvisNyTildeling\(fotoId, haendelseId, nu, tagetTid\)/.test(kilde));
tjek("gendannelse bruger ikke loggen", /En log er ikke nok/.test(kilde) && !/gav opgaven til/.test(kilde.slice(kilde.indexOf("async function gendanHvisNyTildeling"), kilde.indexOf("async function gendanGemtTildeling"))));
tjek("hændelse der står som ny sættes ikke tilbage til fotografen", !/async function gendanFejetTildeling/.test(kilde) && !/taget_af: fotoId/.test(kilde.slice(kilde.indexOf("async function gendanHvisNyTildeling"), kilde.indexOf("async function gendanFotograf"))));
tjek("fotograf knyttes kun igen mens hændelsen stadig viser tildelingen", /sammeTid\(før\.taget_tid, gemt\.taget_tid\)/.test(kilde.slice(kilde.indexOf("async function gendanGemtTildeling"), kilde.indexOf("async function gendanFotograf"))) && kilde.slice(kilde.indexOf("async function gendanGemtTildeling"), kilde.indexOf("async function gendanFotograf")).indexOf("sammeTid(før.taget_tid, gemt.taget_tid)") < kilde.slice(kilde.indexOf("async function gendanGemtTildeling"), kilde.indexOf("async function gendanFotograf")).indexOf("haendelse_id: haendelseId"));
tjek("ny tildeling frigøres ikke mens hændelsen står som ny", /h\.status === "ny"/.test(kilde.slice(kilde.indexOf("async function frigørHvisOpgavenErGivetVidere"), kilde.indexOf("async function gendanGemtTildeling"))) && /igen\.status === "ny"/.test(kilde.slice(kilde.indexOf("async function frigørHvisOpgavenErGivetVidere"), kilde.indexOf("async function gendanGemtTildeling"))));
tjek("fotograf på anden opgave efterlader ikke den nye tildeling uden fotograf", /slipHvisUdenFotograf\(haendelseId, fotoId\)/.test(kilde.slice(kilde.indexOf("async function gendanGemtTildeling"), kilde.indexOf("async function gendanFotograf"))));
tjek("mislykket tilknytning sætter ikke hændelsen til taget", /if \(!rettet\?\.length\)/.test(kilde.slice(kilde.indexOf("async function gendanGemtTildeling"), kilde.indexOf("async function gendanFotograf"))));
tjek("Datex-loggen skrives før fotografen frigøres", lukHaendelseFn.indexOf("await log(") < lukHaendelseFn.indexOf("await frigørHvisLukningenStadigGælder"));
const gendanFn = kilde.slice(kilde.indexOf("async function gendanFotograf"), kilde.indexOf("async function slipHvisUdenFotograf"));
tjek("gendannelse tjekker hændelsen igen efter fotografen er knyttet", /slipHvisHændelsenIkkePasser/.test(gendanFn) && gendanFn.indexOf("haendelse_id !== haendelseId") < gendanFn.indexOf("slipHvisHændelsenIkkePasser"));
tjek("optaget fotograf efterlader ikke hændelsen taget uden fotograf", /slipHvisUdenFotograf/.test(gendanFn));
const slipFn = kilde.slice(kilde.indexOf("async function slipHvisUdenFotograf"), kilde.indexOf("async function retHaengendeFotografer"));
tjek("gendannet tildeling beholder taget_tid og ankommet_tid", /taget_tid: før\?\.taget_tid/.test(slipFn) && /ankommet_tid: ankommet/.test(slipFn));
tjek("flere tilknyttede fotografer får ikke hændelsen tildelt tilfældigt", /igen\?\.length \?\? 0\) > 1/.test(slipFn) && !/limit\(1\)/.test(slipFn));
tjek("ny fotograf slippes ikke, når flere peger på hændelsen", /p\.id !== behold/.test(slipFn) && /taget_af/.test(slipFn));
const retFn = kilde.slice(kilde.indexOf("async function retHaengendeFotografer"), kilde.indexOf("async function lukHaendelse"));
tjek("åben hændelse uden fotograf sættes tilbage til ny", /slipHvisUdenFotograf/.test(retFn) && !/gendanFotograf/.test(retFn) && !/gendanFejetTildeling/.test(retFn));
tjek("fotograf på en ny hændelse frigøres og får den ikke tilbage", /slipHvisHændelsenIkkePasser/.test(retFn) && !/status: ankommet \? "ankommet" : "taget"/.test(retFn));
const slipPasFn = kilde.slice(kilde.indexOf("async function slipHvisHændelsenIkkePasser"), kilde.indexOf("async function slipHvisUdenFotograf"));
tjek("frigørelse sætter profilen tilbage, hvis fotografen nåede at tage hændelsen", /knytHvisFotografenHarTaget/.test(slipPasFn) && /haendelse_id: haendelseId/.test(kilde.slice(kilde.indexOf("async function knytHvisFotografenHarTaget"), kilde.indexOf("async function slipHvisHændelsenIkkePasser"))));
tjek("anden frigørelse læser hændelsen igen og sætter en ny tagning tilbage", slipPasFn.lastIndexOf("await frigørFotograf") < slipPasFn.lastIndexOf("await knytHvisFotografenHarTaget"));
tjek("en helt ny tildeling sættes ikke til ny, før profilen er skrevet", /2 \* 60 \* 1000/.test(retFn) && retFn.indexOf("2 * 60 * 1000") < retFn.indexOf("await slipHvisUdenFotograf"));
tjek("lykket lukning frigør fotografen igen", lukHaendelseFn.lastIndexOf("await frigørHvisLukningenStadigGælder") > lukHaendelseFn.indexOf('status: "afsluttet"'));
const statsvejFn = kilde.slice(kilde.indexOf("async function lukUdenDatex"), kilde.indexOf("async function opretEllerKnyt"));
tjek("statsvej frigør ikke fotografen før den betingede lukning", statsvejFn.indexOf('.eq("status", "ny")') < statsvejFn.indexOf("await frigørFotograf"));
tjek("hængende fotograf rettes før feedet hentes", kilde.indexOf("await retHaengendeFotografer()") < kilde.indexOf("await hentXml()"));
tjek("grundlaget gemmes efter kørslen", /gemGrundlag\(status, vurdering, harLavt\)/.test(kilde));
tjek("en filtreret situation lukkes ikke som forsvundet", /setIFilen\.has\(row\.situation_id\)/.test(kilde));
tjek("åben Datex-kobling beskytter mod statsvej-lukning", /beskyttet\.has\(h\.id\)/.test(kilde));
const genFn = kilde.slice(kilde.indexOf("async function genåbnHvisDatexLukkede"), kilde.indexOf("async function opretEllerKnyt"));
tjek("en melding der kommer igen kan genåbne", /genåbnet: Vejdirektoratet har meldingen igen/.test(genFn));
tjek("genåbning sker før koblingen åbnes", opret.indexOf("genåbnHvisDatexLukkede(") >= 0 && opret.indexOf("genåbnHvisDatexLukkede(") < opret.indexOf("lukket_tid: null"));
tjek("genåbning frigør ikke, hvis en fotograf allerede har taget den", /slipHvisHændelsenIkkePasser\(p\.id, h\.id, nu\)/.test(genFn) && !/frigørFotograf/.test(genFn));
tjek("læsefejl i opretEllerKnyt stopper før ny hændelse", /kendtFejl/.test(opret) && /aktiveFejl/.test(opret) && opret.indexOf("aktiveFejl") < opret.indexOf(".insert("));

// Et fald skal holde i 30 minutter i træk, før der lukkes. Er næsten alt væk, 6 timer.
function kør(antalPrKørsel, grundlag = 100) {
  let lavt = null;
  for (const [i, antal] of antalPrKørsel.entries()) {
    const v = vurderAntal(antal, grundlag, lavt, i * 60e3);
    if (v.luk && antal < 50) return { minut: i, grundlag: v.grundlag };
    grundlag = v.grundlag; lavt = v.lavtSiden;
  }
  return { minut: null, grundlag };
}
const gentag = (n, antal) => Array(n).fill(antal);
tjek("fald til 45 af 100 lukker først efter 30 minutter", kør(gentag(60, 45)).minut === 30);
tjek("afkortet fil i 29 minutter ændrer ikke grundlaget", kør(gentag(29, 10)).grundlag === 100);
tjek("1 af 100 lukker ikke før 6 timer", kør(gentag(359, 1)).minut === null && kør(gentag(400, 1)).minut === 360);
tjek("en normal fil nulstiller uret", kør([...gentag(20, 30), 100, ...gentag(20, 30)]).minut === null);
tjek("en tom fil nulstiller uret og beholder grundlaget", kør([...gentag(20, 30), 0, ...gentag(20, 30)]).minut === null && vurderAntal(0, 100, null).grundlag === 100);
tjek("få hændelser: 1 af 4 venter 30 minutter", kør(gentag(60, 1), 4).minut === 30);
tjek("første kørsel gemmer kun antallet", vurderAntal(3, null, null).luk === false && vurderAntal(3, null, null).grundlag === 3);

// Mock-db: hændelsen lukkes først. Fejler lukningen, bliver fotografen siddende.
async function lukMedMock(db) {
  const h = db.haendelse;
  if (!h || !["ny", "taget", "ankommet"].includes(h.status)) {
    if (h?.status === "afsluttet" && db.fotograf.haendelse_id === h.id) db.fotograf = { haendelse_id: null, status: "ledig" };
    return false;
  }
  if (db.fejlVedLuk) throw new Error("luk fejlede");
  h.status = "afsluttet";
  db.fotograf = { haendelse_id: null, status: "ledig" };
  return true;
}
const mock = { haendelse: { id: "h1", status: "taget" }, fotograf: { haendelse_id: "h1", status: "ude" }, fejlVedLuk: true };
let lukFejl = false;
try { await lukMedMock(mock); } catch { lukFejl = true; }
tjek("fejl ved lukning lader fotografen blive på opgaven", lukFejl && mock.fotograf.haendelse_id === "h1" && mock.haendelse.status === "taget");
mock.fejlVedLuk = false;
await lukMedMock(mock);
tjek("lykket lukning efterlader fotografen ledig", mock.haendelse.status === "afsluttet" && mock.fotograf.haendelse_id === null);
mock.fotograf = { haendelse_id: "h1", status: "ude" };
await lukMedMock(mock);
tjek("næste kørsel retter en fotograf der hænger på en lukket hændelse", mock.fotograf.haendelse_id === null && mock.fotograf.status === "ledig");

// Fejlet lukning, mens fotografen når at tage en anden opgave: den gamle hændelse må ikke blive hængende.
function gendanEfterFejl(db) {
  const h = db.haendelse;
  if (!h || h.taget_af !== db.fotograf.id || !["taget", "ankommet"].includes(h.status)) return;
  if (db.fotograf.haendelse_id && db.fotograf.haendelse_id !== h.id) {
    if (h.status === "taget" || h.status === "ankommet") {
      h.status = "ny";
      h.taget_af = null;
    }
    return;
  }
  if (db.fotograf.haendelse_id !== h.id) db.fotograf.haendelse_id = h.id;
  if (db.lukketUnderGendan) h.status = "afsluttet";
  if (!["taget", "ankommet"].includes(h.status) || h.taget_af !== db.fotograf.id) db.fotograf.haendelse_id = null;
}
const allerede = { id: "f1", haendelse_id: "h1", status: "ude" };
const lukketEfterKnyt = { id: "h1", status: "taget", taget_af: "f1" };
gendanEfterFejl({ fotograf: allerede, haendelse: lukketEfterKnyt, lukketUnderGendan: true });
tjek("allerede knyttet fotograf slippes, hvis hændelsen lukkes før gentjek", allerede.haendelse_id === null && lukketEfterKnyt.status === "afsluttet");
const anden = { id: "f1", haendelse_id: "h2", status: "ude" };
const haengende = { id: "h1", status: "taget", taget_af: "f1" };
gendanEfterFejl({ fotograf: anden, haendelse: haengende });
tjek("fotograf på anden opgave får ikke den gamle hændelse, og den bliver ny", anden.haendelse_id === "h2" && haengende.status === "ny" && haengende.taget_af === null);
const lukketImens = { id: "h1", status: "taget", taget_af: "f1" };
const ledig = { id: "f1", haendelse_id: null, status: "ledig" };
gendanEfterFejl({ fotograf: ledig, haendelse: lukketImens, lukketUnderGendan: true });
tjek("gendannelse slipper fotografen, hvis hændelsen blev lukket imens", ledig.haendelse_id === null && lukketImens.status === "afsluttet");

// Samme fotograf kan få opgaven igen, efter Datex har lukket den. Den nye tildeling har et nyt taget_tid.
function frigørKunSammeTildeling(db, læstTid) {
  if (db.haendelse.status !== "afsluttet" && db.haendelse.status !== "annulleret") return;
  if (db.haendelse.taget_tid !== læstTid) return;
  if (db.fotograf.haendelse_id === db.haendelse.id) db.fotograf = { ...db.fotograf, haendelse_id: null, status: "ledig" };
}
const nyTildeling = {
  haendelse: { id: "h1", status: "taget", taget_af: "f1", taget_tid: "t2" },
  fotograf: { id: "f1", haendelse_id: "h1", status: "ude" },
};
frigørKunSammeTildeling(nyTildeling, "t1");
tjek("samme fotograf beholder en ny tildeling efter lukningen", nyTildeling.fotograf.haendelse_id === "h1" && nyTildeling.haendelse.status === "taget");
const stadigLukket = {
  haendelse: { id: "h1", status: "afsluttet", taget_af: "f1", taget_tid: "t1" },
  fotograf: { id: "f1", haendelse_id: "h1", status: "ude" },
};
frigørKunSammeTildeling(stadigLukket, "t1");
tjek("den oprindelige tildeling frigøres, når lukningen stadig gælder", stadigLukket.fotograf.haendelse_id === null);

// meld_status('ankommet') kan åbne den lukkede hændelse, mens fotografen stadig er knyttet.
function lukIgenEfterAnkomst(db) {
  const sammeTid = db.haendelse.taget_tid === db.læstTid;
  const kunSamme = db.fotograf.haendelse_id === db.haendelse.id && db.fotograf.id === db.haendelse.taget_af;
  if (db.haendelse.status === "ankommet" && sammeTid && kunSamme) {
    db.haendelse.status = "afsluttet";
    db.haendelse.taget_af = null;
    db.fotograf = { ...db.fotograf, haendelse_id: null, status: "ledig" };
    return true;
  }
  return db.haendelse.status === "afsluttet";
}
const ankomst = {
  læstTid: "t1",
  haendelse: { id: "h1", status: "ankommet", taget_af: "f1", taget_tid: "t1" },
  fotograf: { id: "f1", haendelse_id: "h1", status: "ankommet" },
};
tjek("ankomst efter lukning lukker hændelsen igen og frigør fotografen", lukIgenEfterAnkomst(ankomst) && ankomst.haendelse.status === "afsluttet" && ankomst.fotograf.haendelse_id === null);

// Adfærdstest: den rigtige index.ts mod en falsk database.
const adfærd = spawnSync(process.execPath, ["--no-warnings", join(dirname(fileURLToPath(import.meta.url)), "adfaerd.test.mjs")], { encoding: "utf8" });
process.stdout.write(adfærd.stdout || "");
tjek("adfærdstest af index.ts", adfærd.status === 0);
if (adfærd.status !== 0) console.error(adfærd.stderr);

const deno = spawnSync("deno", ["check", join(dirname(fileURLToPath(import.meta.url)), "index.ts")], { encoding: "utf8" });
if (deno.error && deno.error.code === "ENOENT") {
  tjek("deno check index.ts", false);
  console.error("deno mangler, så typetjekket kan ikke køre");
} else {
  tjek("deno check index.ts", deno.status === 0);
  if (deno.status !== 0) console.error(deno.stderr || deno.stdout);
}

console.log(fejl ? `\n${fejl} fejl` : "\nAlt OK");
process.exit(fejl ? 1 : 0);
