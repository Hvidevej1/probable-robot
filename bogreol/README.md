# Ex Libris – Marlenes bogreol

*Ex libris* betyder "fra bøgerne tilhørende" – den lille mærkat man sætter inde i sine bøger.

Webapp til at holde styr på sine bøger: hvad står på reolen, hvad er læst, hvad vil man læse, og hvad ønsker man sig – også bøger, der ikke er udkommet endnu.
Appen er almindelige websider uden byggetrin og ligger i sin egen mappe (`bogreol/`). Den deler intet med Vores medicin og Fotovagt: eget Vercel-projekt, eget domæne og egen database.

**Adresse (når den er lagt op):** https://exlibris.hrc-fotos.dk · admin: https://exlibris.hrc-fotos.dk/admin.html

## Status for opsætningen
- **Vercel:** projektet `exlibris` (Root Directory `bogreol`). Domænet `exlibris.hrc-fotos.dk` følger grenen `claude/bogreol-app-user-management-8tbcju`.
- **DNS (Simply):** CNAME `exlibris` → `cname.vercel-dns.com`.
- **Database:** mangler. Supabase-kontoen har allerede 2 gratis projekter (grænsen). Indtil databasen er klar, kører siden i **demo**: alt gemmes kun i browseren.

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

## Admin-dashboard (`admin.html`)
Kun for brugere med rollen **admin** (link i menuen ☰).
- **Oversigt:** antal brugere, aktive, ventende invitationer og bøger i alt.
- **Brugere:**
  - Opret en ny bruger: navn, e-mail og rolle. Personen får en mail og vælger selv adgangskode.
  - Skift rolle (bruger/admin), omdøb og fjern brugere. Når en bruger fjernes, slettes vedkommendes bøger også.
  - Send en invitation igen, eller slet den.
- **Rapporter:** brugeroversigt med antal bøger, læst, ønsker osv., aktivitet (sidst logget ind/aktiv) og invitationer – som CSV eller PDF.

**Roller:** `admin` styrer brugere. `bruger` har sin egen reol. Alle har deres egen private reol – admin ser kun tal, aldrig andres bogtitler. Databasen håndhæver det (Row Level Security), ikke kun appen.
Kun inviterede e-mails kan få en konto, og den sidste admin kan ikke fjernes.

## Prøv den uden opsætning
Står felterne i `config.js` tomme – eller tilføjer man `?demo` til adressen – kører appen i demo, og alt gemmes kun i browseren.

## Opsætning
1. **Database (Supabase):** Ex Libris skal have sit **eget** Supabase-projekt (region Frankfurt), så den ikke rører de andre apps.
   - Kør `supabase/opsaetning.sql` i *SQL Editor*. Ret først `RET_MIG@eksempel.dk` nederst til den første admins e-mail.
   - *Authentication → Sign In / Providers:* slå "Allow new users to sign up" fra. Invitationerne virker stadig.
   - *Authentication → URL Configuration:* Site URL `https://exlibris.hrc-fotos.dk`, og tilføj den også under Redirect URLs.
   - Opret den første admin under *Authentication → Users → Invite user* med e-mailen fra trin 1.
   - Kopiér *Project URL* og *publishable key* ind i `config.js`.
2. **Brugerstyring (Edge Function):** læg `supabase/functions/brugere` op – `supabase functions deploy brugere --no-verify-jwt` – og sæt hemmeligheden `EXLIBRIS_URL=https://exlibris.hrc-fotos.dk`.
3. **Vercel:**
   - Nyt projekt **exlibris** fra dette repository, med *Root Directory* `bogreol` og *Framework* "Other" (intet byggetrin).
   - Tilføj domænet `exlibris.hrc-fotos.dk`.
4. **DNS hos Simply:** CNAME `exlibris` → `cname.vercel-dns.com`. Det rører ikke hrc-fotos.dk, vagt eller medicin.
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
