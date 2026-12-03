-- "Kasse heute" on the kitchen's Übersicht (docs/KUECHE_SUBDOMAIN.md, Inhaber 02.12.2026: "in übersicht muss die küche
-- sehen wieviel umsatz sie täglich gemacht haben, damit sie die kasse zählen können").
--
-- get_kitchen_till_today_v1(p_tenant_id): today's aggregates only, for the roles at the till (kitchen and cashier; owner
-- and admin see every figure anyway). No parameter chooses a day: the window is always the tenant's current local day,
-- from midnight in its time zone (tenants.timezone, Berlin by default) until now, so the kitchen sees no history and no
-- other day. It returns sums and counts only, never an order, a customer or a line.
--
-- It counts like the HelloCash receipts (docs/HELLOCASH.md "Belege", order_receipts trigger, 202610231401): a sale is
-- booked when its payment is paid (cash when it is collected, card at the counter or on the Solo, online when the
-- payment came in); a cancelled order or a refunded payment cancels it. So an order counts when payment_status is
-- 'paid', it is not cancelled and not refunded; gross is total_cents (all lines, delivery fee and deposit, after
-- discounts), split by payment method: cash (Bar: the expected amount in the till), card (SumUp, at the counter, kiosk
-- or Solo) and online (Stripe, PayPal). orders: those counted orders (cancellations are not in it); cancelled: orders
-- of today cancelled or refunded, for information.
-- Differences to the HelloCash Z-Bon (Tagesabschluss) are documented in docs/KUECHE_SUBDOMAIN.md "Kasse heute".
--
-- Explicit GRANT/REVOKE (docs/DATA_API_GRANTS.md). Not applied by this PR: the operator applies it before the merge.

create function public.get_kitchen_till_today_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_from timestamptz; v_day date; v_result jsonb;
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin,cashier,kitchen}') then
    raise exception 'Not allowed' using errcode = '42501', hint = 'forbidden';
  end if;
  select coalesce(nullif(timezone, ''), 'Europe/Berlin') into v_tz from public.tenants where id = p_tenant_id;
  begin
    v_day := (now() at time zone coalesce(v_tz, 'Europe/Berlin'))::date;
    v_from := v_day::timestamp at time zone coalesce(v_tz, 'Europe/Berlin');
  exception when others then
    v_tz := 'Europe/Berlin';
    v_day := (now() at time zone v_tz)::date;
    v_from := v_day::timestamp at time zone v_tz;
  end;

  with today as (
    select o.payment_method::text as method, o.total_cents,
      (o.payment_status = 'paid' and o.status <> 'cancelled') as counts,
      (o.status = 'cancelled' or o.payment_status = 'refunded') as cancelled
    from public.orders o
    where o.tenant_id = p_tenant_id and o.created_at >= v_from and o.created_at <= now()
  )
  select jsonb_build_object(
    'day', to_char(v_day, 'YYYY-MM-DD'),
    'since', v_from,
    'cashCents', coalesce(sum(total_cents) filter (where counts and method = 'cash'), 0),
    'cardCents', coalesce(sum(total_cents) filter (where counts and method = 'card'), 0),
    'onlineCents', coalesce(sum(total_cents) filter (where counts and method in ('stripe','paypal')), 0),
    'totalCents', coalesce(sum(total_cents) filter (where counts), 0),
    'orders', count(*) filter (where counts),
    'cancelled', count(*) filter (where cancelled))
  into v_result from today;
  return v_result;
end $$;

comment on function public.get_kitchen_till_today_v1(uuid) is
  'Kasse heute: today''s paid gross by payment method (cash, card, online), counted orders and cancellations of the tenant''s current local day. Aggregates only; no other day.';

revoke all on function public.get_kitchen_till_today_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_kitchen_till_today_v1(uuid) to authenticated;
