-- Kontaktperson på fakturaen: PowerOffice krever kontaktperson (Deres referanse) for å sende EHF.
-- EHF krever også postadresse med postnummer. invoice_json tar nå med kontaktperson og fakturaadresse
-- (ellers besøksadresse) fra kontaktboken. Trygt å kjøre flere ganger.
alter table public.orders add column if not exists invoice_text text not null default '';

create or replace function public.invoice_json(p_invoice_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', i.id, 'kind', i.kind, 'doc_no', i.doc_no, 'status', i.status, 'created_at', i.created_at,
    'customer_no', i.customer_no, 'customer_name', i.customer_name, 'org_no', trim(coalesce(c.org_no, '')),
    'contact_person', trim(coalesce(c.contact_person, '')),
    'address', case when trim(coalesce(c.invoice_address, '')) <> '' and trim(coalesce(c.invoice_zip, '')) <> ''
      then jsonb_build_object('address', trim(c.invoice_address), 'zip', trim(c.invoice_zip), 'city', trim(coalesce(c.invoice_city, '')))
      else jsonb_build_object('address', trim(coalesce(c.address, '')), 'zip', trim(coalesce(c.zip, '')), 'city', trim(coalesce(c.city, ''))) end,
    'amount', i.amount,
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'order_no', o.order_no, 'pickup_date', o.pickup_date, 'delivery_date', o.delivery_date,
        'sender', o.sender, 'receiver', o.receiver, 'price', o.price_customer, 'vat_free', o.vat_free, 'invoice_text', o.invoice_text,
        'colli', (select coalesce(sum(qty), 0) from public.order_colli where order_id = o.id),
        'weight', (select coalesce(sum(qty * weight_kg), 0) from public.order_colli where order_id = o.id)
      ) order by coalesce(o.pickup_date, o.created_at::date), o.order_no)
      from public.orders o where o.invoice_id = i.id
    ), '[]'::jsonb))
  from public.invoices i
  left join public.contacts c on c.id = i.customer_contact_id
  where i.id = p_invoice_id and public.is_staff();
$$;
