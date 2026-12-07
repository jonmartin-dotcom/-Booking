-- Fakturering mot PowerOffice Go.
-- * profiles.can_invoice: gir en booker faktureringstilgang (administratorer har det alltid).
-- * invoices: én rad per faktura som sendes til PowerOffice (samlefaktura eller enkeltfaktura).
-- * orders.invoice_id: hvilken faktura ordren ligger på. En ordre kan bare ligge på én faktura.
-- Selve kallet til PowerOffice gjøres av Cloudflare Workeren (worker/index.js) med brukerens innlogging,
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
  -- pending: under sending til PowerOffice; created: ligger som ordre/fakturakladd i PowerOffice;
  -- sent: sendt til kunden fra PowerOffice; failed: PowerOffice avviste (ordrene er frigitt igjen)
  status text not null default 'pending' check (status in ('pending', 'created', 'sent', 'failed')),
  poweroffice_id text,
  poweroffice_order_no text,
  error text not null default '',
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists invoices_created_idx on public.invoices (created_at desc);

alter table public.orders add column if not exists invoice_id uuid references public.invoices (id) on delete set null;
alter table public.orders add column if not exists invoiced_at timestamptz;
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

-- Reserverer ordrene og lager fakturaradene. p_kind = 'combined' gir én faktura per kunde,
-- 'single' gir én faktura per ordre. Returnerer fakturaene med linjene Workeren sender til PowerOffice.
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
        when trim(c.customer_no) !~ '^[0-9]+$' then c.company || ' mangler kundenummer'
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
    select c.id as contact_id, c.customer_no, c.company,
           case when p_kind = 'single' then o.id end as single_id,
           array_agg(o.id order by coalesce(o.pickup_date, o.created_at::date), o.order_no) as ids,
           sum(o.price_customer) as amount
    from public.orders o
    join public.contacts c on c.id = public.order_customer_id(o)
    where o.id = any(p_order_ids)
    group by c.id, c.customer_no, c.company, case when p_kind = 'single' then o.id end
    order by c.company
  loop
    insert into public.invoices (kind, customer_contact_id, customer_no, customer_name, amount)
    values (p_kind, grp.contact_id, trim(grp.customer_no), grp.company, grp.amount)
    returning * into inv;
    update public.orders set invoice_id = inv.id where id = any(grp.ids);
    result := result || jsonb_build_object(
      'id', inv.id, 'customer_no', inv.customer_no, 'customer_name', inv.customer_name, 'amount', inv.amount,
      'orders', (
        select jsonb_agg(jsonb_build_object(
          'id', o.id, 'order_no', o.order_no, 'pickup_date', o.pickup_date, 'delivery_date', o.delivery_date,
          'sender', o.sender, 'receiver', o.receiver, 'price', o.price_customer,
          'colli', (select coalesce(sum(qty), 0) from public.order_colli where order_id = o.id),
          'weight', (select coalesce(sum(qty * weight_kg), 0) from public.order_colli where order_id = o.id)
        ) order by array_position(grp.ids, o.id))
        from public.orders o where o.id = any(grp.ids)
      ));
  end loop;
  return result;
end $$;

-- PowerOffice tok imot fakturaen: marker ordrene som fakturert.
create or replace function public.finish_invoicing(p_invoice_id uuid, p_poweroffice_id text, p_order_no text, p_sent boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_invoice() then raise exception 'Du har ikke faktureringstilgang'; end if;
  update public.invoices set status = case when p_sent then 'sent' else 'created' end,
    poweroffice_id = p_poweroffice_id, poweroffice_order_no = p_order_no, error = ''
  where id = p_invoice_id;
  update public.orders set status = 'invoiced', invoiced_at = now() where invoice_id = p_invoice_id;
end $$;

-- PowerOffice avviste fakturaen: frigi ordrene så de kan faktureres på nytt.
create or replace function public.fail_invoicing(p_invoice_id uuid, p_error text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_invoice() then raise exception 'Du har ikke faktureringstilgang'; end if;
  update public.invoices set status = 'failed', error = left(coalesce(p_error, ''), 2000) where id = p_invoice_id;
  update public.orders set invoice_id = null where invoice_id = p_invoice_id and status <> 'invoiced';
end $$;

revoke execute on function public.start_invoicing(uuid[], text) from anon, public;
revoke execute on function public.finish_invoicing(uuid, text, text, boolean) from anon, public;
revoke execute on function public.fail_invoicing(uuid, text) from anon, public;
grant execute on function public.can_invoice() to authenticated;
grant execute on function public.start_invoicing(uuid[], text) to authenticated;
grant execute on function public.finish_invoicing(uuid, text, text, boolean) to authenticated;
grant execute on function public.fail_invoicing(uuid, text) to authenticated;
