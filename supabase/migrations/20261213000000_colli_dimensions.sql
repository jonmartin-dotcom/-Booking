-- Mål på kolli (lengde × bredde × høyde i cm). Volum blir valgfritt og regnes ut fra målene,
-- og lastemeter regnes ut i appen (lengde × bredde / 2,4 m). Kjøres etter de andre migreringene.
-- Trygt å kjøre flere ganger.

alter table public.order_colli add column if not exists length_cm numeric(8, 1) check (length_cm is null or length_cm >= 0);
alter table public.order_colli add column if not exists width_cm numeric(8, 1) check (width_cm is null or width_cm >= 0);
alter table public.order_colli add column if not exists height_cm numeric(8, 1) check (height_cm is null or height_cm >= 0);

-- Lagre ordre med kolli: tar nå med målene. Volum som mangler lagres som 0.
create or replace function public.save_order(p_order jsonb, p_colli jsonb) returns public.orders
language plpgsql set search_path = public as $$
declare
  o public.orders;
  oid uuid := nullif(p_order ->> 'id', '')::uuid;
begin
  if not public.is_staff() then raise exception 'not allowed'; end if;
  if oid is null then
    insert into public.orders (status, sender, receiver, sender_contact_id, receiver_contact_id, bill_to,
      pickup_date, delivery_date, promised_date, carrier_id, price_customer, price_carrier, notes)
    values (
      coalesce(p_order ->> 'status', 'booked'), p_order -> 'sender', p_order -> 'receiver',
      nullif(p_order ->> 'sender_contact_id', '')::uuid, nullif(p_order ->> 'receiver_contact_id', '')::uuid,
      coalesce(p_order ->> 'bill_to', 'sender'),
      nullif(p_order ->> 'pickup_date', '')::date, nullif(p_order ->> 'delivery_date', '')::date,
      nullif(p_order ->> 'promised_date', '')::date, nullif(p_order ->> 'carrier_id', '')::uuid,
      nullif(p_order ->> 'price_customer', '')::numeric, nullif(p_order ->> 'price_carrier', '')::numeric,
      coalesce(p_order ->> 'notes', ''))
    returning * into o;
  else
    update public.orders set
      status = coalesce(p_order ->> 'status', status), sender = p_order -> 'sender', receiver = p_order -> 'receiver',
      sender_contact_id = nullif(p_order ->> 'sender_contact_id', '')::uuid,
      receiver_contact_id = nullif(p_order ->> 'receiver_contact_id', '')::uuid,
      bill_to = coalesce(p_order ->> 'bill_to', bill_to),
      pickup_date = nullif(p_order ->> 'pickup_date', '')::date, delivery_date = nullif(p_order ->> 'delivery_date', '')::date,
      promised_date = nullif(p_order ->> 'promised_date', '')::date, carrier_id = nullif(p_order ->> 'carrier_id', '')::uuid,
      price_customer = nullif(p_order ->> 'price_customer', '')::numeric,
      price_carrier = nullif(p_order ->> 'price_carrier', '')::numeric,
      notes = coalesce(p_order ->> 'notes', '')
    where id = oid returning * into o;
    if o.id is null then raise exception 'order not found'; end if;
    delete from public.order_colli where order_id = o.id;
  end if;
  insert into public.order_colli (order_id, position, qty, description, volume_m3, weight_kg, length_cm, width_cm, height_cm)
  select o.id, (c.ord - 1)::int, greatest(1, coalesce((c.v ->> 'qty')::int, 1)), coalesce(c.v ->> 'description', ''),
         coalesce(nullif(c.v ->> 'volume_m3', '')::numeric, 0), coalesce(nullif(c.v ->> 'weight_kg', '')::numeric, 0),
         nullif(c.v ->> 'length_cm', '')::numeric, nullif(c.v ->> 'width_cm', '')::numeric, nullif(c.v ->> 'height_cm', '')::numeric
  from jsonb_array_elements(coalesce(p_colli, '[]'::jsonb)) with ordinality as c(v, ord);
  return o;
end $$;
revoke execute on function public.save_order(jsonb, jsonb) from anon, public;
grant execute on function public.save_order(jsonb, jsonb) to authenticated;

-- Sjåførvisningen får målene med
drop view if exists public.driver_orders;
create view public.driver_orders with (security_invoker = false) as
  select o.id, o.order_no, o.status, o.sender, o.receiver, o.pickup_date, o.delivery_date, o.promised_date,
         o.notes, o.updated_at, o.deviation, o.deviation_at,
         coalesce((select jsonb_agg(jsonb_build_object('qty', c.qty, 'description', c.description,
                     'volume_m3', c.volume_m3, 'weight_kg', c.weight_kg,
                     'length_cm', c.length_cm, 'width_cm', c.width_cm, 'height_cm', c.height_cm) order by c.position)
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
