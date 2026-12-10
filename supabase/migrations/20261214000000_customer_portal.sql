-- Kundeportal: kunder logger inn, bestiller transport og følger egne ordrer.
-- * Ny rolle «customer». En kundebruker er koblet til én kunde i kontaktboken (profiles.contact_id).
-- * orders.customer_id: kunden ordren tilhører i portalen. Settes automatisk når kunden bestiller,
--   og kontoret kan koble en ordre til en kunde i ordreskjemaet.
-- * Kunder får ingen direkte tilgang til tabellene (RLS slipper bare inn kontoret). De leser gjennom
--   visningene customer_orders og customer_account, som bare viser rader for innlogget kunde og ingen
--   priser, transportør eller sjåfør, og bestiller gjennom funksjonen customer_create_order.
-- Kjøres etter de andre migreringene. Trygt å kjøre flere ganger.

-- ---------------------------------------------------------------------------
-- Rolle og kobling til kunde
-- ---------------------------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'broker', 'driver', 'customer', 'pending'));
alter table public.profiles add column if not exists contact_id uuid references public.contacts (id) on delete set null;

alter table public.orders add column if not exists customer_id uuid references public.contacts (id) on delete set null;
create index if not exists orders_customer_idx on public.orders (customer_id);

-- Kunden innlogget bruker tilhører (null for alle andre enn kundebrukere)
create or replace function public.my_customer_id() returns uuid
language sql stable security definer set search_path = public as $$
  select contact_id from public.profiles where id = auth.uid() and role = 'customer';
$$;

-- Tilhører ordren innlogget kunde? Tar tekst slik at den kan brukes på filstier i Storage.
create or replace function public.customer_has_order(p_order text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.orders o
    where o.id::text = p_order and o.customer_id is not null and o.customer_id = public.my_customer_id()
  );
$$;

-- ---------------------------------------------------------------------------
-- Visninger for kunden (ingen priser, transportør eller sjåfør)
-- ---------------------------------------------------------------------------
drop view if exists public.customer_account;
create view public.customer_account with (security_invoker = false) as
  select c.id, c.company, c.address, c.zip, c.city, c.country, c.contact_person, c.phone, c.email, c.reference
  from public.contacts c
  where c.id = public.my_customer_id();
revoke all on public.customer_account from anon, public;
grant select on public.customer_account to authenticated;

drop view if exists public.customer_orders;
create view public.customer_orders with (security_invoker = false) as
  select o.id, o.order_no, o.status, o.sender, o.receiver, o.pickup_date, o.delivery_date, o.promised_date,
         o.notes, o.created_at, o.updated_at, o.created_by = auth.uid() as mine,
         coalesce((select jsonb_agg(jsonb_build_object('qty', c.qty, 'description', c.description,
                     'volume_m3', c.volume_m3, 'weight_kg', c.weight_kg,
                     'length_cm', c.length_cm, 'width_cm', c.width_cm, 'height_cm', c.height_cm) order by c.position)
                   from public.order_colli c where c.order_id = o.id), '[]'::jsonb) as colli,
         coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'storage_path', d.storage_path,
                     'kind', d.kind, 'content_type', d.content_type, 'size_bytes', d.size_bytes, 'created_at', d.created_at)
                     order by d.created_at)
                   from public.order_documents d where d.order_id = o.id), '[]'::jsonb) as documents,
         -- Statushistorikk uten interne notater (avvik og kommentarer fra sjåfør vises ikke)
         coalesce((select jsonb_agg(jsonb_build_object('status', substr(e.type, 8), 'at', e.created_at) order by e.created_at)
                   from public.order_events e where e.order_id = o.id and e.type like 'status:%'), '[]'::jsonb) as history
  from public.orders o
  where o.customer_id is not null and o.customer_id = public.my_customer_id();
revoke all on public.customer_orders from anon, public;
grant select on public.customer_orders to authenticated;

-- ---------------------------------------------------------------------------
-- Kunden bestiller: ny ordre med status Booket, faktureres kunden selv (fraktbetaler)
-- ---------------------------------------------------------------------------
create or replace function public.customer_create_order(p_order jsonb, p_colli jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cid uuid := public.my_customer_id();
  cname text;
  o public.orders;
  p jsonb;
  side text;
begin
  if cid is null then raise exception 'Kontoen er ikke koblet til en kunde'; end if;
  select lower(trim(company)) into cname from public.contacts where id = cid;
  foreach side in array array['sender', 'receiver'] loop
    p := p_order -> side;
    if jsonb_typeof(p) is distinct from 'object' then raise exception 'Mangler adresse'; end if;
    if coalesce(trim(p ->> 'company'), '') = '' or coalesce(trim(p ->> 'address'), '') = ''
       or coalesce(trim(p ->> 'zip'), '') = '' or coalesce(trim(p ->> 'city'), '') = '' then
      raise exception 'Firmanavn, adresse, postnummer og sted må fylles ut for både avsender og mottaker';
    end if;
  end loop;
  if jsonb_typeof(p_colli) is distinct from 'array' or jsonb_array_length(p_colli) = 0 then
    raise exception 'Legg inn minst én kollilinje';
  end if;

  insert into public.orders (status, sender, receiver, sender_contact_id, receiver_contact_id, bill_to, payer_contact_id,
    customer_id, pickup_date, delivery_date, notes)
  values (
    'booked',
    (select jsonb_object_agg(k, coalesce(p_order -> 'sender' ->> k, '')) from unnest(array['company', 'address', 'zip', 'city', 'country', 'contact_person', 'phone', 'email', 'reference']) k),
    (select jsonb_object_agg(k, coalesce(p_order -> 'receiver' ->> k, '')) from unnest(array['company', 'address', 'zip', 'city', 'country', 'contact_person', 'phone', 'email', 'reference']) k),
    case when lower(trim(p_order -> 'sender' ->> 'company')) = cname then cid end,
    case when lower(trim(p_order -> 'receiver' ->> 'company')) = cname then cid end,
    'payer', cid, cid,
    nullif(p_order ->> 'pickup_date', '')::date, nullif(p_order ->> 'delivery_date', '')::date,
    left(coalesce(p_order ->> 'notes', ''), 2000))
  returning * into o;

  insert into public.order_colli (order_id, position, qty, description, volume_m3, weight_kg, length_cm, width_cm, height_cm)
  select o.id, (c.ord - 1)::int, greatest(1, coalesce(nullif(c.v ->> 'qty', '')::int, 1)), left(coalesce(c.v ->> 'description', ''), 200),
         greatest(0, coalesce(nullif(c.v ->> 'volume_m3', '')::numeric, 0)), greatest(0, coalesce(nullif(c.v ->> 'weight_kg', '')::numeric, 0)),
         nullif(c.v ->> 'length_cm', '')::numeric, nullif(c.v ->> 'width_cm', '')::numeric, nullif(c.v ->> 'height_cm', '')::numeric
  from jsonb_array_elements(p_colli) with ordinality as c(v, ord);

  insert into public.order_events (order_id, type, note) values (o.id, 'customer_booked', 'Bestilt i kundeportalen');
  return jsonb_build_object('id', o.id, 'order_no', o.order_no);
end $$;

-- Kunden kansellerer en ordre som ikke er tildelt transportør ennå
create or replace function public.customer_cancel_order(p_order_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.customer_has_order(p_order_id::text) then raise exception 'Fant ikke ordren'; end if;
  update public.orders set status = 'cancelled' where id = p_order_id and status = 'booked';
  if not found then raise exception 'Ordren er allerede tildelt transportør. Ring oss for å endre eller kansellere.'; end if;
  insert into public.order_events (order_id, type, note) values (p_order_id, 'customer_cancelled', 'Kansellert i kundeportalen');
end $$;

-- Kunden registrerer en opplastet fil (CMR, pakkliste osv.) på egen ordre
create or replace function public.customer_add_document(p_order_id uuid, p_name text, p_path text, p_size bigint, p_content_type text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  did uuid;
begin
  if not public.customer_has_order(p_order_id::text) then raise exception 'Fant ikke ordren'; end if;
  if p_path not like p_order_id::text || '/%' then raise exception 'Ugyldig filsti'; end if;
  insert into public.order_documents (order_id, name, storage_path, size_bytes, content_type, kind)
  values (p_order_id, left(p_name, 200), p_path, coalesce(p_size, 0), coalesce(p_content_type, ''), 'document')
  returning id into did;
  return did;
end $$;

revoke execute on function public.my_customer_id() from anon, public;
revoke execute on function public.customer_has_order(text) from anon, public;
revoke execute on function public.customer_create_order(jsonb, jsonb) from anon, public;
revoke execute on function public.customer_cancel_order(uuid) from anon, public;
revoke execute on function public.customer_add_document(uuid, text, text, bigint, text) from anon, public;
grant execute on function public.my_customer_id() to authenticated;
grant execute on function public.customer_has_order(text) to authenticated;
grant execute on function public.customer_create_order(jsonb, jsonb) to authenticated;
grant execute on function public.customer_cancel_order(uuid) to authenticated;
grant execute on function public.customer_add_document(uuid, text, text, bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: kunden kan åpne og laste opp filer i mappen til egne ordrer (<order_id>/<fil>)
-- ---------------------------------------------------------------------------
drop policy if exists "customer read documents" on storage.objects;
create policy "customer read documents" on storage.objects for select to authenticated
  using (bucket_id = 'documents' and public.customer_has_order((storage.foldername(name))[1]));
drop policy if exists "customer upload documents" on storage.objects;
create policy "customer upload documents" on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and public.customer_has_order((storage.foldername(name))[1]));

-- ---------------------------------------------------------------------------
-- Invitasjonslenke per kunde: kontoret lager en lenke på firmaet i kontaktboken. Den som registrerer
-- seg via lenken blir kundebruker for det firmaet med en gang, uten å skrive inn firmainformasjon.
-- Lenken kan brukes av flere i samme firma til kontoret stopper den eller lager en ny.
-- ---------------------------------------------------------------------------
create table if not exists public.customer_invites (
  token text primary key default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  contact_id uuid not null references public.contacts (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index if not exists customer_invites_contact_idx on public.customer_invites (contact_id);
alter table public.customer_invites enable row level security;
drop policy if exists "staff all" on public.customer_invites;
create policy "staff all" on public.customer_invites for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant select, insert, update, delete on public.customer_invites to authenticated;

-- Firmanavnet til en gyldig lenke, så registreringssiden kan vise «Registrer bruker for …».
-- Kan kalles uten innlogging, men gir bare navnet og bare med riktig kode.
create or replace function public.invite_info(p_token text) returns text
language sql stable security definer set search_path = public as $$
  select c.company from public.customer_invites i join public.contacts c on c.id = i.contact_id
  where i.token = p_token and i.revoked_at is null;
$$;
revoke execute on function public.invite_info(text) from public;
grant execute on function public.invite_info(text) to anon, authenticated;

-- Nye brukere: med gyldig invitasjonskode blir de kundebruker for firmaet. Ellers som før:
-- første bruker blir administrator, de neste venter på tilgang.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  inv uuid;
begin
  select contact_id into inv from public.customer_invites
  where token = new.raw_user_meta_data ->> 'invite' and revoked_at is null;
  insert into public.profiles (id, email, full_name, role, contact_id)
  values (
    new.id, coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    case when inv is not null then 'customer' when exists (select 1 from public.profiles) then 'pending' else 'admin' end,
    inv
  );
  return new;
end $$;

-- En innlogget bruker som venter på tilgang, og som åpner en invitasjonslenke, blir kundebruker for firmaet.
-- Gjelder bare brukere uten rolle, så ansatte og sjåfører endres aldri.
create or replace function public.accept_invite(p_token text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  inv uuid;
begin
  select contact_id into inv from public.customer_invites where token = p_token and revoked_at is null;
  if inv is null then return false; end if;
  update public.profiles set role = 'customer', contact_id = inv where id = auth.uid() and role = 'pending';
  return found;
end $$;
revoke execute on function public.accept_invite(text) from anon, public;
grant execute on function public.accept_invite(text) to authenticated;
