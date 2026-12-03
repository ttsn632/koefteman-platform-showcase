-- "Karte" for an open kiosk order at the counter goes through the Theke's SumUp Solo (docs/KIOSK.md, docs/SUMUP.md).
-- Bug from the owner's test (30.11.2026): a kiosk order "An der Kasse bezahlen", "Karte" at the Theke, no Solo dialog,
-- the order was paid at once. settle_kiosk_order_v1 (202611301802_kiosk.sql) took 'card' on the word of the client.
-- Now, while the Theke's Solo is ready (sumup_theke_status_v1: Cloud API on, Solo paired, credentials stored), a kiosk
-- order turns card-paid only together with a successful checkout on the Theke's Solo for exactly its total, which is
-- then bound to the order (one checkout pays one order). Without a ready Solo the Theke's manual card flow stays (amount
-- typed on the terminal, "Karte bezahlt"), as for a Theke sale. Cash is unchanged.
-- Same for an open online (shop) order paid by card at the counter (owner's decision 01.12.2026): with the Theke's Solo
-- ready it turns card-paid only through settle_kiosk_order_v1 with a successful Theke checkout of exactly its total; its
-- cash confirmation ("Barzahlung bestätigen") is unchanged. Phone orders keep the manual "Kartenzahlung bestätigen"
-- (docs/KITCHEN_DELIVERY_UX.md, "Karte über SumUp Solo Lite von Hand").
-- Sets up 202611011601_sumup_cloud.sql and 202611301802_kiosk.sql. Only applied on the owner's word.

-- The order a Theke checkout paid (a kiosk order settled at the counter); null for a Theke sale or a kiosk's own checkout.
alter table public.sumup_reader_checkouts add column order_id uuid references public.orders(id) on delete set null;
create unique index sumup_reader_checkouts_order_uidx on public.sumup_reader_checkouts(order_id) where order_id is not null;
comment on column public.sumup_reader_checkouts.order_id is
  'The open kiosk or online order this Theke checkout paid at the counter (settle_kiosk_order_v1); null otherwise.';

-- Whether the Theke takes cards on its Solo (the Theke's own rule, sumup_theke_status_v1).
create function public.theke_solo_ready(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((public.sumup_theke_status_v1(p_tenant_id) ->> 'readerReady')::boolean, false)
$$;
revoke all on function public.theke_solo_ready(uuid) from public, anon, authenticated, service_role;

-- Same rules as 202611301802, plus: an open kiosk or online order turns card-paid (any path, also a direct update by
-- staff) only with a successful Theke checkout of its total bound to it, while the Theke's Solo is ready. Security
-- definer: it reads the checkouts and the SumUp settings, which no Data API role may read.
create or replace function public.guard_kiosk_order_payment() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.channel is distinct from 'kiosk' and new.channel is distinct from 'online' then return new; end if;
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' and new.payment_method = 'card'
     and public.theke_solo_ready(new.tenant_id)
     and not exists (select 1 from public.sumup_reader_checkouts c
       where c.tenant_id = new.tenant_id and c.order_id = new.id and c.kiosk_id is null
         and c.status = 'successful' and c.amount_cents = new.total_cents) then
    raise exception 'a card payment of a kiosk or online order at the counter needs a successful payment on the Theke''s Solo'
      using errcode = '22023', hint = 'kiosk_card_needs_solo';
  end if;
  if new.channel is distinct from 'kiosk' then return new; end if;
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' and new.status = 'new' then
    new.status := 'confirmed';
  end if;
  if old.status = 'new' and new.status not in ('new', 'cancelled') and new.payment_status <> 'paid' then
    raise exception 'kiosk order is not paid yet' using errcode = '22023', hint = 'kiosk_payment_open';
  end if;
  return new;
end $$;
revoke all on function public.guard_kiosk_order_payment() from public, anon, authenticated, service_role;

-- The counter takes the payment of an open kiosk order, or the card payment of an open online order paid by card. Card
-- with the Theke's Solo ready: p_sumup_idempotency_key names the Theke checkout (/api/sumup/checkout) that SumUp confirmed
-- for exactly the order's total; it is bound to the order. Card without a ready Solo: the manual flow (no key). Cash (kiosk
-- only): no key. An online order keeps its status; only a kiosk order is confirmed (trigger) and, drinks only, ready.
drop function public.settle_kiosk_order_v1(uuid, uuid, public.payment_method, text);
create function public.settle_kiosk_order_v1(p_tenant_id uuid, p_order_id uuid, p_payment_method public.payment_method,
  p_source text default 'admin_ui', p_sumup_idempotency_key text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; o public.orders%rowtype; c public.sumup_reader_checkouts%rowtype; begin
  v_role := public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  perform public.assert_tenant_writable(p_tenant_id);
  if p_payment_method is null or p_payment_method not in ('cash', 'card') then
    raise exception 'counter payment must be cash or card' using errcode = '22023';
  end if;
  if p_payment_method = 'cash' and p_sumup_idempotency_key is not null then
    raise exception 'a cash payment has no card checkout' using errcode = '22023';
  end if;
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id for update;
  if not found or not (o.channel = 'kiosk' or (o.channel = 'online' and o.payment_method = 'card' and p_payment_method = 'card'
      and o.payment_status in ('pending', 'paid'))) then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  if o.status = 'cancelled' then raise exception 'order is cancelled' using errcode = '22023', hint = 'order_cancelled'; end if;
  if o.payment_status = 'paid' then
    -- With a key: whether that Theke checkout is the one that paid this order (otherwise it was charged on top: refund).
    return jsonb_build_object('orderId', o.id, 'orderNumber', o.order_number, 'status', o.status, 'paymentMethod', o.payment_method, 'changed', false)
      || case when p_sumup_idempotency_key is null then '{}'::jsonb else jsonb_build_object('bound', exists (
        select 1 from public.sumup_reader_checkouts where tenant_id = p_tenant_id and idempotency_key = p_sumup_idempotency_key
          and kiosk_id is null and order_id = o.id)) end;
  end if;
  if p_payment_method = 'card' and p_sumup_idempotency_key is not null then
    select * into c from public.sumup_reader_checkouts
     where tenant_id = p_tenant_id and idempotency_key = p_sumup_idempotency_key and kiosk_id is null for update;
    -- Only a checkout started for this order (after it was placed); an older one belongs to an earlier sale.
    if not found or c.created_at < o.created_at then
      raise exception 'card checkout not found' using errcode = 'P0002', hint = 'checkout_not_found';
    end if;
    if c.status <> 'successful' then
      raise exception 'the card payment is not confirmed by SumUp' using errcode = '22023', hint = 'payment_open';
    end if;
    if c.amount_cents <> o.total_cents then
      raise exception 'the card payment does not match the order total' using errcode = '22023', hint = 'amount_mismatch';
    end if;
    if c.order_id is not null and c.order_id <> o.id then
      raise exception 'the card payment already paid another order' using errcode = '22023', hint = 'checkout_used';
    end if;
    update public.sumup_reader_checkouts set order_id = o.id, updated_at = now() where id = c.id;
  elsif p_payment_method = 'card' and public.theke_solo_ready(p_tenant_id) then
    raise exception 'a card payment of a kiosk or online order at the counter needs a successful payment on the Theke''s Solo'
      using errcode = '22023', hint = 'kiosk_card_needs_solo';
  end if;
  update public.orders set payment_method = p_payment_method, payment_status = 'paid', updated_at = now()
   where id = o.id returning * into o;
  if o.channel = 'kiosk' and o.status = 'confirmed' and public.order_is_drinks_only(o.id) then
    update public.orders set status = 'ready', updated_at = now() where id = o.id returning * into o;
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, case when o.channel = 'kiosk' then 'order.kiosk_paid' else 'order.online_card_paid' end, o.id::text,
    jsonb_build_object('paymentStatus', 'pending'), jsonb_build_object('paymentStatus', 'paid', 'paymentMethod', p_payment_method,
      'orderNumber', o.order_number, 'totalCents', o.total_cents, 'sumupCheckoutId', c.id));
  return jsonb_build_object('orderId', o.id, 'orderNumber', o.order_number, 'status', o.status, 'paymentMethod', o.payment_method, 'changed', true);
end $$;
revoke all on function public.settle_kiosk_order_v1(uuid, uuid, public.payment_method, text, text) from public, anon;
grant execute on function public.settle_kiosk_order_v1(uuid, uuid, public.payment_method, text, text) to authenticated;
comment on function public.settle_kiosk_order_v1(uuid, uuid, public.payment_method, text, text) is
  'Counter payment of an open kiosk order, or of an open online order paid by card (docs/KIOSK.md): cash (kiosk), or card on the Theke''s Solo (a successful checkout of exactly the total, bound to the order); manual card only without a ready Solo.';
