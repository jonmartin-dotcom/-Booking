# Transportbooking

Bookingsystem for transportoppdrag. Megleren booker ordrer med avsender, mottaker, kolli (volum og vekt per kolli), dokumenter, pris til kunde og pris til transportør, og tildeler sjåfør eller transportfirma.

- **Ny ordre:** avsender og mottaker hentes fra kontaktboken eller lagres dit automatisk.
- **Ordrer:** alle bookinger med søk, statusfilter, omsetning og margin.
- **Planlegging:** ukeplan med hentinger og leveringer. Dra kort mellom dager og sett lovet leveringsdato på kortet.
- **Kontakter:** firmaer med org.nr., kundenummer og fakturainformasjon.
- **Transportører:** sjåfører og transportfirmaer.
- **Fakturering** (administrator og bookere med faktureringstilgang): velg kunde, huk av ufakturerte ordrer og lag samlefaktura eller enkeltfakturaer (importfil til PowerOffice nå, Unimicro senere).
- **Brukere** (kun administrator): gi nye brukere tilgang og faktureringstilgang.
- **Sjåførapp:** egne sjåfører logger inn på samme adresse fra telefonen og ser bare oppdragene de er tildelt (uten priser). De melder Hentet og Levert, med signatur fra mottaker og bilder. Se [Sjåførapp](#sjåførapp).

Teknikk: React + Vite (statisk nettside), Supabase (Postgres, innlogging og fillagring). Nettsiden ligger gratis på Cloudflare Workers.

## Kostnad

| Tjeneste | Plan | Pris |
| --- | --- | --- |
| Cloudflare Workers | Free: 100 000 forespørsler per dag, statiske filer er gratis | 0 kr |
| Supabase | Free: 500 MB database, 1 GB filer | 0 kr |

Supabase setter gratisprosjekter på pause etter 7 dager uten bruk. Et system som brukes daglig blir ikke satt på pause. Pro-planen (25 USD i måneden) gir daglig backup og mer plass når det trengs.

## Oppsett (første gang, ca. 15 minutter)

### 1. Supabase (database)

1. Lag en konto på [supabase.com](https://supabase.com) og klikk **New project**. Velg region **Europe (Stockholm eller Frankfurt)** og lagre databasepassordet.
2. Åpne **SQL Editor**, lim inn hele innholdet i [`supabase/migrations/20261207000000_init.sql`](supabase/migrations/20261207000000_init.sql) og klikk **Run**. Kjør deretter de to andre filene i `supabase/migrations/` på samme måte, i rekkefølge: [`20261207010000_backfill_profiles.sql`](supabase/migrations/20261207010000_backfill_profiles.sql) gir tilgang til brukere som ble opprettet før databasen var satt opp, og [`20261207020000_grants.sql`](supabase/migrations/20261207020000_grants.sql) gir innloggede brukere tilgang til tabellene (nye Supabase-prosjekter gjør ikke dette automatisk). [`20261207030000_invoicing.sql`](supabase/migrations/20261207030000_invoicing.sql) legger til fakturering.
3. Gå til **Authentication → URL Configuration** og sett **Site URL** til adressen nettsiden får i steg 2 (for eksempel `https://booking.ditt-navn.workers.dev`).
4. Gå til **Project Settings → API** og kopier **Project URL** og **anon public key**.

### 2. Cloudflare Workers (nettsiden)

Repoet har en ferdig `wrangler.jsonc`, så Cloudflare vet hvordan siden bygges.

1. Lag en konto på [cloudflare.com](https://dash.cloudflare.com/sign-up).
2. Gå til **Workers & Pages → Create → Import a repository** og velg dette repoet.
3. Byggeinnstillinger (står normalt riktig av seg selv):
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy`
4. Under **Settings → Variables and secrets** (runtime) legger du inn:
   - `VITE_SUPABASE_URL` = Project URL fra Supabase, for eksempel `https://abcd.supabase.co`
   - `VITE_SUPABASE_ANON_KEY` = publishable/anon key fra Supabase
5. Hver gang koden endres i GitHub, bygges og publiseres siden på nytt automatisk.

### 3. Første bruker

Åpne nettsiden og klikk **Opprett konto**. Den første kontoen blir administrator. Nye brukere etter det må få en rolle under **Brukere** før de kommer inn.

### Eget domene

I Cloudflare: åpne Workeren, **Settings → Domains & Routes → Add → Custom domain**. Husk å oppdatere Site URL i Supabase.

## Eget domene (booking.springnova.no)

Siden ligger fra start på `booking.<konto>.workers.dev`. For en fast adresse som ikke avhenger av kontonavnet kobles workeren til et eget domene. Cloudflare krever at domenet bruker Cloudflare sin DNS (gratisplanen holder).

1. **Legg domenet inn i Cloudflare:** Cloudflare-dashbordet → **Add a domain** → skriv `springnova.no` → velg **Free**. Cloudflare leser inn eksisterende DNS-oppføringer. Sjekk at disse er med (e-post på Google og nettside på Wix):
   - `MX` springnova.no → `aspmx.l.google.com` (1), `alt1`/`alt2.aspmx.l.google.com` (5), `alt3`/`alt4.aspmx.l.google.com` (10)
   - `TXT` springnova.no → `v=spf1 include:_spf.google.com ~all` og `google-site-verification=…`
   - `TXT` _dmarc → `v=DMARC1; p=quarantine`
   - `A` springnova.no → `185.230.63.107` og `CNAME` www → `pointing.wixdns.net`, begge med grå sky (**DNS only**)
2. **Bytt navnetjenere** der domenet er registrert (i dag `ns.datacenter.no` og `ns2.datacenter.no`) til de to Cloudflare viser. Det tar fra noen minutter til noen timer før Cloudflare sier **Active**.
3. **Koble workeren:** Workers & Pages → **booking** → **Settings → Domains & Routes → Add → Custom domain** → `booking.springnova.no`. Cloudflare lager DNS-oppføring og sertifikat selv.
4. **Supabase:** Authentication → URL Configuration: sett **Site URL** til `https://booking.springnova.no` og legg den til under **Redirect URLs** (behold gjerne den gamle workers.dev-adressen der også). Ellers peker lenker i e-poster for registrering og nytt passord til feil sted.

Den gamle `workers.dev`-adressen fortsetter å virke. EDI-adressen blir `https://booking.springnova.no/api/edi?token=<EDI_TOKEN>`, og invitasjonslenker til kundeportalen bruker automatisk adressen siden åpnes på.

## Fakturering: importfil til PowerOffice (frem til Unimicro er koblet til)

Så lenge Unimicro-nøklene ikke er lagt inn i Cloudflare, lager **Fakturer** en Excel-fil (.xlsx) i PowerOffice Go sitt importformat for ordre ([ordreimport](https://hjelpesenter.poweroffice.no/ordreimport-filoppsett)). Samlefaktura gir én ordre per kunde med én linje per oppdrag; enkeltfakturaer gir én ordre per oppdrag. Ordrene føres på avdelingskode **3** (Transport) og merkes som Fakturert i bookingsystemet når filen lages. Filen kan lastes ned igjen fra «Siste fakturaer».

- Hvert oppdrag blir en prislinje («Ordre TO-1004 · 27.11.2026 · 3 kolli, 120 kg») med tekstlinjer for avsender, mottaker og referanse under, slik transportørenes egne fakturaer ser ut.
- Prislinjene bruker produktet **FRAKT** (tjeneste). Ordrer merket **Momsfri importfrakt** på ordreskjemaet bruker produktet **FRAKT-IMPORT**. PowerOffice oppretter produktene ved første import hvis de ikke finnes. Sett salgskonto og MVA på dem etterpå (FRAKT-IMPORT på en avgiftsfri salgskonto). Andre produktkoder kan velges i dialogen.
- Kunden må ha **kundenummer** i kontaktboken. Finnes ikke kundenummeret i PowerOffice, oppretter importen kunden med navn og org.nr. fra kontaktboken (PowerOffice gir den et eget kundenummer og lagrer vårt som ekstern referanse). Ligger kunden allerede i PowerOffice med et annet nummer, bør kundenummeret i kontaktboken rettes til det, så du ikke får dobbel kunde.
- Import i PowerOffice Go: **Regnskap → Import → Standardimport → Velg fil → Last opp → Importer**. Fakturaene ligger da under **Fakturering → Ordre**, der du ser over og sender dem.

## Fakturering i Unimicro

Fakturaene lages i Unimicro for Spring Nova Logistikk AS, på avdelingen **Transport**. Hver ordre blir én fakturalinje med ordrenummer, dato, fra/til, kolli og vekt. Kunden er den som står under «Faktureres til» på ordren. Kunden finnes i Unimicro på **kundenummer**, eller på **org.nr.** hvis kundenummeret ikke finnes der.

Fakturaen bokføres og sendes til kunden med en gang, etter kundens utsendelsesplan i Unimicro (EHF, eFaktura eller e-post). Ordrene i bookingsystemet merkes som Fakturert. Går utsendingen ikke gjennom, ligger fakturaen i Unimicro og siden sier fra.

### Oppsett

1. **Database:** kjør [`supabase/migrations/20261207030000_invoicing.sql`](supabase/migrations/20261207030000_invoicing.sql) i Supabase SQL Editor (også hvis du kjørte en tidligere versjon av filen).
2. **Tilgang:** under **Brukere** huker du av «Kan fakturere» for bookere som skal fakturere. Administratorer kan alltid.
3. **I Unimicro:** lag et produkt for frakt med riktig salgskonto og MVA, og en avdeling som heter **Transport**. Noter produktnummeret.
4. **Utviklerkonto:** registrer deg på [developer.unimicro.no](https://developer.unimicro.no) (logg inn med GitHub). Du får et testselskap med en gang.
5. **Sertifikat:** åpne Terminal på Mac og kjør (lager to filer i mappen du står i):

   ```bash
   openssl req -x509 -newkey rsa:2048 -nodes -keyout unimicro-privat.pem -out unimicro-sertifikat.crt -days 1825 -subj "/CN=Spring Nova booking"
   ```

   `unimicro-sertifikat.crt` lastes opp til Unimicro. `unimicro-privat.pem` er hemmelig og skal bare inn i Cloudflare.
6. **Serverklient:** i Developer Portal åpner du applikasjonen → **Settings**. Velg kategori, huk av **AppFramework** under Access level og lagre. Under **Authentication** lager du en klient av typen **Server** og laster opp `unimicro-sertifikat.crt`. Kopier **Client ID**.
7. **Tilgang til selskapet:** gi applikasjonen tilgang til Spring Nova Logistikk AS i Unimicro, og finn selskapets **CompanyKey** (Unimicro sin integrasjonsstøtte hjelper med dette for produksjon).
8. **Cloudflare:** åpne Workeren **booking → Settings → Variables and secrets** og legg inn:
   - `UNIMICRO_CLIENT_ID`
   - `UNIMICRO_PRIVATE_KEY` (type *Secret*): hele innholdet i `unimicro-privat.pem`
   - `UNIMICRO_COMPANY_KEY`
   - `UNIMICRO_PRODUCT` = produktnummeret fra steg 3
   - `UNIMICRO_PRODUCT_VAT_FREE` = produktnummeret for momsfri importfrakt
   - `UNIMICRO_ENV` = `production` (uten denne går alt til Unimicro sitt testmiljø)
   - Valgfritt: `UNIMICRO_DEPARTMENT` hvis avdelingen heter noe annet enn Transport (navn eller nummer).
   - Valgfritt: `UNIMICRO_SEND` = `invoice` (bokfør, men ikke send) eller `draft` (bare kladd).

Nøklene ligger bare i Cloudflare og brukes av serveren. De sendes aldri til nettleseren og skal ikke inn i GitHub.

## Flere prosjekter på samme sted

Andre nettsider (for eksempel Fortollingsdokumentasjon) legges inn som egne Workers i samme Cloudflare-konto. Supabase-gratisplanen gir to aktive prosjekter.

## Sjåførapp (senere)

Databasen er klar for en sjåførapp:

- Brukere med rollen **Sjåfør** kobles til en transportør under **Brukere**.
- Visningen `driver_orders` viser sjåføren egne oppdrag uten priser.
- Tabellen `order_events` er for statusoppdateringer (hentet, levert), og `order_documents.kind` har `pod` og `photo` for leveringsbevis.

## Utvikling lokalt

```bash
npm install
npx supabase start          # krever Docker, kjører migrasjonen
cp .env.example .env.local  # fyll inn URL og ANON_KEY fra "supabase start"
npm run dev
```

Endringer i databasen legges som nye filer i `supabase/migrations/`.

## Sjåførapp

Egne sjåfører bruker samme nettadresse som bookingsystemet. Når en bruker med rollen **Sjåfør** logger inn, får hen en mobilside med sine oppdrag i stedet for bookingsystemet.

**Oppsett (én gang):** kjør [`supabase/migrations/20261209000000_driver_app.sql`](supabase/migrations/20261209000000_driver_app.sql) i Supabase SQL Editor.

**Ny sjåfør:**
1. Sjåføren åpner nettsiden på telefonen og klikker **Opprett konto**.
2. Under **Brukere** gir du kontoen rollen **Sjåfør**.
3. Sjåføren legger siden til på hjemskjermen, så den åpnes som en app:
   - **iPhone (Safari):** Del-knappen → **Legg til på Hjem-skjerm**.
   - **Android (Chrome):** menyen ⋮ → **Installer app** / **Legg til på startskjermen**.

**Tildele oppdrag:** velg **Egen sjåfør** i ordreskjemaet, eller velg sjåfør rett på kortet i **Planlegging**. Ordren får status Tildelt, og sjåføren ser den med en gang (appen oppdaterer seg hvert 30. sekund og når den åpnes).

**Hva sjåføren gjør:**
- Ser dagens og kommende oppdrag, med adresse (trykk **Naviger**), telefon til kontaktperson, kolli og vekt, beskjed fra kontoret og vedlagte dokumenter.
- **Bekreft henting:** status blir Hentet, med valgfritt bilde og kommentar.
- **Bekreft levering:** mottaker skriver navn og signerer på skjermen, og/eller sjåføren tar bilde. Status blir Levert.
- Signatur og bilder lagres som dokumenter på ordren, og tidspunkt, sjåfør og kommentar vises under **Historikk** i ordren.
- Sjåføren kan angre Hentet/Levert til kontoret har satt ordren til Klar til fakturering.
- **Avvik:** sjåføren melder avvik med faste grunner (ikke hjemme, fant ikke frem, ny leveringsdag avtalt, nektet mottak, skadet gods, mangler kolli, ikke klart for henting, annet), kommentar og bilder. Avviket vises med rødt i Ordrer, på planleggingskortet og øverst i ordren, der du kan markere det som løst. Ny avtalt dag flytter planlagt levering. Levert lukker avviket.
- **Uten nett:** Hentet, Levert og avvik lagres på telefonen først (med signatur og bilder) og sendes automatisk når telefonen har dekning igjen. Sist hentede oppdragsliste vises også uten nett.

Avvik krever i tillegg [`supabase/migrations/20261210000000_driver_deviations.sql`](supabase/migrations/20261210000000_driver_deviations.sql) i Supabase SQL Editor.

## Ruteplanlegging

Under **Planlegging → Ruter** velger kjørelederen en dag og ser alle hentinger og leveringer på kartet, med én farge per sjåfør.

- Dra stoppene i den rekkefølgen sjåføren skal kjøre, eller over til en annen sjåfør. Henting og levering på samme ordre følger alltid samme sjåfør.
- **Foreslå rekkefølge** gir korteste vei uten trafikk (henting alltid før levering). Det er bare et forslag, og du kan dra om etterpå.
- Hver rute har starttid, startadresse, **reserve** (standard 20 %) for kø, stengte veier og hasteoppdrag, tid per stopp, og **tidsvindu** (standard 2 timer) som mottaker kan få i stedet for et eksakt klokkeslett.
- **Se ruten med trafikk i Google Maps** åpner ruten (opptil 10 stopp) i Google Maps, som viser kjøretid med trafikk akkurat nå.
- Sjåførappen viser oppdragene i rekkefølgen kjørelederen har lagt, med stoppnummer og tidsvindu. Selve navigasjonen skjer i Google Maps eller Apple Kart.

Kart og adresseoppslag kommer fra Kartverket (åpne data, gratis, ingen nøkkel). Koordinater lagres i `geo_cache`, så hver adresse slås bare opp én gang. Kjøretidene er anslag ut fra avstand; linjene på kartet er luftlinje.

**Oppsett (én gang):** kjør [`supabase/migrations/20261211000000_routes.sql`](supabase/migrations/20261211000000_routes.sql) i Supabase SQL Editor.

## Kundeportal

Kunder logger inn på samme nettadresse som bookingsystemet. En bruker med rollen **Kunde** får bare kundeportalen: **Ny bestilling** og **Mine ordrer**.

- **Ny bestilling:** avsender er forhåndsutfylt med kundens egen adresse (fra kontaktboken), og adresser kunden har brukt før foreslås når de skriver firmanavn. Gods med L × B × H, volum, vekt og lastemeter som i bookingsystemet, ønsket hente- og leveringsdato, beskjed og vedlegg.
- Ordren kommer inn hos kontoret som **Booket**, merket «Kundeportal» i Ordrer og «Bestilt av kunden» i historikken. Faktureres til er satt til kunden som fraktbetaler. Kontoret setter pris, transportør og sjåfør som vanlig.
- **Mine ordrer:** kunden ser alle ordrene til sitt eget firma med status Mottatt, Planlagt, Hentet og Levert (Klar til fakturering og Fakturert vises som Levert), datoer, gods, egne vedlegg og leveringsbevis fra sjåførappen. Kunden kan kansellere så lenge ordren står som Booket.
- Kunden ser aldri priser, transportør, sjåfør, avvik eller andre kunders ordrer. Dette håndheves i databasen: kunder har ingen tilgang til tabellene, bare til visningene `customer_orders` og `customer_account`, som filtrerer på kunden brukeren er koblet til.
- Ordrer kontoret booker selv vises i portalen når du velger kunden i feltet **Synlig i kundeportalen for** i ordreskjemaet.

**Oppsett (én gang):** kjør [`supabase/migrations/20261214000000_customer_portal.sql`](supabase/migrations/20261214000000_customer_portal.sql) i Supabase SQL Editor.

**Ny kundebruker med invitasjonslenke (enklest):**
1. Åpne firmaet i **Kontakter** og klikk **Lag invitasjonslenke** under Kundeportal, deretter **Kopier lenke**.
2. Send lenken til kunden (e-post, SMS). Kunden ser «Du er invitert til kundeportalen for …», fyller inn navn, e-post og passord, og er koblet til firmaet med en gang. Firmainformasjonen hentes fra kontaktboken.
3. Lenken kan brukes av flere i samme firma. **Lag ny lenke** gjør den gamle ugyldig, og **Stopp lenken** stenger den. Brukere som allerede er registrert beholder tilgangen til du endrer rollen under **Brukere**.
4. Har kunden allerede en konto som venter på tilgang, kan hen åpne lenken og logge inn, så kobles kontoen til firmaet.

**Ny kundebruker uten lenke:** kunden klikker **Opprett konto** (eller du oppretter brukeren i Supabase under **Authentication → Users → Add user**). Under **Brukere** gir du kontoen rollen **Kunde** og velger firmaet. Flere brukere kan kobles til samme firma, og de ser da hverandres ordrer.

## EDI fra kunder (Cargonizer / IFTMIN)

Kunder som booker frakt i Cargonizer (Logistra) eller et annet fraktsystem kan sende oppdragene rett inn i bookingsystemet som EDIFACT IFTMIN. Dette erstatter Frakt24: Gulvhandelen og Sportienda skal sende hit i stedet. Hvert oppdrag blir en ordre med status **Booket**, kunden blir fraktbetaler, og avsender, mottaker, kolli, vekt, mål og sendingsnummer fylles ut. Samme sendingsnummer to ganger fra samme kunde blir ikke en ny ordre. Fanen **EDI** viser alt som er mottatt, også filer som feilet, og hvilken ordre de ble til.

Oppsett:

1. Kjør [`supabase/migrations/20261218000000_edi.sql`](supabase/migrations/20261218000000_edi.sql) i Supabase.
2. I Cloudflare (Workers & Pages → booking → Settings → Variables and secrets), type **Secret**:
   - `SUPABASE_SERVICE_ROLE_KEY` = secret key fra Supabase (Project Settings → API Keys)
   - `EDI_TOKEN` = en lang tilfeldig nøkkel (for mottak over HTTP)
   - `EDI_ALLOWED_FROM` (valgfritt) = e-postadresser eller domener som får sende EDI på e-post, f.eks. `logistra.no`
3. Under **EDI** i bookingsystemet: legg til avsenderen med avsender-ID (UNB-avsender / IntegrationId i fila) og velg kunden i kontaktboken.
4. Be Logistra sende EDI-filene for kunden til én av disse:
   - **HTTP:** `POST https://booking.springnova.no/api/edi?token=<EDI_TOKEN>` med fila som body.
   - **E-post:** slå på Cloudflare Email Routing for domenet og send f.eks. `edi@<domenet>` til workeren `booking`. Fila kan ligge som vedlegg eller i selve e-posten. For springnova.no, der vanlig e-post går til Google, må Email Routing slås på for et underdomene (f.eks. `edi@edi.springnova.no`) så Google-e-posten ikke påvirkes.

Avsender-ID og tjenestekoder (TSR 19 Ekspress, 20 Distribusjon, 21 Møbellevering) bestemmer vi selv og gir til Logistra. SFTP støttes ikke direkte (Cloudflare Workers kan ikke være SFTP-server). Hvis Logistra bare kan levere på SFTP, trengs en liten egen SFTP-tjeneste som sender filene videre til `/api/edi`.
