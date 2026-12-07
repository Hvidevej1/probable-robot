# Fotovagt

**Online:** https://vagt.hrc-fotos.dk (fotografer) · https://vagt.hrc-fotos.dk/kontor.html (kontoret)

Webapp til freelancefotografer: Pushover-alarmer bliver automatisk til hændelser på et kort.
Fotograferne i marken kan tage en hændelse og melde status, og kontoret kan se, hvem der er aktive, og hvem der har taget hvad.

- **Marken** (`index.html`) er til telefonen. Den har kort og liste over hændelser, en "Tag"-knap og statusknapperne **Ledig / Optaget / Pause / Ankommet**. Man kan navigere til stedet, afslutte med en note eller slippe opgaven igen. Fotografen kan vælge at dele sin position.
- **Kontoret** (`kontor.html`) er til skærmen. Den viser alle fotografer med status, opgave og hvornår de sidst er set, plus et kort, alle hændelser og en logbog. Herfra kan man tildele og skifte fotograf, afslutte, annullere, rette adresse eller flytte nålen og oprette hændelser selv. Der er også en "Pushover"-knap til opsætning og testbeskeder.

Alt opdateres live på alle skærme. Kun én fotograf kan tage en hændelse; den, der trykker først, får den.

## Status for opsætningen
Supabase-projektet **Fotovagt** (`uhhfqojbbslfcivykcxx`, Frankfurt) er sat op:
- database og adgangsregler
- Edge Functions `pushover` og `push`
- ure til Pushover-hentning, adresseopslag og offline-markering
- push-nøgler, som serveren selv har lavet

`config.js` peger på projektet. Der mangler:
1. **At lægge appen online på `vagt.hrc-fotos.dk`:** DNS er klar (CNAME `vagt` → `cname.vercel-dns.com` hos Simply).
   Vercel-projektet hedder **fotovagt**: *Root Directory* `fotovagt`, *Production Branch* (Settings → Environments → Production → Branch Tracking) `claude/pushover-photographer-dashboard-cufbbc`, domæne `vagt.hrc-fotos.dk` under *Domains*.
   I Supabase → *Authentication → URL Configuration* sættes *Site URL* til `https://vagt.hrc-fotos.dk`, så "Glemt adgangskode"-mails peger rigtigt.
2. **Brugere:** Opret dem under Supabase → *Authentication → Users → Add user* (e-mail + adgangskode, "Auto confirm"). Gør dig selv til kontor:
   `update profiles set rolle = 'kontor' where id = (select id from auth.users where email = 'din@mail.dk');`
3. **Pushover:** Log ind på kontorsiden → **Pushover** → forbind med jeres Pushover-login. Det kræver Pushover for Desktop-licens.

## Prøv den (demo)
Tilføj `?demo` til adressen (fx `index.html?demo` og `kontor.html?demo`), så kører appen med opdigtede fotografer og hændelser i browseren. Faner i samme browser opdaterer hinanden.

## Skærme
- **Telefon (marken):** faner med Kort og Hændelser.
- **iPad og større (marken):** liste og kort side om side.
- **Kontoret:**
  - Stor skærm: tre kolonner.
  - iPad på langs: kort til højre, fotografer og hændelser til venstre.
  - iPad på højkant: én kolonne.
- Kontor-brugere kan skifte mellem **Marken** og **Kontor** i toppen.

## SOS / alarmknap
- Fotografen trykker **SOS** øverst. Der går 5 sekunders nedtælling (eller "Send nu"), så den ikke sendes ved et uheld.
- Kontoret og fotografer inden for 20 km får push og en **rød boks** med navn, telefon, placering og afstand.
- Alarmen lyder på kontoret, indtil nogen trykker "Set".
- Flere kan trykke **🚗 Jeg kører derhen**. Kontoret ser en tabel med navn, telefon, afstand og placering for dem, der er på vej, og fotografen i nød får push for hver ny, der rykker ud.
- Positionen opdateres løbende, mens alarmen er aktiv. Fotografen stopper med "Jeg er OK", eller kontoret afslutter.
- "Ring 112" står altid fremme. Fotovagt erstatter ikke alarmcentralen.

## Pushover → hændelser automatisk
Fotovagt bruger Pushovers *Open Client API*. Appen bliver en ekstra "enhed" på jeres Pushover-konto, ligesom Pushover på en computer. Telefonerne får stadig alle beskeder som før.
Det kræver en **Pushover for Desktop-licens** på kontoen (engangskøb, ca. 5 $, efter 30 dages prøve).

1. Læg funktionen `supabase/functions/pushover` op under *Edge Functions*, med begge filer `index.ts` og `parse.js`. Med Supabase CLI: `supabase functions deploy pushover --no-verify-jwt`. Slå "Verify JWT" **fra**.
2. Under *Edge Functions → Secrets* sætter du `FOTOVAGT_SECRET` til en lang tilfældig tekst.
3. Ret de to `RET_MIG` i `supabase/pushover-cron.sql`, og kør filen. Så hentes nye beskeder hvert 15. sekund.
4. Log ind på kontorsiden, tryk **Pushover** og forbind med jeres Pushover-login. Adgangskoden gemmes ikke.
5. Kommer der også andre beskeder på kontoen (fx fra hjemmet), kan du skrive navnene på de Pushover-apps, der sender alarmer, i feltet "Kun beskeder fra disse apps".

**Sådan læses beskederne** (`supabase/functions/pushover/parse.js`, eksempler i `parse.test.mjs`):

| Kilde | Format | Bliver til |
|---|---|---|
| 1-1-2 Århus | `ABA12 CI-M1 + CI  S1 Ny Munkegade 114 8000 Aarhus C Aarhus Kommune` | "ABA12 CI-M1 + CI S1 – automatisk brandalarm", Ny Munkegade 114, 8000 Aarhus C |
| Mast | Titel = station. `🔥 ABA12 …`, `Beredskab:`, `Station:`, evt. `Adresse:` | Alarmen fra første linje, adressen fra `Adresse:`. Uden adresse: cirka ved stationen |
| PF-Upload (brand) | Som Mast | Som Mast |
| PF-Upload (trafik) | `🚙 Uheld`, vejstrækning, `Nordjyske Motorvej, 8380 Spørring, …`, link til 112meldinger.dk | "Uheld – E45 Nordjyske Motorvej", præcis placering fra 112meldinger-siden |
| Trafik Server | HTML: `<b>Kø</b>`, vejstrækning, link "Se på Google Maps" | "Kø – E45", placering fra Google Maps-linket |
| PF-Upload (lægehelikopter) | `🚁🛬 Lægehelikopter landet`, `Sted: Aakjærvej, Odder (8300)`, Google Maps-link | "Lægehelikopter landet – Odder", præcis landingsplads. Lander den under 3 km fra en aktiv hændelse, lægges den ind i den. Landing ved hospital springes over |
| PF-Upload (forsyning) | `💧 Akut vandafbrydelse – Silkeborg`, `Postnummer: 8600 Silkeborg`, "…lukke for vandet på Remstrupvej…" | Kategori Forsyning, "Remstrupvej, 8600 Silkeborg" (cirka). Planlagte afbrydelser ("Type: Planlagt") springes over |
| PF-Upload (politi) | `👮 Østjyllands Politi`, pressemeddelelse + "Læs mere: via.ritzau.dk/pressemeddelelse/…" | Titel = første sætning. Efterlysninger hedder "Efterlysning – by", så navnet ikke står i oversigten. En opfølgning med samme pressemeddelelse lægges ind i den første. Ved "personen er fundet" fjernes den oprindelige tekst, og efterlysningen lukkes |
| PF-Upload (Breaking) | `🚨 Breaking`, `TV2Ostjylland.dk: En person er omkommet …`, link til tv2ostjylland.dk/aarhus/… | Overskriften bliver titel. Byen tages fra linket (aarhus → Aarhus), gaden fra teksten: "Randersvej, Aarhus" (cirka). Samme Breaking to gange lægges sammen |
| PF-Upload (fly) | `🚒 Vojens`, `🔥 Fly - standby 1/sikkerhedslanding` | Kategori Redning, cirka ved stationen |
| Google Maps Scanner | `🚨 Muligt trafikuheld detekteret på Google Maps`, `📍 Østjyske Motorvej`, `🏙️ 7100 Vejle` | "Muligt trafikuheld – Østjyske Motorvej", cirka ved Vejle |

- **Placering:** Koordinater fra links (Google Maps, 112meldinger.dk, korte maps.app.goo.gl) bruges først. Derefter slås adressen op på OpenStreetMap. Kendes kun by, station eller vejstrækning, markeres nålen som **cirka** (stiplet kant og "ca.").
- **Samme alarm fra flere kilder bliver til én hændelse,** inden for 45 minutter, når den har
  - samme adresse (fx ABA11 og Ass.-A-sprøjte på Byvej 63),
  - samme kode/titel (fx ABA12 fra både 1-1-2 og Mast), eller
  - ligger under 300 m fra den anden, eller
  - nævner samme gade og samme slags hændelse inden for 3 timer, når den ene mangler husnummer (fx politiets melding om Randersvej og TV2's Breaking om samme ulykke).

  Den ekstra besked lægges ind i hændelsens tekst og logbog og kan forbedre en cirka-placering.
- **Springes over:** Radioprøver altid. Kontoret kan under Pushover tilføje egne ord. Som standard står "(Bus)" der, så busforsinkelser ikke bliver til hændelser.

Kør `node supabase/functions/pushover/parse.test.mjs` for at teste parseren efter ændringer. Rammer den forkert, så send beskeden, så kommer den med i testen.

**Andre kilder:** Funktionen tager også imod `POST {title, message, url}` med headeren `x-fotovagt-secret`, fx fra Zapier eller en mail-regel.

## Push-beskeder til låst telefon
Fotovagt sender selv push-beskeder, også når telefonen er låst:
- **Ny hændelse:** til alle fotografer, der står som **Ledig**. Står man som Pause, Optaget eller Offline, får man ingen.
- **Opgave fra kontoret:** "Du har fået en opgave: …" til den fotograf, kontoret giver opgaven.
- **Live opdatering:** "🔄 Opdatering: …" til den fotograf, der har opgaven, når en ny kilde lægger noget ind (fx politiets opfølgning).

Trykker man på beskeden, åbner Fotovagt direkte på hændelsen.

Opsætning:
1. Læg funktionen `supabase/functions/push` op under *Edge Functions*, og slå "Verify JWT" **fra**. Med Supabase CLI: `supabase functions deploy push --no-verify-jwt`.
2. Under *Edge Functions → Secrets* sætter du:
   - `VAPID_PUBLIC_KEY`: den samme nøgle, som står i `config.js`.
   - `VAPID_PRIVATE_KEY`: den private nøgle (fås af Claude; den står ikke i koden).
   - `FOTOVAGT_URL`: appens adresse, fx `https://vagt.hrc-fotos.dk`.
3. Ret `RET_MIG_PROJEKT` i `supabase/push.sql`, og kør filen.
4. Hver fotograf slår push til på sin telefon. Appen spørger første gang, ellers sker det under profilen. Med knappen "Send en prøve" kan man se, at det virker.

**iPhone:** Push virker kun, når Fotovagt er lagt på hjemmeskærmen (Del → "Føj til hjemmeskærm") og åbnet derfra (iOS 16.4 eller nyere). Appen forklarer det, hvis det mangler.

## Godt at vide
- Fotografer, der ikke har haft appen åben i 2 timer, sættes automatisk til "offline", hvis de ikke har en opgave. Det står i `pushover-cron.sql`.
- På kontorsiden står der "ikke set i …", hvis en fotograf ikke har haft appen åben de sidste 5 minutter.
- Mens appen er åben, bipper og vibrerer den ved nye hændelser og ved opdateringer på ens egen opgave.
- Position deles kun, når fotografen selv slår det til under sin profil.
- Kortet er OpenStreetMap og kræver ingen nøgle.

## Automatiske tilbud til nærmeste fotograf
- **Ny hændelse med præcis placering:** tilbud til den nærmeste **ledige** fotograf med frisk position (højst 30 min gammel) inden for **35 km**. Tilbuddet kommer som push og som en stor blå boks i appen med "Tag den" / "Nej tak" og en nedtælling.
- **Nej tak eller intet svar inden 60 sekunder:** tilbuddet går videre til den næstnærmeste.
- **Ved lige afstand (±2 km):** den, der har ventet længst siden sin sidste opgave, får tilbuddet først.
- **Ikke taget inden for 2 minutter**, eller ingen inden for 35 km: opgaven **blinker på kontoret** med "Ingen svar – tildel manuelt" og en alarmlyd.
- **Ingen automatiske tilbud** for cirka-placeringer, kategorien Forsyning og politiets pressemeddelelser.
- **På kontoret:** "📩 Auto" i toppen slår automatikken til og fra. Hver hændelse viser, hvem den er tilbudt, hvem der har sagt nej, og forslaget "Nærmeste ledige: … – Giv opgaven til …".
- **Indstillinger** står i tabellen `indstillinger`: svartid, blinktid, maks. afstand, positionsalder og kategorier.
- Opsætning: `supabase/tilbud.sql`.

## Kolleger
Fotograferne kan se hinanden:
- **På kortet:** kolleger, der deler position, med deres initialer.
- **Under Hændelser → Kolleger:** navn, status, afstand, aktuel opgave og telefon.

## Videre arbejde
- `PLAN-auto-tildeling.md`: plan for automatisk tildeling. **Trin 1 (forslag) og trin 2 (tilbud) er bygget.** Trin 3 (fuld automatik) er ikke.

## Filer
- `index.html`, `marken.js`: siden til marken
- `kontor.html`, `kontor.js`: siden til kontoret
- `store.js`: data, enten Supabase med live-opdatering eller demo
- `faelles.js`: kort, login og hjælpere. `style.css`: design
- `supabase/opsaetning.sql`: tabeller, adgangsregler og funktionerne tag/meld status/afslut/slip/tildel
- `supabase/push.sql`: push-beskeder (telefoner og hvornår der sendes)
- `supabase/functions/push/`: Edge Function, der sender push-beskeder
- `supabase/tilbud.sql`: automatiske tilbud til nærmeste fotograf
- `supabase/redning-kategori.sql`: redningskoder fra beredskabet (fx "Redn.-Silo/Brønd") får redningsikonet
- `supabase/kommentarer-doegnrapport.sql`: kommentarer på hændelser (interne eller til døgnrapporten), område (by/postnummer) og den offentlige døgnrapport (`doegnrapport()`)
- `supabase/luk-gamle.sql`: hændelser uden opdateringer fra kontor, fotograf eller Pushover i 1,5 time lukkes automatisk (kan genåbnes af kontoret; tiden står i `indstillinger.luk_efter_min`)
- `supabase/pushover-cron.sql`: henter Pushover hvert 15. sekund og sætter gamle fotografer offline
- `supabase/functions/pushover/`: Edge Function og beskedparser
- `vendor/`: Leaflet 1.9.4 (kort) og supabase-js 2.119.0
- `logo.svg`, `hrc-fotos-logo.png`, `icon-*.png`, `favicon.png`, `apple-touch-icon.png`: HRC-Fotos-logoet fra hrc-fotos.dk-temaet. Logoets fire farver (grøn, rød, gul, blå) er også statusfarverne Ledig, Optaget, Pause og Ankommet

© HRC-Fotos.dk

## Kommentarer og tidslinje
Hver hændelse har en tidslinje med den første melding, live opdateringer fra Pushover (politi, nyheder, 112) og kommentarer fra fotografer og kontoret. En kommentar er **intern** som standard. Sæt flueben i "Vis på døgnrapporten", hvis den må ses offentligt (uden navn). Den, der skrev kommentaren, og kontoret kan skifte mellem intern og offentlig eller slette den. Fotografen på opgaven får push, når en anden skriver en kommentar.

## Døgnrapport (hrc-fotos.dk)
`doegn.html` viser døgnets hændelser på kort og i en liste og henter nyt hvert minut. Den kan vises alene (https://vagt.hrc-fotos.dk/doegn.html) eller indlejres på hjemmesiden:

```html
<iframe id="hrc-doegn" src="https://vagt.hrc-fotos.dk/doegn.html?indlejret" title="Døgnrapport – HRC-Fotos" style="width:100%;border:0;min-height:900px"></iframe>
<script>addEventListener('message',function(e){if(e.origin==='https://vagt.hrc-fotos.dk'&&e.data&&e.data.hrcDoegnrapport)document.getElementById('hrc-doegn').style.height=e.data.hoejde+'px'})</script>
```

Rapporten viser kun kategori (eller kontorets egen overskrift), by/område og postnummer, aldrig vej og husnummer, plus en placering afrundet til ca. 1 km og de offentlige kommentarer. Kontoret kan skjule en hændelse fra rapporten under **Ret**. Annullerede hændelser vises ikke.

## AdSense (annoncer på døgnrapporten)
Annoncerne er bygget ind i `doegn.html` / `doegn.js`. De er slået fra, indtil publisher-id og pladsnumre står i `config.js`. De vises **kun** på den direkte side (`/doegn.html`) – ikke i iframe på hrc-fotos.dk (brug WordPress-annoncer der).

### Trin i Google AdSense
1. Opret eller log ind på [google.com/adsense](https://www.google.com/adsense/) med den Google-konto, der skal eje indtjeningen.
2. Tilføj webstedet **`vagt.hrc-fotos.dk`** (Sites → Tilføj websted). Afvent godkendelse; det kan tage dage.
3. Under **Privatliv og beskeder** (GDPR): opret en samtykkebesked for EØS/DK, så Funding Choices kan vise cookiebanneret. Uden det må annoncer ikke vise personligt tilpassede annoncer i EU.
4. Opret **to Display-annonceenheder** (Annoncer → Efter annonceenhed → Display, responsiv):
   - én til toppen (under overskriften)
   - én til listen (indsættes mellem hændelser for hver 8.)
5. Notér **Publisher-id** (`pub-…` under Konto → Kontooplysninger) og de to **annonceplads-id** (tallet i `data-ad-slot`).

### Trin i denne kode
1. **`ads.txt`** i mappen `fotovagt/` (serveres som https://vagt.hrc-fotos.dk/ads.txt):
   ```
   google.com, pub-XXXXXXXXXXXXXXXX, DIRECT, f08c47fec0942fa0
   ```
   Brug publisher-id **uden** `ca-` foran. Filen har allerede en udkommenteret skabelon.
2. **`config.js`**:
   ```js
   adsense: {
     klient: 'ca-pub-XXXXXXXXXXXXXXXX',  // MED ca-
     pladser: { top: '1234567890', liste: '0987654321' },
   },
   ```
3. Deploy til produktion. Tjek:
   - https://vagt.hrc-fotos.dk/ads.txt viser linjen
   - https://vagt.hrc-fotos.dk/doegn.html (uden `?indlejret`) viser "Annonce"-bokse (tomme, indtil Google fylder dem)
   - https://vagt.hrc-fotos.dk/doegn.html?indlejret viser **ingen** annoncer

### WordPress (hrc-fotos.dk)
Når døgnrapporten ligger i en iframe på hrc-fotos.dk, må denne apps AdSense ikke køre (det er allerede blokeret). Læg i stedet AdSense-enheder ind i WordPress-temaet/plugins, og læg en tilsvarende `ads.txt` på **hrc-fotos.dk**-roden (Simply/WordPress), ikke kun på vagt-subdomænet.

### Fejlfinding
| Symptom | Tjek |
|---|---|
| Ingen annoncer | `klient` tom eller uden `ca-pub-`; pladsnumre mangler; siden åbnet med `?indlejret` eller i iframe |
| AdSense siger manglende ads.txt | Deploy `fotovagt/ads.txt`; åbn URL’en i en inkognito-fane |
| Kun tomme bokse | Site endnu ikke godkendt, eller ad blocker; vent og tjek AdSense → Websteder |
| Samtykke mangler | Privatliv og beskeder i AdSense for EØS |

## Skift adgangskode
Fotografer: **Min profil → Skift adgangskode**. Kontoret: knappen **🔑 Kode** øverst.

## Fotografrapport (kontoret)
Knappen **📄 Rapport** på kontoret samler alle hændelser i en periode under den fotograf, der tog eller fik opgaven: dato, tid, hændelse, sted, hvornår opgaven blev taget, fotografen ankom og opgaven blev afsluttet, tid på opgaven, status og fotografens note/kommentarer. Vælg en fast periode (i dag, denne uge, sidste måned …) eller selv fra/til, og evt. én fotograf. Hent som **PDF** (A4 liggende) eller **CSV**, der åbner i Excel. PDF'en laves i browseren med jsPDF (`vendor/jspdf-2.5.2`).

## Filtrering på døgnrapporten
Tryk på en kategori (fx 🔥 brand) for kun at se den på kort og liste. Flere kan vælges. "I alt" viser alle igen. Filteret står i adressen (`?kat=Brand`), så et link kan deles.

## Sikkerhed og nye brugere (invitationer)
- **Kun inviterede kan oprette en bruger** (`supabase/invitationer.sql`). Kontoret inviterer under **Fotografer → ＋ Inviter** (navn, e-mail, telefon, rolle). Den nye åbner vagt.hrc-fotos.dk, trykker **"Ny bruger? Opret din adgangskode"** og bekræfter via mail. Alle andre e-mails afvises af databasen, også hvis kontoen oprettes i Supabase-dashboardet.
- Adgangsregler (RLS) er slået til på alle tabeller. Uden login kan man ikke læse tabellerne; kun den offentlige `doegnrapport()` (kategori, by, afrundet placering, offentlige kommentarer).
- Funktioner, der ændrer noget, tjekker selv, hvem der kalder (kontor eller brugerens egen profil).
- Hemmeligheder (Pushover-nøgle, push-nøgler, cron-hemmelighed) ligger kun i databasen bag adgangsregler og aldrig i koden. `config.js` indeholder kun den offentlige nøgle.
- Websiden sender sikkerheds-headers (`vercel.json`): appen kan ikke vises inde i andre sider (clickjacking); døgnrapporten må vises på hrc-fotos.dk.
- Anbefalet i Supabase-dashboardet: **Authentication → Providers/Policies → "Leaked password protection"** slås til.

## Stor hændelse (forslag til kontoret og manuel opgradering)
Databasen tæller assistancer (meldinger med "Ass."/"assistance") og forskellige enheder (fx SY-M1, OD V1, SK MR-1, ISL NO, OC = operationschef) på hver hændelse. Er der kaldt assistance **flere end 3 gange, eller er der flere end 4 enheder** (automatiske brandalarmer tæller ikke på enheder alene), eller nævnes et kritisk ord (elbil, færge, skib, batteri, lithium, tunnel, ammoniak), får kontoret push og en ⚠️-boks på hændelsen: **"⬆️ Opgradér for fotograferne"** eller **Afvis**. Først når kontoret opgraderer (det giver også høj prioritet), ser fotograferne "⬆️ Stor hændelse" og får push. Grænserne står i tabellen `indstillinger` (`eskaler_ass`, `eskaler_enheder`, `eskaler_begge`, `eskaler_ord`). Se `supabase/eskalering.sql`.

Desuden opgraderes titel og kategori automatisk, når en mere alvorlig melding kommer på samme hændelse (fx eftersyn → bygningsbrand), se `alvor()` i `parse.js` og `supabase/opgradering.sql`.

## Prioritering (kontoret)
Hver aktiv hændelse har knapperne **🔴 Høj · Normal · ⚪ Lav** på kontoret. Prioriteten kan ændres når som helst, efterhånden som der kommer oplysninger ind, og hver ændring skrives i logbogen. Høj prioritet står øverst i listerne (både kontor og fotografer), får en større, rød nål med "!" på kortet og et rødt mærke hos fotograferne, som også får en besked. Lav prioritet står nederst og er nedtonet. Ved hver hændelse står, hvor mange andre aktive hændelser der er inden for 10 km. Se `supabase/prioritet.sql`.

## Kritiske ord i sammenhæng
Ud over ord, der altid er kritiske (elbil, færge …), er **kemikalier, bombe, granat og gas** kun kritiske, når samme linje også
nævner fx brand, udslip, læk, eksplosion, fund, trussel eller mistænkelig – også i sammensatte ord som *gasudslip*,
*bombetrussel* og *kemikaliebrand*. "Gaslugt" eller "kemikalier, lager" alene giver ikke forslag. Stationens navn
("Brand & Redning", "brandvæsen") tæller ikke som sammenhæng. Ordlisterne står i `indstillinger.eskaler_ord_kontekst` og
`indstillinger.eskaler_kontekst` (se `supabase/omraader.sql`).

## Nye brugere fra kontoret (mail med link)
Kontoret: **Fotografer → ＋ Ny bruger**. Udfyld navn, e-mail, telefon, rolle og område, og tryk **Opret og send**.
Edge function `brugere` gemmer invitationen og sender en mail fra Supabase med et link til vagt.hrc-fotos.dk
(kontorbrugere til /kontor.html). Den nye trykker på linket og vælger sin adgangskode med det samme.
Kan mailen ikke sendes (Supabases indbyggede mail tillader kun få mails i timen), viser Fotovagt et link, kontoret selv
kan sende på sms. "Send igen" på listen sender en ny mail/et nyt link.
**Tjek i Supabase → Authentication → URL Configuration**, at *Site URL* er `https://vagt.hrc-fotos.dk`, og at
`https://vagt.hrc-fotos.dk/**` står under *Redirect URLs* – ellers peger linket det forkerte sted hen.
Til mange mails: opsæt egen SMTP under Authentication → Emails (fx Simply-mail).

## Regioner (områder)
Områderne er **Danmarks fem regioner**: Nordjylland, Midtjylland, Syddanmark, Sjælland og Hovedstaden (faste – kontoret kan
kun ændre farven under **Fotografer → 🗺 Regioner**). En hændelse får sin region med det samme ud fra postnummeret i adressen,
og Nominatim-opslaget bekræfter den. Fotografens region **skiftes løbende**: af kontoret (✎ på fotografen – regionen
foreslås automatisk ud fra "Kører ud fra"-adressen) eller af fotografen selv under **Min profil** i Marken. Skiftet logges.
SQL: `supabase/regioner.sql`.

## Geografiske områder (opbygning)
Kontoret: **Fotografer → 🗺 Områder** opretter områder (navn og farve). På hver fotograf (✎) vælges område og
**Kører ud fra** (bopæl/kontor, tryk Find). Fotograferne vises grupperet efter område.
* En hændelse hører til det område, hvis fotograf har sit udgangspunkt nærmest (`haendelser.omraade_id`).
* **Tættest på trumfer område:** tilbuddet går altid først til den nærmeste ledige fotograf. Området afgør kun
  rækkefølgen mellem fotografer, der er omtrent lige tæt på (samme 2-km-bånd) – så vælges fotografen fra området.
* Er fotografens egen position gammel eller mangler, regnes afstanden fra udgangspunktet.
* I Marken vises "Andet område" som oplysning, og "🆘 Naboområdet mangler en fotograf" ved høj prioritet, som ingen har taget.
SQL: `supabase/omraader.sql` og `supabase/omraade-prioritet.sql`.

## Assistenten (lærer af tidligere hændelser)
Infoboksen "🤖 Assistent" (på det valgte kort på kontoret og i hændelsen i Marken) viser for lignende hændelser:
**forventede enheder** (typer og hvor ofte, typisk antal, og hvilke enheder der plejer at køre fra samme station/postnummer),
et **forslag til prioritet og alvor** med begrundelse, hvor ofte en fotograf kørte, og hvor længe de varer.
Den lærer af alle hændelser og af kontorets beslutninger (prioritet, opgradér/afvis, hvem der kørte). Indtil der er
mindst 3 beslutninger på en type, starter den ud fra hændelsestypen. Kontoret kan trykke **Brug forslaget**.
Alt regnes i databasen (`ai_indsigt()` i `supabase/ai-indsigt.sql`) – intet sendes til eksterne tjenester.
Begreberne følger Beredskabsstyrelsens *Vejledning om risikobaseret dimensionering* (2025): **førsteudrykningen** er
enhederne på selve alarmen (første besked), mens enheder i senere opdateringer tæller som tilkaldt senere (assistance/
supplerende). Tilkaldes der flere ekstra enheder, end der plejer for typen, foreslår assistenten høj prioritet.
Køretøjsnavne: M = automobilsprøjte, V = vandtankvogn, S = drejestige/lift, ISL = indsatsleder, OC = operationschef.
Fra Østjyllands Brandvæsens *Plan for risikobaseret dimensionering 2026-2030* (ostbv.dk):
* **Niveau:** hverdagshændelse, større hændelse (min. 1+2+10; fx to indsatsledere eller ≥5 enheder) eller ekstraordinær
  hændelse (operationschefen rekvirerer assistance; fx OC tilkaldt eller ≥3 assistancer). OC eller to indsatsledere
  giver forslag om høj prioritet.
* **Minimumsbemanding** pr. type: småbrande (knallert, skraldespand) 1+3 · brand i campingvogn/kolonihave/sommerhus/
  parcelhus og opefter 1+1+5 (med indsatsleder) · ABA 1+5 · bekræftet brand i højhus 3+4+20+2.
* **Stationer:** CI = Aarhus City, NO = Aarhus Nord (Lisbjerg), SY = Aarhus Syd (Højbjerg), OD = Odder, SK = Skanderborg;
  ISL NO/SY = indsatsleder Nord/Syd (bekræftet af Station-feltet i jeres egne beskeder).

Fra Midtjysk Brand & Rednings *Plan for risikobaseret dimensionering 2026-2029* (mjbr.dk):
* Viborg og Silkeborg kommuner, 10 stationer (centerstationer Viborg og Silkeborg + 8 deltidsstationer).
* Alle stationer har sprøjte og tankvogn = førsteudrykningen. Drejestige, redningsvogn og specialer kommer fra Viborg
  eller Silkeborg (CBRNE kun Viborg). Indsatsleder Nord (Viborg) og Syd (Silkeborg).
* Minimum 1+3 på første autosprøjte, +2 pr. specialkøretøj. Gennemsnitlig responstid 6,8 min (2021-2024).
**Alle 29 kommunale redningsberedskaber** (liste fra RBIS) + Brand & Redning Stevns er registreret med region og hjemmeside
(`BEREDSKABER` i `faelles.js`). Planer læst indtil videre: Østjyllands Brandvæsen, Midtjysk Brand & Redning, Beredskab Øst,
Frederiksborg Brand & Redning, Helsingør Kommunes Beredskab (+ Tårnbys køretøjsliste), og i Jylland TrekantBrand
(2023), Brand & Redning Sønderjylland (2022), Nordvestjyllands Brandvæsen (2022–2025), Sydøstjyllands Brandvæsen
(2025–2028) og Nordjyllands Beredskab (NOBR2025). Vejle, Sydvestjysk, Sønderborg, Beredskab & Sikkerhed og MidtVest har
kun oplysninger fra offentlige omtaler, da deres planer ikke ligger frit tilgængeligt. Flere tilføjes samme sted.

**Typisk udrykning pr. melding** bygger på udrykningsprofilerne i Beredskab Østs plan 2025 (tabel 17), som følger den
gængse danske opbygning – fx villa/lejlighed: sprøjte + drejestige + 2. sprøjte + vandtankvogn + indsatsleder; ABA:
sprøjte + drejestige + indsatsleder; container/bål/knallert: sprøjte. Lokale picklister kan afvige.

Assistenten genkender beredskabet på linjen "Beredskab:" i beskeden (eller Østjyllands enhedskoder) og viser den viden,
der passer – andre beredskaber får kun det, assistenten har lært af historikken.

## Stationer på kortet og telefonliste
Knapperne øverst til højre på kortet (både Marken og Kontoret) viser **🚒 brandstationer**, **👮 politistationer** og
**🚑 ambulancestationer**. Valget huskes på enheden. Tryk på en station for navn, adresse, det lokale beredskabs/politikredsens
telefonnumre og **🧭 Navigér hertil**. Adressen slås op i DAWA (ellers OpenStreetMap), når stationen åbnes.
**☎** åbner telefonlisten: alle 12 politikredse (kredsens nummer og presse-/vagtcheftelefon fra politi.dk) og beredskabernes
lokale numre (vagtcentral, hvor den er offentliggjort – ellers hovednummer) fra deres egne kontaktsider. Ikke 112.
Ambulancerne styres af regionernes AMK-vagtcentraler, som ikke har offentlige numre.
Data: OpenStreetMap (© OpenStreetMap-bidragydere) i tabellen `stationer` – se `supabase/stationer.sql` for genindlæsning.

## Stedviden – Fotovagt lærer steder at kende
Tabellen `stedviden` (`supabase/stedviden.sql`) bliver klogere for hver hændelse:
* **Adresser**: hver adresse, der findes på kortet, huskes. **Kontorets rettelser** (flyt nålen / ret adressen under
  "Ret") huskes for både den gamle og den nye tekst og vinder altid – næste gang samme tekst kommer, placeres den rigtigt.
* **Vejnavne**: også navne uden vej/gade (fx "Uglehøjen" i Højby) læres, så en senere besked som "brand ved Uglehøjen"
  får en adresse. (Almindelige navne som Skovvej/Vestergade bruges ikke alene, da de findes i mange byer.)
* **Stationer**: "Station: Åsum - Odense" kobles til den rigtige brandstation fra OpenStreetMap (helst en med samme navn
  inden for 12 km).
Kontoret kan se det hele under **🧠 Stedviden** i topmenuen: tal, filtre (adresser/vejnavne/stationer), søgning, hvor det er lært fra
(✋ kontoret, 🔎 opslag, 📰 nyhed, 🗺 kortdata), hvor mange gange det er set, 📍 vis på kortet og **Glem** for noget, der er lært forkert.
Pushover-funktionen slår først op i stedviden (kontorets rettelser, tidligere fund, stationer) og først derefter hos
OpenStreetMap. Ved start lærte den 209 adresser, 65 vejnavne og 49 stationer af historikken.

## Eftersyn efter en brand
Et **eftersyn** (også "efterslukning", "genantændt", "blusset op igen") samme sted som en brand inden for det seneste døgn
lægges ind i branden – også hvis branden er lukket. "Samme sted" = samme adresse, under 150 m, samme vej, eller (når kun
stationen kendes) samme station inden for 6 timer. Logbogen skriver "eftersyn på den tidligere brand".

## ISL-forespørgsel og assistance
En **ISL-forespørgsel** starter som **lav prioritet**. Kaldes der **assistance** bagefter (samme station, eller samme
beredskab højst 20 km væk, inden for 2 timer), lægges den ind i forespørgslen, og prioriteten hæves automatisk til
**normal** (logbog: "assistance kaldt efter ISL-forespørgsel – prioritet hævet fra lav til normal"). Derefter gælder de
øvrige regler: fx forslag om stor hændelse ved mere end 3 assistancer eller 4 enheder, opgradering ved bygningsbrand,
og kontorets egne valg. Assistenten foreslår det samme. SQL: `supabase/isl-forespoergsel.sql`.

## Tabt gods
**Tabt gods** starter som **lav prioritet** og "hviler": ingen automatiske tilbud – og derfor heller intet blink og ingen
alarm på kontoret. Den **udvikler sig** og følger det normale forløb (prioritet normal, tilbud, blink hvis ingen tager den), når
* der kaldes **assistance**, eller en mere alvorlig melding lægges ind i den (fx et uheld samme sted), eller
* der sker et **uheld/en ulykke inden for 1 km** (inden for 6 timer), eller
* kontoret selv hæver prioriteten.
Logbogen skriver hvorfor. SQL: `supabase/tabt-gods.sql`.

## Profilbilleder
Under **Min profil** i Marken kan fotografen tage/vælge et lille billede (📷 Vælg billede). Kontoret kan gøre det samme
for en fotograf (✎ på fotografen). Billedet skæres til et kvadrat og gøres lille (160×160, ca. 10 KB) på telefonen, før det
gemmes. Det vises i kontorets fotografliste, i tildelingslisten, i kollegalisten i Marken og som nål på kortet (ellers
initialer). Kun brugere, der er logget ind, kan se billederne; kun personen selv og kontoret kan skifte/fjerne dem.
SQL: `supabase/profilfoto.sql`.

## Sikkerhed (11.05)
* **Serverkoden udgives ikke**: `.vercelignore` og omdirigeringer i `vercel.json` skjuler `supabase/*.sql`, serverfunktionernes
  `index.ts`, testfiler og `*.md`. (`parse.js` skal med, fordi kontoret bruger den i browseren.)
* **Content-Security-Policy**: kun egne scripts; forbindelser kun til Supabase, Dataforsyningen, Nominatim og Photon;
  kortfliser kun fra OpenStreetMap; ingen indlejring (døgnrapporten kun på hrc-fotos.dk).
* **Profilbilleder** godtages kun som rene JPEG-data (både i databasen og i appen) og escapes, før de sættes ind.
* **Links** fra beskeder: kun http(s) – andre fjernes i databasen og vises ikke i appen.
* **Push-funktionen** afviser kald uden den interne hemmelighed (databasen sender den med); prøvebeskeden kræver login.
* Interne databasefunktioner kan ikke kaldes udefra; hjælpefunktioner har fast `search_path`. SQL: `supabase/sikkerhed.sql`.
* **Husk i Supabase**: Authentication → Sign In / Providers → Email → slå **"Leaked password protection"** til.

## Togmeldinger
Meldinger fra DSB, Banedanmark, Arriva, letbanen m.fl. får en læsbar overskrift ("Tog: Forventet forsinkelse på IC 5757 –
Tinglev St. → Flensburg") og ikonet 🚆. De starter som **lav** og hviler (ingen tilbud, intet blink), medmindre teksten tyder
på noget alvorligt: påkørsel, ulykke, afsporing, brand, røg, evakuering, sammenstød, eksplosion, bombe eller politiets arbejde.
Kommer det senere, hæves de til normal, og det normale forløb starter. Assistenten viser **Hvad sker der** (forsinkelse,
aflysning, stop + årsag) og en vurdering – fx "venter på en ambulance → formentlig en syg passager, ikke en ulykke".
SQL: `supabase/togmeldinger.sql`.

## Version 15.00 (design og robusthed)
Bygget efter `fotovagt-forslag/IMPLEMENTERING.md` (trin 2–6). Appens arbejdsgang, SOS, auto-tilbud, push, Pushover og databasen er uændrede.
- **Farver:** status og hændelser har tonede chips med mørk tekst (`.s-ledig`, `.h-ny` … sætter `--c`, `--b`, `--t`). Rød flade bruges kun til SOS; optaget er rød-orange.
- **Marken:** status som segmentkontrol i toppen (`aria-pressed`), hændelseskort med afstand og grov køretid, sortering Nærmest/Nyeste (huskes i `fotovagt-sort-naer`), kortet åbner ved fotografen og hændelser inden for 150 km.
- **Kontoret:** "Værktøjer"-menu på alle skærme (Escape og klik udenfor lukker), prikker for Auto/Push/Pushover, tomme regioner samlet på én linje, prioritet i en vælger.
- **Adgangskoder:** når en adgangskode vælges eller skiftes, tjekkes den mod HaveIBeenPwned med k-anonymitet (kun 5 tegn af SHA-1 sendes). Svarer tjenesten ikke, lukkes der igennem.
- **Skrift:** Inter ligger i `vendor/inter/` (SIL OFL), så der ikke sendes kald til Google.
- **Forbindelse:** tabt realtime-forbindelse vises som en gul bjælke, og appen abonnerer igen, når nettet er tilbage.
- **Ikke med i 15.00** (efter planen): offline-cache og statuskø (15.10), oprydning i `style.css` (15.20), danske kortfliser.

## Version 15.10 (vejr, nyheder, lægehelikopter, døgnrapport på hrc-fotos.dk)
- **Vejr** (`supabase/vejr.sql`): databasen henter vejret på stedet fra MET Norway hvert minut for nye hændelser med placering (`haendelser.vejr`). `vejr_vurdering()` giver fareadvarsler, og assistenten (`ai_indsigt`) flytter sit prioritetsforslag én tak op eller ned. Vejret vises i assistentens boks og i døgnrapporten.
- **Nyheder** (`supabase/nyheder.sql`): links til artikler og pressemeddelelser gemmes i `haendelser.nyheder`, også når nyheden lægges sammen med en alarm. Døgnrapporten linker til dem (ikke ved efterlysninger).
- **Lægehelikopter** (`supabase/helikopter.sql`): flådeopslag på DOC01–DOC09/CHXE5 via **adsb.lol** og **adsb.fi**. Live-pins: skadested bliver op til 90 min; forældede luft-pins skjules. Spor og landinger i HEMS-fanen (Marken) / HEMS-knap (Kontoret); scene→sygehus markeres til pressen. Nøgle i `intern.adsb_noegle` giver hurtigere takt på adsb.lol.
- **Kører ud fra**: forslagsliste med rigtige adresser (vej, husnummer, postnummer) fra OpenStreetMaps adressedata. En adresse, der ikke findes, gemmes ikke.
- **Døgnrapport på hrc-fotos.dk** (`supabase/functions/doegn-wp`): hver morgen laves en side for i går under hrc-fotos.dk/doegnrapport/. Kræver hemmelighederne `WP_BRUGER` og `WP_APP_KODE` (WordPress-programadgangskode) i Supabase → Edge Functions → Secrets.
- **AdSense**: klar til aktivering – se afsnittet **AdSense** ovenfor (`config.js` + `ads.txt`). Annoncer vises kun, når døgnrapporten åbnes direkte, ikke i rammen på hrc-fotos.dk.

## Version 15.11–15.20 (risiko, sammenlægning, nyheder)
- **Risikovurdering** (`risiko()` i `faelles.js`): vejr og vind på alle hændelseskort og en sikkerhedsboks i detaljerne for kontor og fotograf: risikoniveau, hvordan hændelsen kan udvikle sig (brand, landbrug, naturbrand, bilbrand, flysikkerhedslanding/standby, højderedning, frigørelse, vand, farlige stoffer) og råd (fx stå vindop for røgen, motorvej, lufthavn).
- **Sammenlægning** (`supabase/sammenlaeg.sql`): knappen "🔗 Læg sammen" og forslag fra `sammen_forslag()` (point for afstand, tid, adresse, vej, gade, station, kategori, bilbrand og tidligere sammenlægninger). Hver sammenlægning gemmes i `sammenlaegninger`, og "Ikke samme" i `ikke_samme`, så forslagene bliver bedre.
- **Nyheder** (`supabase/nyhedsfeed.sql`): feeds i `nyhedsfeeds`, artikler i `nyhedsartikler`. `er_112_nyhed()` filtrerer, `nyhed_kobl_auto()` kobler automatisk ved mindst 5 point, `nyhed_kobl()` kobler i hånden. Nye feeds lægges ind i tabellen `nyhedsfeeds`.
- **Udkald til akuthjælper** står på kontorets ignorér-liste (Pushover → Sprunget over) og oprettes ikke.

## Version 15.30 (ODIN og vejr fra flere kilder)
- **ODIN** (`supabase/odin.sql`): `odin_kilder` har adresserne (http://www.odin.dk/RSS/RSS.aspx?beredskabsID=0 og =0000). Kun http virker, og ODIN afviser forespørgsler med ekstra headers. Nye alarmer sendes til Edge Function `pushover` som webhook (app "ODIN") og tolkes som Mast/Pf-upload. Alarmer, Fotovagt allerede har fra en anden kilde, springes over. Kildeangivelse til ODIN står i døgnrapporten (krav fra Beredskabsstyrelsen).
- **Vejr** (`supabase/vejr2.sql`): `haendelser.vejr` har `prognose` (met.no), `obs` (DMI, nærmeste station inden for 30 km) og samlede felter, hvor DMI-målingen vinder for vind, stød, retning, temperatur og fugt. DMI-farevarsler i `vejrvarsler` (MeteoAlarm hvert 15. minut).
- **adsb.lol-nøgle**: Supabase → SQL Editor: `update intern set adsb_noegle = '<nøglen>' where id = 1;` – så hentes flåden oftere, når noget er i luften (stadig med døgnkvote). **adsb.fi** hentes som supplement/failover.

### FlyItalyADSB (version 15.43)
adsb.lol og adsb.fi har huller i lav højde i dele af Jylland (fx Skive-basen, DOC04). FlyItalyADSB har modtagere dér og bruges som tredje kilde, når der ligger en nøgle.
1. **Kør SQL'en**: Supabase → SQL Editor → indsæt hele `supabase/helikopter.sql` → **Run**. (Tilføjer kolonnen `intern.fia_noegle` og kilden *FlyItalyADSB* i `heli_kilder`.)
2. **Læg nøglen ind** (i SQL Editor – aldrig i koden eller i en chat):
   `update intern set fia_noegle = 'DIN-NØGLE' where id = 1;`
3. **Tjek efter 3–5 minutter**:
   `select navn, sidst_ok, fejl, kald_antal from heli_kilder order by id;`
   *FlyItalyADSB* skal have en frisk `sidst_ok` og ingen `fejl`. `HTTP 401` = forkert nøgle, `HTTP 403` = boksen er for stor til planen, `HTTP 429` = for mange kald.
4. **Slå fra igen**: `update intern set fia_noegle = null where id = 1;`

Ét kald henter alle fly i boksen 54,4–57,9° N / 7,8–15,4° Ø (halv diagonal ca. 310 km, under Free-planens 500 km). Det sker hvert 1.–3. minut: højst ca. 43.000 kald om måneden mod Free-planens 300.000. Kendte Doc-maskiner genkendes på hex, også når de flyver som SHW… eller uden kaldesignal. Data er CC BY-SA 4.0 og krediteres på kortet og i HEMS-fanen.
