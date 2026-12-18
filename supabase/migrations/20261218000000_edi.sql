-- EDI-mottak: kunder som Gulvhandelen og Sportienda sender transportoppdrag (IFTMIN) fra Cargonizer
-- eller andre fraktsystemer, og oppdragene blir ordrer med status Booket.
-- * edi_partners: hvem som får sende. Avsender-ID er UNB-avsenderen i EDI-fila (IntegrationId hos
--   Logistra/Frakt24), og kunden er firmaet i kontaktboken som faktureres.
-- * edi_messages: logg over alt som er mottatt, også det som feilet, med hele fila.
-- * orders.external_ref: sendingsnummeret fra kunden. Samme sendingsnummer fra samme kunde blir ikke en ny ordre.
-- * edi_import_order: kalles bare av Cloudflare-workeren med service role-nøkkelen.
-- Kjøres etter de andre migreringene. Trygt å kjøre flere ganger.

alter table public.orders add column if not exists external_ref text not null default '';
alter table public.orders add column if not exists source text not null default '';
create unique index if not exists orders_external_ref_key on public.orders (customer_id, external_ref)
  where external_ref <> '';

create table if not exists public.edi_partners (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  sender_id text not null,
  customer_id uuid references public.contacts (id) on delete set null,
  active boolean not null default true,
  notes text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists edi_partners_sender_key on public.edi_partners (lower(trim(sender_id)));

create table if not exists public.edi_messages (
  id uuid primary key default gen_random_uuid(),
  received_at timestamptz not null default now(),
  channel text not null default 'http',
  sender_id text not null default '',
  partner_id uuid references public.edi_partners (id) on delete set null,
  external_ref text not null default '',
  status text not null check (status in ('imported', 'duplicate', 'failed')),
  error text not null default '',
  order_id uuid references public.orders (id) on delete set null,
  raw text not null default ''
);
create index if not exists edi_messages_received_idx on public.edi_messages (received_at desc);

alter table public.edi_partners enable row level security;
alter table public.edi_messages enable row level security;
drop policy if exists "staff read" on public.edi_partners;
drop policy if exists "admin manage" on public.edi_partners;
drop policy if exists "staff read" on public.edi_messages;
create policy "staff read" on public.edi_partners for select to authenticated using (public.is_staff());
create policy "admin manage" on public.edi_partners for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "staff read" on public.edi_messages for select to authenticated using (public.is_staff());
grant select, insert, update, delete on public.edi_partners to authenticated;
grant select on public.edi_messages to authenticated;

-- Logg en fil som ikke kunne leses (ukjent avsender, ikke EDIFACT osv.)
create or replace function public.edi_log_failure(p_channel text, p_sender text, p_error text, p_raw text) returns void
language sql security definer set search_path = public as $$
  insert into public.edi_messages (channel, sender_id, partner_id, status, error, raw)
  values (left(coalesce(p_channel, ''), 20), left(coalesce(p_sender, ''), 100),
          (select id from public.edi_partners where lower(trim(sender_id)) = lower(trim(coalesce(p_sender, ''))) limit 1),
          'failed', left(coalesce(p_error, ''), 2000), left(coalesce(p_raw, ''), 200000));
$$;

-- Ett transportoppdrag fra EDI blir én ordre. Gir {status, order_no} tilbake.
create or replace function public.edi_import_order(p_channel text, p_sender text, p_external_ref text,
  p_order jsonb, p_colli jsonb, p_raw text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  partner public.edi_partners;
  cname text;
  existing public.orders;
  o public.orders;
  p jsonb;
  side text;
  keys text[] := array['company', 'address', 'zip', 'city', 'country', 'contact_person', 'phone', 'email', 'reference'];
  ref text := left(trim(coalesce(p_external_ref, '')), 100);
  err text;
begin
  select * into partner from public.edi_partners
   where lower(trim(sender_id)) = lower(trim(coalesce(p_sender, ''))) and active;
  if partner.id is null then
    perform public.edi_log_failure(p_channel, p_sender, 'Ukjent avsender-ID ' || coalesce(p_sender, '') || '. Legg den inn under EDI.', p_raw);
    return jsonb_build_object('status', 'failed', 'error', 'unknown sender');
  end if;

  -- Samme sendingsnummer fra samme kunde: ikke lag ny ordre
  if ref <> '' then
    select * into existing from public.orders
     where external_ref = ref and customer_id is not distinct from partner.customer_id limit 1;
    if existing.id is not null then
      insert into public.edi_messages (channel, sender_id, partner_id, external_ref, status, order_id, raw)
      values (left(p_channel, 20), p_sender, partner.id, ref, 'duplicate', existing.id, left(coalesce(p_raw, ''), 200000));
      return jsonb_build_object('status', 'duplicate', 'order_no', existing.order_no);
    end if;
  end if;

  foreach side in array array['sender', 'receiver'] loop
    p := p_order -> side;
    if jsonb_typeof(p) is distinct from 'object' or coalesce(trim(p ->> 'company'), '') = '' then
      err := case side when 'sender' then 'Mangler avsender (NAD+CZ)' else 'Mangler mottaker (NAD+CN)' end;
      insert into public.edi_messages (channel, sender_id, partner_id, external_ref, status, error, raw)
      values (left(p_channel, 20), p_sender, partner.id, ref, 'failed', err, left(coalesce(p_raw, ''), 200000));
      return jsonb_build_object('status', 'failed', 'error', err);
    end if;
  end loop;

  select lower(trim(company)) into cname from public.contacts where id = partner.customer_id;

  insert into public.orders (status, sender, receiver, sender_contact_id, receiver_contact_id, bill_to, payer_contact_id,
    customer_id, pickup_date, delivery_date, notes, external_ref, source, created_by)
  values (
    'booked',
    (select jsonb_object_agg(k, left(coalesce(p_order -> 'sender' ->> k, ''), 200)) from unnest(keys) k),
    (select jsonb_object_agg(k, left(coalesce(p_order -> 'receiver' ->> k, ''), 200)) from unnest(keys) k),
    coalesce((select id from public.contacts where lower(trim(company)) = lower(trim(p_order -> 'sender' ->> 'company')) limit 1),
             case when lower(trim(p_order -> 'sender' ->> 'company')) = cname then partner.customer_id end),
    (select id from public.contacts where lower(trim(company)) = lower(trim(p_order -> 'receiver' ->> 'company')) limit 1),
    case when partner.customer_id is null then 'sender' else 'payer' end,
    partner.customer_id, partner.customer_id,
    nullif(p_order ->> 'pickup_date', '')::date, nullif(p_order ->> 'delivery_date', '')::date,
    left(coalesce(p_order ->> 'notes', ''), 2000), ref, 'edi', null)
  returning * into o;

  if jsonb_typeof(p_colli) = 'array' then
    insert into public.order_colli (order_id, position, qty, description, volume_m3, weight_kg, length_cm, width_cm, height_cm)
    select o.id, (c.ord - 1)::int, greatest(1, coalesce(nullif(c.v ->> 'qty', '')::numeric, 1))::int, left(coalesce(c.v ->> 'description', ''), 200),
           greatest(0, coalesce(nullif(c.v ->> 'volume_m3', '')::numeric, 0)), greatest(0, coalesce(nullif(c.v ->> 'weight_kg', '')::numeric, 0)),
           nullif(c.v ->> 'length_cm', '')::numeric, nullif(c.v ->> 'width_cm', '')::numeric, nullif(c.v ->> 'height_cm', '')::numeric
    from jsonb_array_elements(p_colli) with ordinality as c(v, ord);
  end if;

  insert into public.order_events (order_id, type, note, created_by)
  values (o.id, 'edi_received', 'Mottatt på EDI fra ' || partner.name || case when ref <> '' then ', sendingsnr. ' || ref else '' end, null);
  insert into public.edi_messages (channel, sender_id, partner_id, external_ref, status, order_id, raw)
  values (left(p_channel, 20), p_sender, partner.id, ref, 'imported', o.id, left(coalesce(p_raw, ''), 200000));
  return jsonb_build_object('status', 'imported', 'order_no', o.order_no);
end $$;

revoke execute on function public.edi_import_order(text, text, text, jsonb, jsonb, text) from anon, authenticated, public;
revoke execute on function public.edi_log_failure(text, text, text, text) from anon, authenticated, public;
grant execute on function public.edi_import_order(text, text, text, jsonb, jsonb, text) to service_role;
grant execute on function public.edi_log_failure(text, text, text, text) to service_role;
