-- Fraktbetaler: en kunde som betaler frakten uavhengig av hente- og leveringssted
-- (speditørgods og meglergods). Kjøres etter de andre migreringene. Trygt å kjøre flere ganger.

alter table public.orders add column if not exists payer_contact_id uuid references public.contacts (id) on delete set null;
create index if not exists orders_payer_idx on public.orders (payer_contact_id);

-- "Faktureres til" får et tredje valg: annen kunde (fraktbetaler)
alter table public.orders drop constraint if exists orders_bill_to_check;
alter table public.orders add constraint orders_bill_to_check check (bill_to in ('sender', 'receiver', 'payer'));

-- Hvem fakturerer en ordre: avsender, mottaker eller valgt fraktbetaler
create or replace function public.order_customer_id(o public.orders) returns uuid
language sql stable as $$
  select case o.bill_to
    when 'receiver' then o.receiver_contact_id
    when 'payer' then o.payer_contact_id
    else o.sender_contact_id
  end;
$$;
