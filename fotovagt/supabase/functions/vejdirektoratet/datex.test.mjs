// Tester Datex-læseren. Kør: node datex.test.mjs
// Finder den downloadede fil fra feed 1206, hvis den ligger i Downloads, på skrivebordet,
// i projektet eller under .grok.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dækketAfDatex, erStatsvej, findEksisterende, muligDatex, parseFil } from "./datex.js";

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
const ny = { vej: "e20", gade: "vestmotorvejen", kategori: "Trafik", lat: 55.449, lon: 11.689 };
tjek("nærmeste uheld på samme vej matches", findEksisterende(ny, [a, b])?.id === "a");
tjek("to lige nære uheld matches ikke", findEksisterende({ ...ny, lat: 55.455, lon: 11.695 }, [a, b])?.flertydig === true);
tjek("E20 er statsvej", erStatsvej({ titel: "Havareret køretøj – E20 Fynske Motorvej", adresse: "Nyborg" }) === true);
tjek("villavej er ikke statsvej", erStatsvej({ titel: "Uheld", adresse: "Byvej 12, Aarhus" }) === false);
tjek("statsvej uden Datex-dækning", dækketAfDatex({ id: "a", status: "ny", kategori: "Trafik", lat: 55.31, lon: 10.81, titel: "Havareret – E20", adresse: "Nyborg", tekst: "E20" }, []) === false);
tjek("nær Datex-melding lukkes ikke", muligDatex(
  { id: "a", status: "ny", kategori: "Trafik", lat: 55.45, lon: 11.69, titel: "Uheld", adresse: "E20", tekst: "E20" },
  [{ slut: false, vej: "e20", gade: "vestmotorvejen", kategori: "Trafik", lat: 55.452, lon: 11.691 }],
) === true);
tjek("filtreret situation står stadig i filen", parseFil(VIND).ids?.includes("vind-1") === true);

function findXml() {
  const rødder = [
    join(homedir(), "Downloads"),
    join(homedir(), "Desktop"),
    join(homedir(), "Skrivebord"),
  ];
  const fund = [];
  for (const rod of rødder) {
    if (fund.length) break;
    if (!existsSync(rod)) continue;
    const stak = [[rod, 0]];
    while (stak.length && !fund.length) {
      const [mappe, dybde] = stak.pop();
      let navne;
      try { navne = readdirSync(mappe); } catch { continue; }
      for (const navn of navne) {
        if (navn === "node_modules" || navn === ".git") continue;
        const sti = join(mappe, navn);
        let st;
        try { st = statSync(sti); } catch { continue; }
        if (st.isDirectory()) {
          if (dybde < 4) stak.push([sti, dybde + 1]);
          continue;
        }
        if (/datex|snapshot|traffic\+events/i.test(navn) && navn.endsWith(".xml")) fund.push(sti);
      }
    }
  }
  return fund;
}

const filer = findXml();
if (!filer.length) {
  console.log("sprang snapshot over: ingen lokal Datex-fil");
} else {
  const xml = readFileSync(filer[0], "utf8");
  const fil = parseFil(xml, new Date("2026-12-15T17:43:30Z"));
  console.log("fil", filer[0]);
  tjek("filen er Datex II", fil.ok === true);
  tjek("tre hændelser", fil.situationer.length === 3);
  const titler = fil.situationer.map((s) => s.titel).join(" | ");
  console.log("titler", titler);
  tjek("havareret køretøj på Kalundborgmotorvejen", fil.situationer.some((s) => /Havareret køretøj/.test(s.titel) && /Kalundborgmotorvejen/.test(s.titel)));
  tjek("tabt gods på Køge Bugt", fil.situationer.some((s) => /Tabt gods/.test(s.titel) && /Køge Bugt/.test(s.titel)));
  tjek("køretøj i brand på Vestmotorvejen", fil.situationer.some((s) => /Køretøj i brand/.test(s.titel) && /Vestmotorvejen/.test(s.titel)));
  tjek("teksten er på dansk", fil.situationer.every((s) => /Kilde: Vejdirektoratet/.test(s.tekst) && !/&lt;|&amp;/.test(s.adresse)));
  tjek("ingen er ophørt i det snapshot", fil.situationer.every((s) => s.slut === false && s.kategori === "Trafik"));
  tjek("koordinater ligger i Danmark", fil.situationer.every((s) => s.lat > 54 && s.lat < 58 && s.lon > 8 && s.lon < 13));
}

console.log(fejl ? `\n${fejl} fejl` : "\nAlt OK");
process.exit(fejl ? 1 : 0);
