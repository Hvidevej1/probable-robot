# Vejdirektoratets Datex II-feed til Fotovagt

Vejledning til at hente uheld fra Vejdirektoratet, så Fotovagt kan lukke en hændelse, når uheldet er ophørt, også selvom Pushover ikke har sagt det.

Tjekket 15. december 2026 mod Dataudvekslerens egne sider. Knapper og adresser kan flytte sig. Hvis et trin ikke ligner det, der står her, så stop og skriv til vd@vd.dk.

Koden ligger i `fotovagt/supabase/functions/vejdirektoratet/`. Databasen kalder den hvert minut, når `fotovagt/supabase/datex.sql` er kørt, og funktionen er lagt op. Pushover kører videre ved siden af.

## Hvad I får, og hvad I ikke får

Feedet er Vejdirektoratets egne trafikmeldinger. Det dækker statsvejene og Storebæltsbroen: motorvej, uheld, tabt gods, vind på broer og lignende.

Det dækker ikke alle 112-alarmer i byen. En brand på en villavej kommer stadig kun ind via Pushover. Feedet er et supplement til de uheld, Trafikcentret selv har registreret.

Dataene er gratis. Der er ikke et kreditkort. Selve filen kan alligevel ikke hentes anonymt. Et kald uden nøgle svarer **401**. Nogen med adgang skal derfor lave en servicekonto én gang. Du behøver ikke selv have MitID Erhverv.

## Hvad kræver erhvervs-MitID, og hvad gør ikke

Tjekket 15. december 2026 på [Vejdirektoratets vejledning](https://du-portal-ui.dataudveksler.app.vd.dk/guides?locale=da) og deres offentlige hjælpesider.

**Kræver MitID Erhverv**

- Den login-vej, Vejdirektoratet beskriver for danske brugere: **MitID / eID** og derefter MitID Erhverv.
- Knappen **Opret datasæt**. Den er til folk, der selv vil udgive data. Fotovagt skal ikke det. Siden siger direkte, at MitID Privat ikke kan se den knap.
- At høre til en virksomheds organisation automatisk. Det sker kun med MitID Erhverv.

**Kan gøres uden dit eget erhvervs-MitID**

- Se uheld på kortet [trafikinfo.dk](https://www.trafikinfo.dk). Det er til mennesker i en browser. Fotovagt kan ikke bruge den side som datafeed.
- Bede en kollega, bogholder eller en anden med MitID Erhverv om at lave servicekontoen. Det er den vej, der virker, når du kun har MitID Privat. Personen skal kun logge ind én gang. Bagefter kører Fotovagt på de nøgler, de giver dig.
- Skrive til **vd@vd.dk** og bede dem knytte en servicekonto til datasæt 1206, hvis knappen **Tilknyt** mangler. Telefon: 72 44 33 33. Dataforvalteren på feedet står på datasættets side. 15. december 2026 var det Christian Rantzow von Huth, crvh@vd.dk.

**Findes ikke**

- Et åbent download uden login. Adressen til datasæt 1206 svarer 401 uden nøgle.
- En særlig "privatperson-konto", der giver program-adgang uden om MitID. Vejdirektoratet opretter ikke MitID for jer.
- Login som udlænding uden eID. Den vej er kun for folk, der ikke er danske. Den skal ikke bruges som omvej.

MitID Privat kan godt være nok til at *se* siden, når man er logget ind. Vejdirektoratets egen FAQ omtaler brugere, der er logget ind med MitID Privat. De må bare ikke udgive datasæt. Om **Profil → Servicekonti** og knappen **Tilknyt** virker med privat MitID, står ikke klart på den offentlige side. Prøv det kun som et forsøg. Regn med kollega-vejen, hvis knapperne mangler.

## 1. Få en konto uden selv at have MitID Erhverv

Dataudveksleren er Vejdirektoratets side til trafikdata. Den hedder også NAP.

### Vej A. En kollega med MitID Erhverv (den sikre vej)

1. Find én person, der kan logge ind med MitID Erhverv. Det kan være en kollega, en bogholder eller en anden i firmaet. Det behøver ikke være dig.
2. Personen åbner [https://du-portal-ui.dataudveksler.app.vd.dk/](https://du-portal-ui.dataudveksler.app.vd.dk/).
3. Personen trykker på login og vælger **MitID / eID**, og logger ind med **sit** MitID Erhverv.
4. Første gang spørger siden om navn, e-mail, telefon og vilkår. Personen udfylder det og gemmer.
5. Personen er inde, når deres navn og menuen **Profil** er synlig.
6. Personen laver servicekontoen i afsnit 3 og sender dig kun disse ting, et sikkert sted (ikke i en åben chat og ikke i git): Client ID, adgangskode, Token URL, Tenant ID og Download URL.

Du bruger ikke deres MitID bagefter. Nøglerne er til programmet.

### Vej B. Prøv selv med MitID Privat

1. Åbn samme adresse.
2. Tryk på login. Vælg **MitID / eID**.
3. Log ind med dit almindelige MitID, hvis siden tilbyder det.
4. Se efter menuen **Profil** og punktet **Servicekonti**.

Det er i orden, hvis du kommer ind og kan se **Servicekonti**. Så fortsætter du selv med afsnit 3.

Det er også i orden, hvis login afvises, eller **Servicekonti** og **Tilknyt** mangler. Så er det ikke en fejl hos dig. Gå tilbage til vej A, eller skriv til vd@vd.dk og bed dem om læseadgang til datasæt 1206 for en privat bruger.

Du skal ikke oprette MitID Erhverv for at komme videre, medmindre du selv vil eje loginnet.

## Besked til support

Send den til **vd@vd.dk**. Skriv emnet i emnefeltet. Kopier teksten herunder, og byt de tre linjer i klammer ud med dit navn, dit telefonnummer og din e-mail.

Emne: Adgang til datasæt 1206 med MitID Privat

```
Kære Vejdirektoratet

Jeg har kun almindelig MitID Privat og ikke MitID Erhverv.

Jeg vil gerne hente data fra datasættet "Traffic Events from the Danish Road Directorate (snapshot)", nummer 1206, i formatet Datex II. Dataene skal bruges i Fotovagt, som er et internt værktøj. Det følger uheld på statsvejene og Storebælt og lukker en hændelse, når uheldet er ophørt. Dataene bliver ikke solgt videre.

Jeg har tre spørgsmål:

1. Kan MitID Privat bruges til at oprette en konto og hente data fra datasæt 1206?
2. Hvad kræves der for at få den adgang?
3. Findes der en servicekonto-løsning for privatpersoner, så et program kan hente feedet?

På forhånd tak for hjælpen.

Venlig hilsen
[dit navn]
[dit telefonnummer]
[din e-mail]
```

## 2. Vælg det rigtige feed

I skal ikke oprette et nyt datasæt. I skal hente et, Vejdirektoratet allerede udgiver.

Brug dette:

**Traffic Events from the Danish Road Directorate (snapshot)**  
Side: [https://du-portal-ui.dataudveksler.app.vd.dk/data/1206/overview](https://du-portal-ui.dataudveksler.app.vd.dk/data/1206/overview)  
Nummer: **1206**

Det er uheld og andre trafikale hændelser på **hele det danske statsvejnet**, og Storebæltsbroen er med i den samme fil. I skal ikke hente et ekstra feed for broen. Se afsnittet Storebælt herunder.

Der findes også et større feed, nummer **416**, som hedder *Traffic Events and Road Works*. Det blander uheld med vejarbejde og planlagte arrangementer. Det skal I ikke bruge som det første. Vejarbejde må ikke lukke en Fotovagt-hændelse.

Der findes også et live-feed, der hedder *changes*, og som sender hver ændring med det samme via AMQP (en kø, ikke en almindelig webadresse). Det er sværere at koble på Supabase. Start med snapshot 1206. Det opdateres hvert 60. sekund, og det er nok til at opdage, at et uheld er væk.

På siden for 1206 skal I se:

- Udgiver: Vejdirektoratet
- Datamodel: Datex II
- Tilgængelighed: Offentligt
- Tilstand: Offentliggjort
- Status: Online

Licensen på 1206 er CC BY. Det betyder, at dataene er frie, men I skal nævne Vejdirektoratet som kilde, hvis I viser meldingen videre (for eksempel i døgnrapporten).

## Storebælt

Tjekket 15. december 2026.

Feed 1206 dækker allerede Storebæltsbroen. Vejdirektoratet skriver på datasættets side, at filen er trafikmeldinger fra statsvejnettet i Danmark, **including the Great Belt Bridge (Storebæltsbroen)**. Broen ejes af Sund & Bælt, ikke af Vejdirektoratet, men meldingerne ligger alligevel i den samme Datex II-fil som resten af statsvejene.

"Statsveje" her betyder alle Vejdirektoratets veje i hele landet, ikke et udsnit. Motorveje som E20 over Storebælt er med. Kommunale veje og veje i boligkvarterer er ikke med.

Der er ikke fundet et særskilt, åbent uhelds-API fra A/S Storebælt eller Sund & Bælt. På storebaelt.dk ligger der årlige trafiktællinger (hvor mange biler der kørte over). Det er ikke live-uheld, og det kan ikke lukke en hændelse i Fotovagt.

Derfor skal Fotovagt ikke hente et feed ved siden af 1206 for broens skyld. Samme funktion, samme fil, højst én gang i minuttet. Et uheld på Storebælt matches som ethvert andet uheld i filen (vej E20, placering ved broen). Når det uheld forsvinder fra næste fil, lukkes den matchende hændelse. Vindvarsler på broen er ikke et uheld og må ikke lukke en fotoopgave.

Det større feed 416 indeholder også Storebælt, men blandet med vejarbejde. Det skal stadig ikke bruges.

## 3. Få adgang: servicekonto, adresse og login

Trinnene herunder klikkes af den, der er logget ind. Det er kollegaen med MitID Erhverv, eller dig selv, hvis MitID Privat viste **Servicekonti**.

Selve filen kan ikke hentes uden login. Et kald uden nøgle til adressen nedenfor svarer **401** og beder om `Bearer`. Det er tjekket 15. december 2026.

### 3a. Lav en servicekonto

En servicekonto er et brugernavn til programmet, ikke til et menneske. Fotovagt skal bruge den, når den henter feedet.

1. Tryk på **Profil**.
2. Tryk på **Servicekonti**.
3. Kontoen til feed 1206 er allerede oprettet. Kontonavnet er **fotovagt.hrc-fotos.dk**. Det er den konto, Fotovagt skal bruge. Lav ikke en ny, medmindre koden til den er væk.
4. Tryk på **Opret**, kun hvis I skal lave en ny.
5. Siden viser en adgangskode. Skriv den ned med det samme. Den kan ikke hentes frem igen. I kan se den én gang ved at trykke på øjet. Mister I den, skal I lave en ny servicekonto og koble den på feedet igen.
6. Vent et par minutter. Kontoen laves i et andet system. Lige efter oprettelsen kan den godt mangle på listen.

Kontonavnet er stadig **fotovagt.hrc-fotos.dk**. Det er navnet på kontoen, ikke koden.

Hans har også fået et **servicekonto-ID**. Det er det samme som **Client ID**. Det er den værdi, der skal gemmes som hemmeligheden `VD_CLIENT_ID`. Den genererede kode gemmes som `VD_CLIENT_SECRET`. Begge er hos Hans nu og skal ind i Secrets med det samme. Ingen af værdierne må stå i denne fil, i chatten eller i git.

### Hvor koden og Client ID skal ligge

Fotovagt har ingen `.env`-fil i projektet. Hemmeligheder til serveren lægges samme sted som de andre, for eksempel `FOTOVAGT_SECRET` og `WP_APP_KODE`:

1. Åbn Supabase-projektet for Fotovagt.
2. Gå til **Edge Functions → Secrets**.
3. Opret `VD_CLIENT_SECRET`. Indsæt den genererede kode som værdi.
4. Opret `VD_CLIENT_ID` ved siden af. Indsæt servicekonto-ID'et. Det er det samme som Client ID.
5. Opret `VD_TENANT_ID`. Indsæt Tenant ID fra boksen **Service** på datasæt 1206. Uden den kan programmet ikke logge ind. Adgangskoden og Client ID er ikke nok.

Læg alle tre ind nu. Koden kan ikke hentes frem igen hos Vejdirektoratet. Er den ikke gemt i Secrets, og øjet på Dataudveksleren er lukket, skal der laves en ny servicekonto. Client ID kan som regel ses igen under Profil → Servicekonti, men det skal alligevel ind i Secrets sammen med koden.

### 3b. Knyt kontoen til datasæt 1206

1. Åbn datasæt 1206.
2. Find **Modtag adgang** (på engelsk: Request access).
3. Knyt servicekontoen **fotovagt.hrc-fotos.dk** til datasættet. I feltet, hvor de beder om en begrundelse, så indsæt teksten herunder.

```
Fotovagt er et internt værktøj for fotografer på statsveje og Storebælt. Vi henter datasæt 1206 højst én gang i minuttet som supplement til Pushover, så vi kan køre ud til uheld og lukke dem, når de er ophørt. Data sælges ikke videre.
```
4. Vælg formatet **Datex II**. Ikke CSV og ikke JSON, hvis de også tilbydes. Fotovagt skal læse Datex II, fordi det er dér, uheldets start og slut står.
5. Tryk på **Service**. Der kommer en boks med disse felter. Gem dem et sikkert sted (ikke i chatten og ikke i git):

| Felt i boksen | Hvad det er |
|---|---|
| Service account ID | Kontoen, I lige har lavet |
| Token URL | Adressen, I spørger for at få en kortvarig nøgle |
| Tenant ID | Skal med, når I beder om nøglen |
| Download URL | Adressen, I henter selve uheldslisten fra |
| Client ID | Det samme som servicekonto-ID. Gemmes som `VD_CLIENT_ID`. Kontonavnet fotovagt.hrc-fotos.dk er ikke denne værdi. |
| Adgangskode | Den, I skrev ned ved oprettelsen |

Den kendte download-adresse for snapshot er:

`https://distribution.dataudveksler.app.vd.dk/api/dataset/1206/latest/DatexII`

Brug alligevel den **Download URL**, boksen viser. Hvis Vejdirektoratet flytter den, er det boksens adresse, der gælder.

### 3c. Sådan logger programmet ind

Det hedder OAuth 2.0, client credentials. I hverdagssprog: programmet bytter Client ID og adgangskode til en nøgle, der kun virker en kort tid. Nøglen sendes med, hver gang listen hentes.

1. Send et POST til Token URL med Client ID, adgangskode og Tenant ID, som boksen beskriver.
2. Svaret indeholder et `access_token`.
3. Hent Download URL med headeren `Authorization: Bearer` og det token.

Basic Auth (brugernavn og adgangskode direkte på hvert kald) findes også i boksen. Vejdirektoratet skriver, at den kun er til lokale kortprogrammer som QGIS. Fotovagt skal bruge Bearer-nøglen.

I kan prøve i browseren, mens I er logget ind: under Modtag adgang, vælg Datex II, og tryk **Download**. I skal få en XML-fil. Den starter med noget i retning af `SituationPublication`. Ser I en login-side eller en tom fejl, er servicekontoen ikke knyttet til datasættet endnu.

Det gamle nøgle-API på `nap.vd.dk` og `data.vd-nap.dk` skal I ikke bruge. Det er en ældre indgang. Den nye indgang er Dataudveksleren.

## 4. Sådan kan det kobles på Fotovagt

Pushover bliver allerede hentet af en Edge Function (en lille funktion på Supabase), som databasen kalder med få sekunders mellemrum. Se `fotovagt/supabase/functions/pushover/` og `fotovagt/supabase/pushover-cron.sql`. Vejdirektoratet skal ind ad samme dør, men sjældnere.

Sådan er det bygget:

1. Ny funktion: `fotovagt/supabase/functions/vejdirektoratet/`.
2. Hemmelighederne lægges som Supabase Secrets, ikke i koden: Client ID, adgangskode, Token URL, Tenant ID og Download URL. Samme mønster som `FOTOVAGT_SECRET` på Pushover-funktionen.
3. Databasen kalder funktionen én gang i minuttet med `{ "hent": true }` og headeren `x-fotovagt-secret`, ligesom jobbet `hent-pushover`. Ikke hvert 15. sekund. Feedet skifter alligevel kun hvert minut.
4. Funktionen henter Datex II-filen og laver hændelser for uheld, havarerede køretøjer, tabt gods, genstande på vejen og kø. Vind, vejarbejde og rene spor-beskeder springes over.
5. Hvert uheld har et fast id (`situation id`). Det gemmes i tabellen `vd_uheld` sammen med Fotovagt-hændelsen.
6. Ligger den samme ulykke allerede som en åben hændelse fra Pushover (samme vej og tæt på), knyttes feedet til den. Ellers oprettes en ny hændelse. To lige gode kandidater knyttes ikke, så den forkerte ikke bliver lukket.
7. Ophør er ikke det danske ord "ophørt" i filen. Uheldet er slut, når ét af disse sker:
   - uheldets id er væk i næste fil, efter det har været med, eller
   - `validityStatus` er `suspended`, eller
   - `overallEndTime` ligger i fortiden.
8. Et sluttidspunkt ude i fremtiden er kun et gæt ("forventes ophørt"). Det må ikke lukke hændelsen. Det er samme regel som i Pushover-parseren: ordet ophørt lukker, "forventes ophørt" gør ikke.
9. Når det er et rigtigt ophør, og der er en matchende hændelse med status `ny`, `taget` eller `ankommet`: sæt status til `afsluttet`, sæt `afsluttet_tid`, og sæt fotografen på den hændelse til `ledig` med `haendelse_id` tom. Skriv i logbogen: `lukket: Vejdirektoratet meldte uheldet ophørt`. Det er den samme virkning som Pushover-ophør i `pushover/index.ts`: hændelsen forsvinder fra fotografens aktive liste på kontorets enhed, og kontoret beholder den som afsluttet.
10. En ny hændelse fra feedet får kilden Vejdirektoratet. Pushover opretter stadig sine egne hændelser og lukker stadig, når beskeden siger "ophørt".

Live-køen (AMQP, feedet der hedder *changes*) passer dårligt til en Edge Function. Funktionen vågner, svarer og slukker. En kø skal have et program, der bliver ved med at lytte. Snapshot hvert minut rammer det, Fotovagt har brug for, uden den ekstra maskine.

## 5. Begrænsninger

Der er ikke fundet et offentligt tal for, hvor mange kald I må lave i minuttet. Det, der står fast, er:

- Snapshot-filen opdateres **hvert 60. sekund**. At hente oftere giver den samme fil igen.
- Hent derfor **højst én gang i minuttet**. Genbrug Bearer-nøglen, indtil den udløber, i stedet for at logge ind på hvert kald.
- Et kald uden nøgle får **401**. Det er ikke en rate limit. Det er manglende login.
- Edge Functionen bør være færdig på få sekunder. Filen er ét samlet download, ikke hundrede små kald.
- Dækningen er **hele statsvejnettet i Danmark plus Storebælt**, i den samme fil 1206. Uheld på kommunale veje og i boligkvarterer er der som regel ikke. Der er ikke et ekstra feed, I skal hente for broen. Fra 1. oktober 2026 er kommunale vejarbejder taget ud af det store blandede feed 416. Uhelds-feedet 1206 var allerede Vejdirektoratets meldinger plus Storebælt.
- De fleste rækker i det store feed 416 er vejarbejde, ikke uheld. Derfor bruges 1206.
- Ophør ses ved, at uheldet **forsvinder eller får en slut-tid**, ikke ved en dansk sætning. En manglende fil (netværksfejl, 401, 500) må ikke tolkes som "alle uheld er ophørt". Luk kun, når I har hentet en gyldig fil, og det konkrete id mangler i den.
- To uheld på samme motorvej kan ligne hinanden. Match kun, når vej og afstand passer, på samme måde som Pushover allerede gør. Hellere lade en hændelse stå åben end lukke den forkerte.
- Adgangskoden til servicekontoen kan ikke nulstilles. En mistet kode betyder en ny konto og et nyt abonnement.
- CC BY: nævn Vejdirektoratet, hvis meldingen vises for andre end jer selv.

## Kort liste, når det virker

- En person med MitID Erhverv (dig, hvis privat MitID viste Servicekonti, ellers en kollega) har lavet servicekontoen. Du behøver ikke selv have erhvervs-MitID.
- Datasæt 1206 står som Online og Offentliggjort.
- Servicekontoen **fotovagt.hrc-fotos.dk** er knyttet til 1206.
- Servicekonto-ID og Client ID er den samme værdi. Den ligger som `VD_CLIENT_ID`. Den genererede kode ligger som `VD_CLIENT_SECRET`. Begge skal ind under Supabase → Edge Functions → Secrets med det samme. Kontonavnet fotovagt.hrc-fotos.dk er kun navnet. Ingen af værdierne står i en fil.
- Download i browseren giver en Datex II-fil med `SituationPublication`.
- Client ID, adgangskode, Token URL og Download URL ligger som hemmeligheder, ikke i kildekoden.
- Fotovagt henter filen højst én gang i minuttet og lukker kun en hændelse, når det matchede uheld reelt er slut.
