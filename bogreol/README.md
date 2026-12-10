# Hyldest – Marlenes bogreol

*Hyldest* – et ordspil på **hylde** og **hyldest**: hendes egen hylde og en hyldest til bøgerne.

Webapp til at holde styr på sine bøger: hvad står på reolen, hvad er læst, hvad vil man læse, og hvad ønsker man sig – også bøger, der ikke er udkommet endnu.
Appen er almindelige websider uden byggetrin og ligger i sin egen mappe (`bogreol/`). Den deler intet med Vores medicin og Fotovagt: eget Vercel-projekt, eget domæne og egen database.

**Adresse (når den er lagt op):** https://hyldest.hrc-fotos.dk · admin: https://hyldest.hrc-fotos.dk/admin.html

## Status for opsætningen
- **Vercel:** projektet `hyldest` (Root Directory `bogreol`) med domænet `hyldest.hrc-fotos.dk`. Produktionsgren: `claude/bogreol-app-user-management-8tbcju`, så hver push udrulles automatisk.
- **DNS (Simply):** CNAME `hyldest` → `cname.vercel-dns.com`. Den midlertidige `exlibris`-post er fjernet igen.
- **Database:** Supabase-projektet **Hyldest** (`ebpdaxkrquuffagmjgqt`, Frankfurt) har tabeller, adgangsregler og Edge Function `brugere`. For at frigøre pladsen blev *medicin app*-projektet pauset den 29. nov. 2026; det kan startes igen i Supabase.
- **Brugere:** den første admin og Marlene indsættes i databasen ved opsætningen. E-mails lægges aldrig i dette repository.

## Sikkerhed
- Hver bruger ser kun sine egne bøger (Row Level Security på alle tabeller). Admin kan åbne en brugers reol (Admin → Brugere → **Åbn reol**) og gemme eller rette for brugeren. Alle admin-rettelser logges og kan ses under Rapporter → **Admin-rettelser**. Brugerne kan ikke se loggen.
- Kun inviterede e-mails kan få en konto. Det tjekkes i databasen, når kontoen oprettes, også hvis offentlig tilmelding ved en fejl er slået til.
- Brugere kan kun rette deres navn. Rollen kan kun ændres af en admin, og den sidste admin kan ikke fjernes.
- Det delte ønskelistelink er et tilfældigt token på 144 bit, som databasen laver. Det giver kun adgang til listen "ønskes købt".
- Edge Function `brugere`:
  - kræver admin og svarer kun appens egen adresse (CORS),
  - giver kun et reserve-loginlink til konti, der aldrig har været logget ind.
- Grænser i databasen: covers skal være `https:` eller små billeder (højst 400 kB), og der er længdegrænser på tekster.
- Hjemmesiden:
  - streng Content-Security-Policy: kun egne scripts, ingen inline-scripts,
  - HSTS, `X-Frame-Options: DENY` og `noindex`,
  - kamera kun for siden selv,
  - SQL-filer og noter udgives ikke (`.vercelignore`).
- Husk i Supabase:
  - slå offentlig tilmelding fra,
  - sæt minimum 8 tegn på adgangskoder og slå "Secure password change" til,
  - sæt Site URL og Redirect URLs til `https://hyldest.hrc-fotos.dk`.

## Bruger-dashboard (`index.html`)
- **Oversigt:** tal for reolen, læste, ønsker at læse og ønskes købt. Viser også bøger i gang, næste i køen, kommende udgivelser, senest tilføjet og genveje til rapporter.
- **Søgning** i toppen: titel, forfatter, serie, forlag, tags, noter eller ISBN – på tværs af alt. Findes bogen ikke, kan man søge den frem og tilføje den.
- **Reolen:** bøger man ejer, med filtrene ulæste, vil læse, læste og lånt.
- **Ønsker at læse:** læsekøen og "Læser nu" med en ✓ Færdig-knap. "🎲 Vælg for mig" trækker en tilfældig ulæst bog fra reolen.
- **Ønskes købt:** ønskelisten. "Kommer snart" står med udgivelsesdato og nedtælling, "Kan købes nu" for sig. Listen kan deles med et hemmeligt link (💌), som familien kan åbne uden login.
- **Læst:** pr. år, med dato, stjerner, antal bøger, sider og gennemsnit.
- **Rapporter:** hele reolen, læste bøger (vælg periode), ønsker at læse, ønskes købt, læsestatistik pr. år, forfattere og fuldt udtræk.
  Alle kan hentes som **regneark (CSV, åbner i Excel)** eller **udskrives / gemmes som PDF**.

### Tilføj en bog
1. **Scan stregkoden** bag på bogen med telefonens kamera. På iPhone bruges en indbygget læser (`vendor/`), der ikke henter noget udefra.
2. **Skriv ISBN** – virker også med en USB- eller Bluetooth-stregkodelæser.
3. **Søg på titel eller forfatter** – også bøger, der ikke er udkommet endnu.
4. **Opret manuelt** – med eget billede af forsiden taget med telefonen.

Titel, forfatter, forlag, udgivelsesdato, udgave, format, sider, serie, beskrivelse og cover hentes fra **Google Books** og **Open Library**. Der sendes kun ISBN eller søgeord – aldrig brugerdata.
Har man bogen i forvejen, siger appen det med det samme. Det er praktisk i boghandlen. "Gem og scan næste" gør det hurtigt at registrere en hel hylde.
Under "Mange på én gang" kan man indsætte en liste med ISBN.

### Katalog og forslag
- **Fælles katalog** over forfattere, værker og udgaver (`supabase/katalog.sql`). Hver bog, der gemmes, kommer i kataloget, og hvert ISBN-opslag hos en boghandel gemmes. Samme bog slås derfor aldrig op i butikken igen, hvilket er vigtigt, fordi butikkerne blokerer gentagne automatiske opslag. Kataloget indeholder kun bogdata, ingen persondata.
- **Forslag, mens man skriver** i "Tilføj bog" og under titlen, når man opretter manuelt. De kommer fra kataloget (tåler stavefejl) og Google Books.
- **✨ AI-forslag** tolker løse beskrivelser ("bog med lavendel og et slot i Frankrig") og stavefejl. Den slår kun til af sig selv ved mange ord eller ingen hits, ellers via knappen "Spørg AI". Hvert AI-forslag kontrolleres mod kataloget eller Google, før det vises. Det kræver hemmeligheden `ANTHROPIC_API_KEY` under Edge Functions → Secrets. Appen har en månedlig forbrugsgrænse (standard $3, styres under Admin → AI-forbrug). Når grænsen er nået, ser brugeren "Kontakt en admin", mens katalog/Google stadig virker. Visuel vejledning: `ai-opsaetning.html`.
- **Udfyld fra kataloget:** når man åbner en bog, tilbyder appen de oplysninger, kataloget har, men bogen mangler. Bogens egne oplysninger røres ikke.
- **Kilder, der er undersøgt:**
  - bibliotek.dk og bibliotekernes hjemmesider bruger DBC's FBI-API, som kræver en klientadgang fra DBC Digital. Den kan kobles på, hvis I får en.
  - Saxo og isbnsearch.org blokerer automatiske opslag.
  - ISBNdb kræver betalt abonnement.

## Admin-dashboard (`admin.html`)
Kun for brugere med rollen **admin** (link i menuen ☰).
- **Oversigt:** antal brugere, aktive, ventende invitationer og bøger i alt.
- **Brugere:**
  - Opret en ny bruger: navn, e-mail og rolle. Personen får en mail og vælger selv adgangskode.
  - Skift rolle (bruger/admin), omdøb og fjern brugere. Når en bruger fjernes, slettes vedkommendes bøger også.
  - Send en invitation igen, eller slet den.
- **Rapporter:** brugeroversigt med antal bøger, læst, ønsker osv., aktivitet (sidst logget ind/aktiv) og invitationer – som CSV eller PDF.

**Roller:** `admin` styrer brugere. `bruger` har sin egen reol. Alle har deres egen reol, som andre brugere ikke kan se. Admin kan åbne en brugers reol for at gemme eller rette, og hver rettelse logges. Databasen håndhæver det (Row Level Security), ikke kun appen.
Kun inviterede e-mails kan få en konto, og den sidste admin kan ikke fjernes.

## Prøv den uden opsætning
Står felterne i `config.js` tomme – eller tilføjer man `?demo` til adressen – kører appen i demo, og alt gemmes kun i browseren.

## Opsætning
1. **Database (Supabase):** Hyldest skal have sit **eget** Supabase-projekt (region Frankfurt), så den ikke rører de andre apps.
   - Kør `supabase/opsaetning.sql` i *SQL Editor*. Ret først `RET_MIG@eksempel.dk` nederst til den første admins e-mail.
   - *Authentication → Sign In / Providers:* slå "Allow new users to sign up" fra. Invitationerne virker stadig.
   - *Authentication → URL Configuration:* Site URL `https://hyldest.hrc-fotos.dk`, og tilføj den også under Redirect URLs.
   - Opret den første admin under *Authentication → Users → Invite user* med e-mailen fra trin 1.
   - Kopiér *Project URL* og *publishable key* ind i `config.js`.
2. **Brugerstyring (Edge Function):** læg `supabase/functions/brugere` op – `supabase functions deploy brugere --no-verify-jwt` – og sæt hemmeligheden `HYLDEST_URL=https://hyldest.hrc-fotos.dk`.
3. **Vercel:**
   - Nyt projekt **hyldest** fra dette repository, med *Root Directory* `bogreol` og *Framework* "Other" (intet byggetrin).
   - Tilføj domænet `hyldest.hrc-fotos.dk`.
4. **DNS hos Simply:** CNAME `hyldest` → `cname.vercel-dns.com`. Det rører ikke hrc-fotos.dk, vagt eller medicin.
5. Valgfrit: virker bogopslag dårligt (Googles grænse uden nøgle), kan der lægges en Google Books API-nøgle i `config.js`. Begræns den til domænet.

## Filer
- `index.html`, `app.js`: bruger-dashboard
- `admin.html`, `admin.js`: admin-dashboard
- `store.js`: login og data, enten Supabase eller demo i browseren
- `isbn.js`: ISBN-kontrol og opslag
- `faelles.js`: datoer, covers, CSV og udskrift
- `style.css`: udseende, også til mørk tilstand og udskrift
- `supabase/opsaetning.sql`: tabeller, roller og adgangsregler
- `supabase/functions/brugere`: invitation og fjernelse af brugere
- `vendor/`:
  - Supabase-klient 2.119.0
  - stregkodelæser `barcode-detector` 3.2.2 med `zxing-wasm` 3.1.3 lagt lokalt
