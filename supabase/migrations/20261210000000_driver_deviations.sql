-- Sjåførapp: avvik (ikke hjemme, fant ikke frem, ny dag, skade osv.). Kjøres etter 20261209000000_driver_app.sql.
-- Trygt å kjøre flere ganger.

-- Åpent avvik på oppdraget, f.eks. «Ikke hjemme / tok ikke telefonen: ringte to ganger». Tom = ingen avvik.
alter table public.orders add column if not exists deviation text not null default '';
alter table public.orders add column if not exists deviation_at timestamptz;

-- Sjåførvisningen får avviket med
drop view if exists public.driver_orders;
create view public.driver_orders with (security_invoker = false) as
  select o.id, o.order_no, o.status, o.sender, o.receiver, o.pickup_date, o.delivery_date, o.promised_date,
         o.notes, o.updated_at, o.deviation, o.deviation_at,
         coalesce((select jsonb_agg(jsonb_build_object('qty', c.qty, 'description', c.description,
                     'volume_m3', c.volume_m3, 'weight_kg', c.weight_kg) order by c.position)
                   from public.order_colli c where c.order_id = o.id), '[]'::jsonb) as colli,
         coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'storage_path', d.storage_path,
                     'kind', d.kind, 'content_type', d.content_type, 'size_bytes', d.size_bytes, 'created_at', d.created_at)
                     order by d.created_at)
                   from public.order_documents d where d.order_id = o.id), '[]'::jsonb) as documents,
         (select max(e.created_at) from public.order_events e where e.order_id = o.id and e.type = 'status:picked_up') as picked_up_at,
         (select max(e.created_at) from public.order_events e where e.order_id = o.id and e.type = 'status:delivered') as delivered_at
  from public.orders o
  join public.profiles p on p.id = auth.uid() and p.role = 'driver'
  where o.driver_id = p.id and o.status <> 'cancelled';
revoke all on public.driver_orders from anon, public;
grant select on public.driver_orders to authenticated;

-- Levert lukker et åpent avvik
create or replace function public.driver_set_status(p_order_id uuid, p_status text, p_note text default '')
returns text
language plpgsql security definer set search_path = public as $$
declare
  cur text;
  ev uuid;
begin
  if not public.driver_has_order(p_order_id::text) then raise exception 'Oppdraget er ikke tildelt deg'; end if;
  if p_status not in ('assigned', 'picked_up', 'delivered') then raise exception 'Ugyldig status'; end if;
  select status into cur from public.orders where id = p_order_id for update;
  if cur not in ('booked', 'assigned', 'picked_up', 'delivered') then
    raise exception 'Oppdraget er allerede behandlet av kontoret';
  end if;
  update public.orders set
    status = p_status,
    pickup_date = case when p_status in ('picked_up', 'delivered') then coalesce(pickup_date, (now() at time zone 'Europe/Oslo')::date) else pickup_date end,
    delivery_date = case when p_status = 'delivered' then (now() at time zone 'Europe/Oslo')::date else delivery_date end,
    deviation = case when p_status = 'delivered' then '' else deviation end
  where id = p_order_id;
  if cur = p_status then
    insert into public.order_events (order_id, type, note) values (p_order_id, 'status:' || p_status, coalesce(p_note, ''));
  elsif coalesce(p_note, '') <> '' then
    select id into ev from public.order_events
      where order_id = p_order_id and type = 'status:' || p_status order by created_at desc limit 1;
    update public.order_events set note = p_note where id = ev;
  end if;
  return p_status;
end $$;

-- Sjåføren melder avvik: ikke hjemme, fant ikke frem, ny dag avtalt, skade osv.
-- Avviket står åpent på ordren til sjåføren leverer eller kontoret markerer det som løst.
create or replace function public.driver_report_deviation(p_order_id uuid, p_reason text, p_note text default '',
  p_new_date date default null) returns text
language plpgsql security definer set search_path = public as $$
declare
  txt text := trim(both ' :' from coalesce(p_reason, '') || ': ' || coalesce(p_note, ''));
begin
  if not public.driver_has_order(p_order_id::text) then raise exception 'Oppdraget er ikke tildelt deg'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Velg en grunn'; end if;
  if p_new_date is not null then txt := txt || ' · Ny dato ' || to_char(p_new_date, 'DD.MM.YYYY'); end if;
  update public.orders set deviation = txt, deviation_at = now(),
    delivery_date = coalesce(p_new_date, delivery_date)
  where id = p_order_id and status in ('booked', 'assigned', 'picked_up');
  if not found then raise exception 'Oppdraget er allerede levert'; end if;
  insert into public.order_events (order_id, type, note) values (p_order_id, 'deviation', txt);
  return txt;
end $$;

revoke execute on function public.driver_report_deviation(uuid, text, text, date) from anon, public;
grant execute on function public.driver_report_deviation(uuid, text, text, date) to authenticated;

-- Live updates in the office: send changes on orders, documents and history through Supabase Realtime.
-- Realtime still follows the RLS rules, so each user only gets rows they may read.
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  foreach t in array array['orders', 'order_documents', 'order_events'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
