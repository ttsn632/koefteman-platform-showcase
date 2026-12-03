-- An online order paid by Stripe or PayPal reaches the kitchen only once its payment is paid (owner's word 11.11.2026:
-- "Wenn ein Kunde Zahlung abbricht landet es trotzdem in der Küche das soll nicht passieren.").
-- Before, an order whose checkout the customer aborted (or whose payment failed or is still open) stayed `new` on
-- Bestellungen with "Bestellung annehmen"; accepting it (on Bestellungen, through Usta's accept_order_v1 or a direct
-- update) moved it to `confirmed`, and from there the kitchen board showed it without looking at the payment.
-- * orders: until it is paid, such an order leaves `new` only to `cancelled` (Storno, expire_unpaid_online_orders_v1);
--   accepting it is refused (22023, hint online_payment_open) for every caller and path. Once the provider path has
--   marked it paid it is accepted as before.
-- * print_jobs: no kitchen ticket for such an order (22023, hint online_payment_open), whichever path queues it.
-- Cash and card orders (paid at pickup or at the Theke) are unchanged. HelloCash is unchanged: a Stripe/PayPal sale is
-- queued only when the payment is paid (queue_order_receipts), so an aborted payment never created a receipt.

create function public.guard_unpaid_online_order_status() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if old.status = 'new' and new.status not in ('new', 'cancelled')
     and new.payment_method in ('stripe', 'paypal') and new.payment_status <> 'paid' then
    raise exception 'online order is not paid yet' using errcode = '22023', hint = 'online_payment_open';
  end if;
  return new;
end $$;
revoke all on function public.guard_unpaid_online_order_status() from public, anon, authenticated, service_role;
create trigger orders_unpaid_online_status_guard before update of status on public.orders
  for each row execute function public.guard_unpaid_online_order_status();

create function public.guard_unpaid_online_kitchen_print() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.receipt_type = 'kitchen' and exists (select 1 from public.orders o
       where o.id = new.order_id and o.tenant_id = new.tenant_id
         and o.payment_method in ('stripe', 'paypal') and o.payment_status <> 'paid') then
    raise exception 'online order is not paid yet' using errcode = '22023', hint = 'online_payment_open';
  end if;
  return new;
end $$;
revoke all on function public.guard_unpaid_online_kitchen_print() from public, anon, authenticated, service_role;
create trigger print_jobs_unpaid_online_kitchen_guard before insert on public.print_jobs
  for each row execute function public.guard_unpaid_online_kitchen_print();
