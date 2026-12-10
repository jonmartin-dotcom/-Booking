-- Ruteplanlegging: rekkefølge på stoppene per sjåfør og dag, beregnet ankomst og tidsvindu,
-- og et felles lager av koordinater for adresser. Trygt å kjøre flere ganger.

-- Koordinater for adresser (fra Kartverkets adresseregister), slik at hver adresse bare slås opp én gang.
create table if not exists public.geo_cache (
  key text primary key,
  lat double precision not null,
  lng double precision not null,
  label text not null default '',
  approx boolean not null default false,
  created_at timestamptz not null default now()
);

-- Én rute per sjåfør per dag: når og hvor sjåføren starter, og hvor mye reserve kjøreplanen skal ha.
create table if not exists public.routes (
  day date not null,
  driver_id uuid not null references public.profiles (id) on delete cascade,
  start_time time not null default '08:00',
  start_address text not null default '',
  buffer_pct integer not null default 20 check (buffer_pct between 0 and 100),
  window_hours numeric(3, 1) not null default 2 check (window_hours between 0.5 and 8),
  service_min integer not null default 10 check (service_min between 0 and 120),
  updated_at timestamptz not null default now(),
  primary key (day, driver_id)
);

-- Hvert stopp (henting eller levering) på en ordre har en plass i ruten til en sjåfør på en dag.
create table if not exists public.route_stops (
  order_id uuid not null references public.orders (id) on delete cascade,
  kind text not null check (kind in ('pickup', 'delivery')),
  day date not null,
  driver_id uuid references public.profiles (id) on delete cascade,
  seq integer not null,
  eta timestamptz,
  window_from timestamptz,
  window_to timestamptz,
  updated_at timestamptz not null default now(),
  primary key (order_id, kind)
);
create index if not exists route_stops_day_driver_idx on public.route_stops (day, driver_id, seq);

alter table public.geo_cache enable row level security;
alter table public.routes enable row level security;
alter table public.route_stops enable row level security;

drop policy if exists "staff all" on public.geo_cache;
create policy "staff all" on public.geo_cache for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff all" on public.routes;
create policy "staff all" on public.routes for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff all" on public.route_stops;
create policy "staff all" on public.route_stops for all to authenticated using (public.is_staff()) with check (public.is_staff());

grant select, insert, update, delete on public.geo_cache, public.routes, public.route_stops to authenticated;

-- Sjåføren ser rekkefølgen og tidsvinduene for sine egne stopp.
drop view if exists public.driver_route_stops;
create view public.driver_route_stops with (security_invoker = false) as
  select s.order_id, s.kind, s.day, s.seq, s.eta, s.window_from, s.window_to
  from public.route_stops s
  join public.orders o on o.id = s.order_id
  join public.profiles p on p.id = auth.uid() and p.role = 'driver'
  where s.driver_id = p.id and o.driver_id = p.id and o.status <> 'cancelled';
revoke all on public.driver_route_stops from anon, public;
grant select on public.driver_route_stops to authenticated;

-- Live-oppdatering hos kjøreleder når en kollega endrer en rute.
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  foreach t in array array['routes', 'route_stops'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
