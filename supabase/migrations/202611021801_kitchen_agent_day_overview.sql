-- Küchen-Agent (Usta): the overview of one day (docs/KUECHEN_AGENT.md). Owner's word of 02.11.2026: "ja aber nur
-- küchenagent, der dann alles erzählt". A question about the day ("wie läuft es heute?", "wie viele Bestellungen hatten
-- wir gestern?", "was ist noch nicht kassiert?") needs the whole day, not only the 30 newest orders the agent reads one
-- by one (kitchen_agent_orders_v1, kitchen_agent_orders_of_day_v1).
--
-- * kitchen_agent_day_overview_v1: counts and sums of the orders created on one calendar day in the restaurant's time
--   zone (tenants.timezone, default Europe/Berlin), today or one of the 13 days before: by status (picked_up split into
--   collected pickups and deliveries on their way), by type and by channel; the total without cancelled orders; paid,
--   open and failed payments; handed over but not cashed (cash or card at the counter, payment not confirmed); orders
--   with a receipt problem (failed or unknown) or a failed print; the first and last order time. Only numbers, sums
--   and times: never an order, a customer's name, phone, e-mail, address, a note, an item or any other free text.
--   Same gates (switch on, restaurant active, role released: kitchen_agent_role) and the same row visibility (drivers:
--   deliveries only) as the two read functions; receipt and print problems count only the orders whose receipt and
--   print state the role may see (as kitchen_agent_order_json: kitchen pickups, drivers deliveries, the others every
--   order), with that number of orders alongside. Under the caller's JWT; no service-role path.
-- kitchen_agent_orders_v1 and kitchen_agent_orders_of_day_v1 stay as they are.
-- Explicit grants on every new object (docs/DATA_API_GRANTS.md).

create function public.kitchen_agent_day_overview_v1(p_tenant_id uuid, p_day date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.kitchen_agent_role(p_tenant_id); v_tz text; v_today date; v_from timestamptz; v_to timestamptz;
  v_result jsonb; begin
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  v_today := (now() at time zone v_tz)::date;
  if p_day is null or p_day > v_today or p_day < v_today - 13 then
    raise exception 'Only today and the 13 days before' using errcode = '22023', hint = 'day_out_of_range';
  end if;
  v_from := p_day::timestamp at time zone v_tz;
  v_to := (p_day + 1)::timestamp at time zone v_tz;
  with o as (
    select x.status::text as status, x.order_type::text as order_type, x.channel::text as channel, x.payment_method::text as payment_method,
      x.payment_status::text as payment_status, x.total_cents, x.created_at, v.visible,
      v.visible and exists (select 1 from public.order_receipts r where r.tenant_id = x.tenant_id and r.order_id = x.id
        and r.status::text in ('failed', 'unknown')) as receipt_problem,
      v.visible and exists (select 1 from public.print_jobs p where p.tenant_id = x.tenant_id and p.order_id = x.id
        and p.status::text = 'failed') as print_failed
    from public.orders x
    cross join lateral (select v_role in ('owner','admin','staff','cashier') or (v_role = 'kitchen' and x.order_type = 'pickup')
      or (v_role = 'driver' and x.order_type = 'delivery') as visible) v
    where x.tenant_id = p_tenant_id
      and (v_role <> 'driver' or x.order_type = 'delivery')
      and x.created_at >= v_from and x.created_at < v_to)
  select jsonb_build_object(
    'role', v_role,
    'day', p_day,
    'total', count(*),
    'byStatus', jsonb_build_object(
      'new', count(*) filter (where status = 'new'),
      'confirmed', count(*) filter (where status = 'confirmed'),
      'in_preparation', count(*) filter (where status = 'in_preparation'),
      'ready', count(*) filter (where status = 'ready'),
      'picked_up', count(*) filter (where status = 'picked_up' and order_type = 'pickup'),
      'on_the_way', count(*) filter (where status = 'picked_up' and order_type = 'delivery'),
      'delivered', count(*) filter (where status = 'delivered'),
      'cancelled', count(*) filter (where status = 'cancelled')),
    'byType', jsonb_build_object(
      'pickup', count(*) filter (where order_type = 'pickup'),
      'delivery', count(*) filter (where order_type = 'delivery')),
    'byChannel', jsonb_build_object(
      'online', count(*) filter (where channel = 'online'),
      'counter', count(*) filter (where channel = 'counter'),
      'phone', count(*) filter (where channel = 'phone')),
    'totalCents', coalesce(sum(total_cents) filter (where status <> 'cancelled'), 0),
    'paid', jsonb_build_object(
      'count', count(*) filter (where status <> 'cancelled' and payment_status = 'paid'),
      'cents', coalesce(sum(total_cents) filter (where status <> 'cancelled' and payment_status = 'paid'), 0)),
    'openPayments', jsonb_build_object(
      'count', count(*) filter (where status <> 'cancelled' and payment_status in ('pending', 'authorized')),
      'cents', coalesce(sum(total_cents) filter (where status <> 'cancelled' and payment_status in ('pending', 'authorized')), 0)),
    'handedOverUnpaid', jsonb_build_object(
      'count', count(*) filter (where ((status = 'picked_up' and order_type = 'pickup') or status = 'delivered')
        and payment_method in ('cash', 'card') and payment_status <> 'paid'),
      'cents', coalesce(sum(total_cents) filter (where ((status = 'picked_up' and order_type = 'pickup') or status = 'delivered')
        and payment_method in ('cash', 'card') and payment_status <> 'paid'), 0)),
    'failedPayments', count(*) filter (where payment_status = 'failed'),
    'refunded', count(*) filter (where payment_status = 'refunded'),
    'receiptsVisibleOrders', count(*) filter (where visible),
    'receiptProblems', count(*) filter (where receipt_problem),
    'printFailed', count(*) filter (where print_failed),
    'firstAt', min(created_at),
    'lastAt', max(created_at))
  into v_result from o;
  return v_result;
end $$;
revoke all on function public.kitchen_agent_day_overview_v1(uuid, date) from public, anon;
grant execute on function public.kitchen_agent_day_overview_v1(uuid, date) to authenticated;
comment on function public.kitchen_agent_day_overview_v1(uuid, date) is
  'Kitchen agent read model: counts and sums of the orders created on one day (restaurant time zone, today or the 13 days before), no order or customer data; same gates as kitchen_agent_orders_v1.';
