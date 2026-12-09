-- Sjåførapp: sjåfører ser oppdragene de er tildelt (uten priser), melder Hentet/Levert
-- og laster opp leveringsbevis (signatur og bilder). Trygt å kjøre flere ganger.

create index if not exists orders_driver_idx on public.orders (driver_id);

create or replace function public.is_driver() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'driver');
$$;

-- Har innlogget sjåfør dette oppdraget? Tar tekst slik at den kan brukes på filstier i Storage.
create or replace function public.driver_has_order(p_order text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.orders o
    join public.profiles p on p.id = auth.uid() and p.role = 'driver'
    where o.id::text = p_order and o.driver_id = p.id and o.status <> 'cancelled'
  );
$$;

-- Oppdrag for innlogget sjåfør: adresser, kolli, dokumenter og tidspunkter. Ingen priser.
drop view if exists public.driver_orders;
create view public.driver_orders with (security_invoker = false) as
  select o.id, o.order_no, o.status, o.sender, o.receiver, o.pickup_date, o.delivery_date, o.promised_date,
         o.notes, o.updated_at,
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

-- Sjåføren melder status. Tillatt: Hentet, Levert, og angre tilbake til Tildelt/Hentet
-- så lenge kontoret ikke har gått videre (Klar til fakturering / Fakturert).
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
    delivery_date = case when p_status = 'delivered' then (now() at time zone 'Europe/Oslo')::date else delivery_date end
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

-- Sjåføren registrerer en opplastet fil (signatur eller bilde) på oppdraget.
create or replace function public.driver_add_document(p_order_id uuid, p_name text, p_path text, p_size bigint,
  p_content_type text, p_kind text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  did uuid;
begin
  if not public.driver_has_order(p_order_id::text) then raise exception 'Oppdraget er ikke tildelt deg'; end if;
  if p_kind not in ('pod', 'photo') then raise exception 'Ugyldig filtype'; end if;
  if p_path not like p_order_id::text || '/%' then raise exception 'Ugyldig filsti'; end if;
  insert into public.order_documents (order_id, name, storage_path, size_bytes, content_type, kind)
  values (p_order_id, p_name, p_path, coalesce(p_size, 0), coalesce(p_content_type, ''), p_kind)
  returning id into did;
  return did;
end $$;

revoke execute on function public.is_driver() from anon, public;
revoke execute on function public.driver_has_order(text) from anon, public;
revoke execute on function public.driver_set_status(uuid, text, text) from anon, public;
revoke execute on function public.driver_add_document(uuid, text, text, bigint, text, text) from anon, public;
grant execute on function public.is_driver() to authenticated;
grant execute on function public.driver_has_order(text) to authenticated;
grant execute on function public.driver_set_status(uuid, text, text) to authenticated;
grant execute on function public.driver_add_document(uuid, text, text, bigint, text, text) to authenticated;

-- Storage: sjåfører kan åpne og laste opp filer i mappen til egne oppdrag (<order_id>/<fil>).
drop policy if exists "driver read documents" on storage.objects;
create policy "driver read documents" on storage.objects for select to authenticated
  using (bucket_id = 'documents' and public.driver_has_order((storage.foldername(name))[1]));
drop policy if exists "driver upload documents" on storage.objects;
create policy "driver upload documents" on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and public.driver_has_order((storage.foldername(name))[1]));
