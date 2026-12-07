-- Newer Supabase projects do not expose new tables to the Data API automatically.
-- Grant the signed-in role access explicitly; row level security still decides which rows.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.save_order(jsonb, jsonb) to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant select on public.driver_orders to authenticated;
