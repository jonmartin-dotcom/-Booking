-- Ny ordrestatus «Klar til fakturering» (ready_to_invoice), mellom Levert og Fakturert. Trygt å kjøre flere ganger.
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders add constraint orders_status_check
  check (status in ('booked', 'assigned', 'picked_up', 'delivered', 'ready_to_invoice', 'invoiced', 'cancelled'));
