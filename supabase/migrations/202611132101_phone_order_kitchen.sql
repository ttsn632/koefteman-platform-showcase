-- A phone order ("Telefon · später" at the Theke, channel phone) goes to the kitchen like an online pickup order (owner's
-- word 13.11.2026: "b. weil wenn es eine große bestellung ist ist es schwiereig"; this reverses the decision of 11.11.2026,
-- "nein telefon nicjt in die küche lassen", for phone orders only). It is created `confirmed` with the payment open
-- (create_counter_order_v1, unchanged), shows on the kitchen board as "Telefon · unbezahlt" and is paid and handed over
-- at pickup at the Theke / Bestellungen through the existing "Bar-/Kartenzahlung bestätigen", never on the kitchen board
-- (docs/KITCHEN_DELIVERY_UX.md "Telefon-Bestellungen").
-- * Kitchen ticket: when a network printer is assigned to the kitchen ticket, the database now queues it when a phone
--   order comes in, as it does for an online cash/card order (trigger 'phone_order_received'). The order row is inserted
--   before its items, so a drinks-only phone order still gets this kitchen ticket (as a drinks-only online order does,
--   docs/KITCHEN_DELIVERY_UX.md "Nur Getränke"); on the board it goes straight to ready. Nothing else changes: Theke
--   orders (channel counter) still get no kitchen ticket; online orders are queued exactly as before; the receipt of a
--   phone order is printed when it is paid at the Theke / Bestellungen, never by this trigger.
-- * Unpaid online orders stay out of the kitchen unchanged (202611111001): its guards look at Stripe/PayPal only, and a
--   phone order is always cash or card (create_counter_order_v1), so the exception is for the phone channel alone.
-- Body of 202610291401 with the phone branch added; server_enqueue_order_print (one job per order and type) unchanged.

create or replace function public.queue_order_server_print() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.channel = 'phone' then
    begin
      if tg_op = 'INSERT' and new.status <> 'cancelled' then
        perform public.server_enqueue_order_print(new, 'kitchen', 'phone_order_received');
      end if;
    exception when others then
      raise warning 'server print of order % not queued (%)', new.id, sqlstate;
    end;
    return null;
  end if;
  if new.channel is distinct from 'online' then return null; end if;
  begin
    if tg_op = 'INSERT' and new.status = 'new' and new.payment_method in ('cash','card')
       and new.payment_status not in ('paid','failed','refunded') then
      perform public.server_enqueue_order_print(new, 'kitchen', 'order_received');
    end if;
    if new.payment_status = 'paid' and (tg_op = 'INSERT' or old.payment_status is distinct from 'paid') and new.status <> 'cancelled'
       and exists (select 1 from public.order_receipts r where r.tenant_id = new.tenant_id and r.order_id = new.id
         and r.provider = 'hellocash' and r.kind = 'sale' and r.status in ('pending','parked','sending','unknown','issued')) then
      perform public.server_enqueue_order_print(new, 'online_fiscal', 'order_paid');
    end if;
  exception when others then
    raise warning 'server print of order % not queued (%)', new.id, sqlstate;
  end;
  return null;
end $$;
revoke all on function public.queue_order_server_print() from public, anon, authenticated, service_role;
