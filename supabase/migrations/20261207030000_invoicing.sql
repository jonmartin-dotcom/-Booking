-- Fakturering mot Unimicro.
-- * profiles.can_invoice: gir en booker faktureringstilgang (administratorer har det alltid).
-- * invoices: én rad per faktura som sendes til Unimicro (samlefaktura eller enkeltfaktura).
-- * orders.invoice_id: hvilken faktura ordren ligger på. En ordre kan bare ligge på én faktura.
-- Selve kallet til Unimicro gjøres av Cloudflare Workeren (worker/index.js) med brukerens innlogging,
-- så funksjonene under sjekker tilgangen selv. Trygt å kjøre flere ganger.

alter table public.profiles add column if not exists can_invoice boolean not null default false;

create or replace function public.can_invoice() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and (role = 'admin' or (role = 'broker' and can_invoice))
  );
$$;

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('combined', 'single')),
  customer_contact_id uuid references public.contacts (id) on delete set null,
  customer_no text not null default '',
  customer_name text not null default '',
  amount numeric(12, 2) not null default 0,
  -- pending: under sending; exported: med i en importfil til PowerOffice; created: fakturakladd i Unimicro; invoiced: fakturert i Unimicro, ikke sendt;
  -- sent: sendt til kunden; failed: Unimicro avviste (ordrene er frigitt igjen)
  status text not null default 'pending',
  accounting_id text,
  invoice_no text,
  error text not null default '',
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Første versjon av denne filen (PowerOffice) brukte andre kolonnenavn: gi dem nye navn hvis de finnes.
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'invoices' and column_name = 'poweroffice_id') then
    alter table public.invoices rename column poweroffice_id to accounting_id;
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'invoices' and column_name = 'poweroffice_order_no') then
    alter table public.invoices rename column poweroffice_order_no to invoice_no;
  end if;
end $$;
alter table public.invoices drop constraint if exists invoices_status_check;
alter table public.invoices add constraint invoices_status_check check (status in ('pending', 'exported', 'created', 'invoiced', 'sent', 'failed'));
-- Ordrenummer i importfilen til PowerOffice (OrderNo). Høye tall så de ikke kolliderer med ordrene i Go.
create sequence if not exists public.invoice_doc_no_seq start 900001;
alter table public.invoices add column if not exists doc_no bigint not null default nextval('public.invoice_doc_no_seq');
grant usage, select on sequence public.invoice_doc_no_seq to authenticated;
create index if not exists invoices_created_idx on public.invoices (created_at desc);

alter table public.orders add column if not exists invoice_id uuid references public.invoices (id) on delete set null;
alter table public.orders add column if not exists invoiced_at timestamptz;
-- Momsfri importfrakt: faktureres på eget produkt uten MVA
alter table public.orders add column if not exists vat_free boolean not null default false;
create index if not exists orders_invoice_idx on public.orders (invoice_id);

drop trigger if exists invoices_touch on public.invoices;
create trigger invoices_touch before update on public.invoices for each row execute function public.touch_updated_at();

alter table public.invoices enable row level security;
drop policy if exists "staff read" on public.invoices;
create policy "staff read" on public.invoices for select to authenticated using (public.is_staff());
grant select on public.invoices to authenticated;

-- Hvem fakturerer en ordre: avsender eller mottaker, etter feltet "Faktureres til".
create or replace function public.order_customer_id(o public.orders) returns uuid
language sql stable as $$
  select case when o.bill_to = 'receiver' then o.receiver_contact_id else o.sender_contact_id end;
$$;

-- En faktura med linjene (én per ordre), slik den sendes til Unimicro eller skrives til importfilen.
create or replace function public.invoice_json(p_invoice_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', i.id, 'kind', i.kind, 'doc_no', i.doc_no, 'status', i.status, 'created_at', i.created_at,
    'customer_no', i.customer_no, 'customer_name', i.customer_name, 'org_no', trim(coalesce(c.org_no, '')), 'amount', i.amount,
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'order_no', o.order_no, 'pickup_date', o.pickup_date, 'delivery_date', o.delivery_date,
        'sender', o.sender, 'receiver', o.receiver, 'price', o.price_customer, 'vat_free', o.vat_free,
        'colli', (select coalesce(sum(qty), 0) from public.order_colli where order_id = o.id),
        'weight', (select coalesce(sum(qty * weight_kg), 0) from public.order_colli where order_id = o.id)
      ) order by coalesce(o.pickup_date, o.created_at::date), o.order_no)
      from public.orders o where o.invoice_id = i.id
    ), '[]'::jsonb))
  from public.invoices i
  left join public.contacts c on c.id = i.customer_contact_id
  where i.id = p_invoice_id and public.is_staff();
$$;

-- Reserverer ordrene og lager fakturaradene. p_kind = 'combined' gir én faktura per kunde,
-- 'single' gir én faktura per ordre. Returnerer fakturaene med linjene Workeren sender til Unimicro.
create or replace function public.start_invoicing(p_order_ids uuid[], p_kind text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  bad text;
  inv public.invoices;
  grp record;
  result jsonb := '[]'::jsonb;
begin
  if not public.can_invoice() then raise exception 'Du har ikke faktureringstilgang'; end if;
  if p_kind not in ('combined', 'single') then raise exception 'Ukjent fakturatype'; end if;
  if coalesce(array_length(p_order_ids, 1), 0) = 0 then raise exception 'Ingen ordrer valgt'; end if;

  -- Lås ordrene så to personer ikke fakturerer samme ordre samtidig
  perform 1 from public.orders where id = any(p_order_ids) for update;

  select string_agg(o.order_no || ': ' || r, ', ') into bad from (
    select o.order_no,
      case
        when o.invoice_id is not null or o.status = 'invoiced' then 'er allerede fakturert'
        when o.status = 'cancelled' then 'er kansellert'
        when coalesce(o.price_customer, 0) = 0 then 'mangler pris til kunde'
        when c.id is null then 'mangler fakturakunde i kontaktboken'
        when trim(c.customer_no) !~ '^[0-9]+$' and trim(c.org_no) = '' then c.company || ' mangler kundenummer og org.nr.'
      end as r
    from public.orders o
    left join public.contacts c on c.id = public.order_customer_id(o)
    where o.id = any(p_order_ids)
  ) o where r is not null;
  if bad is not null then raise exception 'Kan ikke fakturere: %', bad; end if;
  if (select count(*) from public.orders where id = any(p_order_ids)) <> array_length(p_order_ids, 1) then
    raise exception 'Fant ikke alle ordrene';
  end if;

  for grp in
    select c.id as contact_id, c.customer_no, c.org_no, c.company,
           case when p_kind = 'single' then o.id end as single_id,
           array_agg(o.id order by coalesce(o.pickup_date, o.created_at::date), o.order_no) as ids,
           sum(o.price_customer) as amount
    from public.orders o
    join public.contacts c on c.id = public.order_customer_id(o)
    where o.id = any(p_order_ids)
    group by c.id, c.customer_no, c.org_no, c.company, case when p_kind = 'single' then o.id end
    order by c.company
  loop
    insert into public.invoices (kind, customer_contact_id, customer_no, customer_name, amount)
    values (p_kind, grp.contact_id, trim(grp.customer_no), grp.company, grp.amount)
    returning * into inv;
    update public.orders set invoice_id = inv.id where id = any(grp.ids);
    result := result || public.invoice_json(inv.id);
  end loop;
  return result;
end $$;

-- Fakturaen er laget (importfil til PowerOffice eller i Unimicro): marker ordrene som fakturert.
-- p_status: exported, created, invoiced eller sent.
drop function if exists public.finish_invoicing(uuid, text, text, boolean);
create or replace function public.finish_invoicing(p_invoice_id uuid, p_accounting_id text, p_invoice_no text, p_status text, p_note text default '')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_invoice() then raise exception 'Du har ikke faktureringstilgang'; end if;
  if p_status not in ('exported', 'created', 'invoiced', 'sent') then raise exception 'Ukjent status'; end if;
  update public.invoices set status = p_status,
    accounting_id = p_accounting_id, invoice_no = p_invoice_no, error = coalesce(p_note, '')
  where id = p_invoice_id;
  update public.orders set status = 'invoiced', invoiced_at = now() where invoice_id = p_invoice_id;
end $$;

-- Unimicro avviste fakturaen: frigi ordrene så de kan faktureres på nytt.
create or replace function public.fail_invoicing(p_invoice_id uuid, p_error text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_invoice() then raise exception 'Du har ikke faktureringstilgang'; end if;
  update public.invoices set status = 'failed', error = left(coalesce(p_error, ''), 2000) where id = p_invoice_id;
  update public.orders set invoice_id = null where invoice_id = p_invoice_id and status <> 'invoiced';
end $$;

revoke execute on function public.start_invoicing(uuid[], text) from anon, public;
revoke execute on function public.finish_invoicing(uuid, text, text, text, text) from anon, public;
revoke execute on function public.fail_invoicing(uuid, text) from anon, public;
grant execute on function public.can_invoice() to authenticated;
revoke execute on function public.invoice_json(uuid) from anon, public;
grant execute on function public.invoice_json(uuid) to authenticated;
grant execute on function public.start_invoicing(uuid[], text) to authenticated;
grant execute on function public.finish_invoicing(uuid, text, text, text, text) to authenticated;
grant execute on function public.fail_invoicing(uuid, text) to authenticated;
