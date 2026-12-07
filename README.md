# Transportbooking

Bookingsystem for transportoppdrag. Megleren booker ordrer med avsender, mottaker, kolli (volum og vekt per kolli), dokumenter, pris til kunde og pris til transportør, og tildeler sjåfør eller transportfirma.

- **Ny ordre:** avsender og mottaker hentes fra kontaktboken eller lagres dit automatisk.
- **Ordrer:** alle bookinger med søk, statusfilter, omsetning og margin.
- **Planlegging:** ukeplan med hentinger og leveringer. Dra kort mellom dager og sett lovet leveringsdato på kortet.
- **Kontakter:** firmaer med org.nr., kundenummer og fakturainformasjon.
- **Transportører:** sjåfører og transportfirmaer.
- **Brukere** (kun administrator): gi nye brukere tilgang.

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
2. Åpne **SQL Editor**, lim inn hele innholdet i [`supabase/migrations/20261207000000_init.sql`](supabase/migrations/20261207000000_init.sql) og klikk **Run**. Kjør deretter de to andre filene i `supabase/migrations/` på samme måte, i rekkefølge: [`20261207010000_backfill_profiles.sql`](supabase/migrations/20261207010000_backfill_profiles.sql) gir tilgang til brukere som ble opprettet før databasen var satt opp, og [`20261207020000_grants.sql`](supabase/migrations/20261207020000_grants.sql) gir innloggede brukere tilgang til tabellene (nye Supabase-prosjekter gjør ikke dette automatisk).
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
