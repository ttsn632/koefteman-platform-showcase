-- Küchen-Agent (Usta): the orders of one day (docs/KUECHEN_AGENT.md). Report of 02.11.2026: "er wusste nicht, dass ich
-- gestern eine Bestellung hatte, 34646". A question without an order number ("hatte ich gestern Bestellungen?") reads
-- the restaurant's current orders (kitchen_agent_orders_v1: open ones and those changed in the last 12 hours), so a
-- finished order of yesterday was never in the agent's context. By its number an order is found at any age (unchanged).
--
-- * kitchen_agent_orders_of_day_v1: the orders created on one calendar day in the restaurant's time zone
--   (tenants.timezone, default Europe/Berlin), today or one of the 13 days before, newest first, at most 30, with the
--   day's total count. Same gates (switch on, restaurant active, role released: kitchen_agent_role), same row
--   visibility (drivers: deliveries only) and the same explicit operational columns (kitchen_agent_order_json) as
--   kitchen_agent_orders_v1. Under the caller's JWT; no service-role path.
-- kitchen_agent_orders_v1 (202611021401, in production) stays as it is.
-- Explicit grants on every new object (docs/DATA_API_GRANTS.md).

create function public.kitchen_agent_orders_of_day_v1(p_tenant_id uuid, p_day date, p_limit integer default 30)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.kitchen_agent_role(p_tenant_id); v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 30);
  v_tz text; v_today date; v_from timestamptz; v_to timestamptz; begin
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  v_today := (now() at time zone v_tz)::date;
  if p_day is null or p_day > v_today or p_day < v_today - 13 then
    raise exception 'Only today and the 13 days before' using errcode = '22023', hint = 'day_out_of_range';
  end if;
  v_from := p_day::timestamp at time zone v_tz;
  v_to := (p_day + 1)::timestamp at time zone v_tz;
  return jsonb_build_object(
    'role', v_role,
    'receiptsEnabled', exists (select 1 from public.tenant_integrations t where t.tenant_id = p_tenant_id
      and public.receipt_provider_supported(t.provider) and t.configuration ->> 'receipts_enabled' = 'true'),
    'day', p_day,
    'total', (select count(*) from public.orders x
               where x.tenant_id = p_tenant_id and (v_role <> 'driver' or x.order_type = 'delivery')
                 and x.created_at >= v_from and x.created_at < v_to),
    'orders', coalesce((
      select jsonb_agg(public.kitchen_agent_order_json(o, v_role) order by o.created_at desc)
      from public.orders o
      where o.id in (select x.id from public.orders x
                      where x.tenant_id = p_tenant_id
                        and (v_role <> 'driver' or x.order_type = 'delivery')
                        and x.created_at >= v_from and x.created_at < v_to
                      order by x.created_at desc
                      limit v_limit)), '[]'::jsonb));
end $$;
revoke all on function public.kitchen_agent_orders_of_day_v1(uuid, date, integer) from public, anon;
grant execute on function public.kitchen_agent_orders_of_day_v1(uuid, date, integer) to authenticated;
comment on function public.kitchen_agent_orders_of_day_v1(uuid, date, integer) is
  'Kitchen agent read model: orders created on one day (restaurant time zone, today or the 13 days before), operational columns only; same gates as kitchen_agent_orders_v1.';
