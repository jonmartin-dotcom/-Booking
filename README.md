# Transportbooking

Bookingsystem for transportoppdrag. Megleren booker ordrer med avsender, mottaker, kolli (volum og vekt per kolli), dokumenter, pris til kunde og pris til transportør, og tildeler sjåfør eller transportfirma.

- **Ny ordre:** avsender og mottaker hentes fra kontaktboken eller lagres dit automatisk.
- **Ordrer:** alle bookinger med søk, statusfilter, omsetning og margin.
- **Planlegging:** ukeplan med hentinger og leveringer. Dra kort mellom dager og sett lovet leveringsdato på kortet.
- **Kontakter:** firmaer med org.nr., kundenummer og fakturainformasjon.
- **Transportører:** sjåfører og transportfirmaer.
- **Fakturering** (administrator og bookere med faktureringstilgang): velg kunde, huk av ufakturerte ordrer og lag samlefaktura eller enkeltfakturaer i PowerOffice Go.
- **Brukere** (kun administrator): gi nye brukere tilgang og faktureringstilgang.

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

## Fakturering i PowerOffice Go

Fakturaene lages i PowerOffice Go for Spring Nova Logistikk AS. Hver ordre blir én fakturalinje med ordrenummer, dato, fra/til, kolli og vekt. Kunden er den som står under «Faktureres til» på ordren, og den må ha **kundenummer** i kontaktboken (samme nummer som i PowerOffice).

Fakturaen lages i PowerOffice og sendes til kunden med en gang (EHF, eFaktura eller PDF på e-post, PowerOffice velger selv). Ordrene i bookingsystemet merkes som Fakturert. Hvis PowerOffice ikke lar integrasjonen sende, blir fakturaen liggende som ordre i PowerOffice (Fakturering → Ordre), og siden sier fra.

### Oppsett

1. **Database:** kjør [`supabase/migrations/20261207030000_invoicing.sql`](supabase/migrations/20261207030000_invoicing.sql) i Supabase SQL Editor.
2. **Tilgang:** under **Brukere** huker du av «Kan fakturere» for bookere som skal fakturere. Administratorer kan alltid.
3. **Vare for frakt:** lag (eller finn) en vare i PowerOffice for frakt med riktig salgskonto og MVA. Noter varenummeret.
4. **API-nøkler fra PowerOffice:** registrer en intern integrasjon på [developer.poweroffice.net](https://developer.poweroffice.net) (eller send e-post til go-api@poweroffice.no). Du får en *application key* på e-post og finner *subscription key* under Profile i Developer Portal. I PowerOffice Go: **Innstillinger → Integrasjoner/Extensions → Legg til → Custom extension**, lim inn application key og kopier *client key* som vises (den vises bare én gang).
5. **Cloudflare:** åpne Workeren **booking → Settings → Variables and secrets** og legg inn (type *Secret* for nøklene):
   - `POWEROFFICE_APPLICATION_KEY`
   - `POWEROFFICE_CLIENT_KEY`
   - `POWEROFFICE_SUBSCRIPTION_KEY`
   - `POWEROFFICE_PRODUCT_CODE` = varenummeret fra steg 3
   - Valgfritt: `POWEROFFICE_DEPARTMENT_CODE` hvis fakturaene skal føres på en annen avdeling enn **3 Transport** (som er standard).
   - `POWEROFFICE_ENV` = `production` (uten denne går alt til PowerOffice sitt demo-miljø)
   - Valgfritt: `POWEROFFICE_SEND` = `draft` hvis fakturaene heller skal ses over og sendes fra PowerOffice.

   Automatisk utsending krever en egen tilgang som PowerOffice må slå på for integrasjonen. Be om den når du registrerer integrasjonen ("createAndSendInvoice").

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
