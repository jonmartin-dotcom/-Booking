-- Transportbooking: initial schema
-- Roles: admin and broker (staff) see and edit everything.
-- driver is reserved for the coming driver app: drivers belong to a carrier and
-- will read their assigned orders through the driver_orders view (no prices).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Users
-- ---------------------------------------------------------------------------
create table public.carriers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  contact_person text not null default '',
  phone text not null default '',
  email text not null default '',
  org_no text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  email text not null default '',
  role text not null default 'pending' check (role in ('admin', 'broker', 'driver', 'pending')),
  carrier_id uuid references public.carriers (id) on delete set null,
  phone text not null default '',
  created_at timestamptz not null default now()
);

-- First user becomes admin. Later users wait as 'pending' until an admin gives them a role.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id, coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    case when exists (select 1 from public.profiles) then 'pending' else 'admin' end
  );
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
for each row execute function public.handle_new_user();

create function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin', 'broker'));
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------------------------------------------------------------------------
-- Contact book (senders, receivers, invoice customers)
-- ---------------------------------------------------------------------------
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  company text not null,
  address text not null default '',
  zip text not null default '',
  city text not null default '',
  country text not null default 'Norway',
  contact_person text not null default '',
  phone text not null default '',
  email text not null default '',
  reference text not null default '',
  org_no text not null default '',
  customer_no text not null default '',
  invoice_email text not null default '',
  invoice_address text not null default '',
  invoice_zip text not null default '',
  invoice_city text not null default '',
  invoice_ref text not null default '',
  payment_days integer,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index contacts_company_key on public.contacts (lower(trim(company)));

-- ---------------------------------------------------------------------------
-- Orders
-- ---------------------------------------------------------------------------
create sequence public.order_no_seq start 1001;

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique default ('TO-' || nextval('public.order_no_seq')),
  status text not null default 'booked'
    check (status in ('booked', 'assigned', 'picked_up', 'delivered', 'invoiced', 'cancelled')),
  -- address snapshots at booking time; contact ids link to the contact book
  sender jsonb not null,
  receiver jsonb not null,
  sender_contact_id uuid references public.contacts (id) on delete set null,
  receiver_contact_id uuid references public.contacts (id) on delete set null,
  bill_to text not null default 'sender' check (bill_to in ('sender', 'receiver')),
  pickup_date date,
  delivery_date date,
  promised_date date,
  carrier_id uuid references public.carriers (id) on delete set null,
  driver_id uuid references public.profiles (id) on delete set null,
  price_customer numeric(12, 2),
  price_carrier numeric(12, 2),
  currency text not null default 'NOK',
  notes text not null default '',
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index orders_pickup_idx on public.orders (pickup_date);
create index orders_delivery_idx on public.orders (delivery_date);
create index orders_carrier_idx on public.orders (carrier_id);

create table public.order_colli (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  position integer not null default 0,
  qty integer not null default 1 check (qty > 0),
  description text not null default '',
  volume_m3 numeric(10, 3) not null default 0 check (volume_m3 >= 0),
  weight_kg numeric(10, 1) not null default 0 check (weight_kg >= 0)
);
create index order_colli_order_idx on public.order_colli (order_id);

create table public.order_documents (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  name text not null,
  storage_path text not null unique,
  size_bytes bigint not null default 0,
  content_type text not null default '',
  kind text not null default 'document' check (kind in ('document', 'pod', 'photo')),
  uploaded_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index order_documents_order_idx on public.order_documents (order_id);

-- Status history; the driver app will write picked up / delivered events here.
create table public.order_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  type text not null,
  note text not null default '',
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index order_events_order_idx on public.order_events (order_id);

-- updated_at
create function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger contacts_touch before update on public.contacts for each row execute function public.touch_updated_at();
create trigger carriers_touch before update on public.carriers for each row execute function public.touch_updated_at();
create trigger orders_touch before update on public.orders for each row execute function public.touch_updated_at();

-- Log status changes
create function public.log_order_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.order_events (order_id, type) values (new.id, 'status:' || new.status);
  end if;
  return new;
end $$;
create trigger orders_status_log after insert or update of status on public.orders
for each row execute function public.log_order_status();

-- ---------------------------------------------------------------------------
-- Save an order with its colli in one transaction
-- ---------------------------------------------------------------------------
create function public.save_order(p_order jsonb, p_colli jsonb) returns public.orders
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
  insert into public.order_colli (order_id, position, qty, description, volume_m3, weight_kg)
  select o.id, (c.ord - 1)::int, greatest(1, coalesce((c.v ->> 'qty')::int, 1)), coalesce(c.v ->> 'description', ''),
         coalesce((c.v ->> 'volume_m3')::numeric, 0), coalesce((c.v ->> 'weight_kg')::numeric, 0)
  from jsonb_array_elements(coalesce(p_colli, '[]'::jsonb)) with ordinality as c(v, ord);
  return o;
end $$;

-- ---------------------------------------------------------------------------
-- Driver view (for the driver app): assigned orders without prices
-- ---------------------------------------------------------------------------
create view public.driver_orders with (security_invoker = false) as
  select o.id, o.order_no, o.status, o.sender, o.receiver, o.pickup_date, o.delivery_date, o.promised_date,
         o.carrier_id, o.driver_id, o.notes
  from public.orders o
  join public.profiles p on p.id = auth.uid() and p.role = 'driver'
  where o.status <> 'cancelled'
    and (o.driver_id = p.id or (o.driver_id is null and o.carrier_id = p.carrier_id));
revoke all on public.driver_orders from anon;
grant select on public.driver_orders to authenticated;

-- ---------------------------------------------------------------------------
-- Row level security: staff only for now
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.carriers enable row level security;
alter table public.contacts enable row level security;
alter table public.orders enable row level security;
alter table public.order_colli enable row level security;
alter table public.order_documents enable row level security;
alter table public.order_events enable row level security;

create policy "own profile" on public.profiles for select to authenticated using (id = auth.uid() or public.is_staff());
create policy "admin manage profiles" on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "staff all" on public.carriers for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff all" on public.contacts for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff all" on public.orders for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff all" on public.order_colli for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff all" on public.order_documents for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff all" on public.order_events for all to authenticated using (public.is_staff()) with check (public.is_staff());

revoke all on all tables in schema public from anon;
revoke execute on function public.save_order(jsonb, jsonb) from anon, public;
grant execute on function public.save_order(jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: private bucket for order documents, path = <order_id>/<file>
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('documents', 'documents', false, 52428800)
on conflict (id) do nothing;

create policy "staff read documents" on storage.objects for select to authenticated
  using (bucket_id = 'documents' and public.is_staff());
create policy "staff upload documents" on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and public.is_staff());
create policy "staff delete documents" on storage.objects for delete to authenticated
  using (bucket_id = 'documents' and public.is_staff());
