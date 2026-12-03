-- Küchen-Agent (Usta, Bereich Bestellungen; docs/KUECHEN_AGENT.md): the agent in the admin's agent panel answers
-- questions about orders (status, payment, receipt, print; "was ist mit Bestellung 34646?") and proposes to accept a
-- new order, which runs only when the signed-in person clicks the confirmation card.
--
-- * tenant_kitchen_agent_settings: the per-restaurant switch (no row or enabled=false: off) and the roles it is
--   released for (default: kitchen only). Platform-managed: no tenant role reads or writes the table; the operator sets
--   it with set_kitchen_agent_v1 (service role / SQL editor, audited in platform_audit_events). This migration switches
--   it on for no restaurant.
-- * kitchen_agent_access_v1: what the admin and the Worker ask under the caller's JWT (switch on? role released?).
-- * kitchen_agent_orders_v1: the agent's read model under the caller's JWT, only while the switch is on and the role
--   released. Explicit operational columns only: numbers, channel, type, status, payment method and state, amounts,
--   times, item names and counts (a free line without product: "Freie Position", never the typed name), receipt and print job states with their codes. Never the customer's name, phone,
--   e-mail, address, the order notes or any other free text (no receipt error message, no print error text, no
--   receipt link or lines).
-- * accept_order_v1: "Bestellung annehmen" as the boards do it (only an order that is still new becomes confirmed; the
--   same roles as orders_member_update for this change: owner, admin, staff, cashier, kitchen), with the channel in
--   the audit trail (tenant_admin_audit_events 'order.accepted'). Source 'ai' additionally needs the agent switch on
--   and the caller's role released. Runs under the caller's JWT; no service-role path.
-- * ai_usage_events gains the feature 'agent' (the model calls of the agent, metered against the AI budget).
-- Explicit grants on every new object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- Switch and release per restaurant (platform-managed)
-- ---------------------------------------------------------------------------------------------
create table public.tenant_kitchen_agent_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  enabled boolean not null default false,
  released_roles public.user_role[] not null default '{kitchen}',
  updated_at timestamptz not null default now(),
  updated_by text not null check (length(updated_by) between 1 and 120)
);
alter table public.tenant_kitchen_agent_settings enable row level security;
revoke all on public.tenant_kitchen_agent_settings from public, anon, authenticated, service_role;
grant select on public.tenant_kitchen_agent_settings to service_role;
comment on table public.tenant_kitchen_agent_settings is
  'Kitchen agent switch and released roles per restaurant. Platform-managed: written by set_kitchen_agent_v1 only; no row means off.';

-- The operator's switch (service role or SQL editor). Audited in platform_audit_events with the previous and new state.
create function public.set_kitchen_agent_v1(p_tenant_id uuid, p_enabled boolean, p_released_roles public.user_role[], p_actor text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old public.tenant_kitchen_agent_settings; v_new public.tenant_kitchen_agent_settings; begin
  if p_actor is null or length(trim(p_actor)) not between 1 and 120 then
    raise exception 'Actor required' using errcode = '22023', hint = 'invalid_actor';
  end if;
  if p_enabled is null or p_released_roles is null or array_position(p_released_roles, null) is not null then
    raise exception 'Switch and roles required' using errcode = '22023', hint = 'invalid_settings';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  select * into v_old from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id for update;
  insert into public.tenant_kitchen_agent_settings(tenant_id, enabled, released_roles, updated_at, updated_by)
  values (p_tenant_id, p_enabled, (select coalesce(array_agg(distinct r order by r), '{}') from unnest(p_released_roles) r), now(), trim(p_actor))
  on conflict (tenant_id) do update set enabled = excluded.enabled, released_roles = excluded.released_roles,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by
  returning * into v_new;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (trim(p_actor), 'sql', 'kitchen_agent.set',
    case when v_old.tenant_id is null then null
      else jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_old.enabled, 'releasedRoles', to_jsonb(v_old.released_roles)) end,
    jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_new.enabled, 'releasedRoles', to_jsonb(v_new.released_roles)));
  return jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_new.enabled, 'releasedRoles', to_jsonb(v_new.released_roles));
end $$;
revoke all on function public.set_kitchen_agent_v1(uuid, boolean, public.user_role[], text) from public, anon, authenticated;
grant execute on function public.set_kitchen_agent_v1(uuid, boolean, public.user_role[], text) to service_role;

-- The caller's view of the switch: enabled (switch on and restaurant active), released (the caller's role is among
-- the released roles) and the caller's role. A non-member gets role null and released false.
create function public.kitchen_agent_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with s as (
    select coalesce((select k.enabled and t.is_active from public.tenant_kitchen_agent_settings k
                       join public.tenants t on t.id = k.tenant_id where k.tenant_id = p_tenant_id), false) as enabled,
           (select k.released_roles from public.tenant_kitchen_agent_settings k where k.tenant_id = p_tenant_id) as roles,
           public.tenant_member_role(p_tenant_id) as role)
  select jsonb_build_object('enabled', s.enabled, 'role', s.role,
    'released', s.enabled and s.role is not null and s.role = any(coalesce(s.roles, '{}'::public.user_role[])))
  from s $$;
revoke all on function public.kitchen_agent_access_v1(uuid) from public, anon;
grant execute on function public.kitchen_agent_access_v1(uuid) to authenticated;

-- The caller's role when the agent may act for them (switch on, restaurant active, role released); otherwise
-- insufficient_privilege with the hint agent_off or role_not_released. Internal.
create function public.kitchen_agent_role(p_tenant_id uuid) returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb := public.kitchen_agent_access_v1(p_tenant_id); begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501', hint = 'not_authenticated'; end if;
  if not (v->>'enabled')::boolean then raise exception 'The kitchen agent is off for this restaurant' using errcode = '42501', hint = 'agent_off'; end if;
  if not (v->>'released')::boolean then
    raise exception 'The kitchen agent is not released for this role' using errcode = '42501', hint = 'role_not_released';
  end if;
  return (v->>'role')::public.user_role;
end $$;
revoke all on function public.kitchen_agent_role(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Read model of the agent
-- ---------------------------------------------------------------------------------------------
-- Orders by number (p_order_numbers, at most 10) or, without numbers, the restaurant's current orders (open ones and
-- those changed in the last 12 hours, newest first, at most p_limit up to 30). Which orders a role sees follows the
-- orders policies (drivers: deliveries only); receipt and print states follow order_receipt_v1 (owner, admin, staff,
-- cashier: every order; kitchen: pickup; driver: delivery). The id is for the Worker to map a proposal back to the
-- order; it never goes to the model.
create function public.kitchen_agent_orders_v1(p_tenant_id uuid, p_order_numbers bigint[] default null, p_limit integer default 20)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.kitchen_agent_role(p_tenant_id); v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 30);
  v_numbers bigint[] := p_order_numbers; begin
  if v_numbers is not null and cardinality(v_numbers) > 10 then
    raise exception 'At most 10 order numbers' using errcode = '22023', hint = 'too_many_orders';
  end if;
  if v_numbers is not null and cardinality(v_numbers) = 0 then v_numbers := null; end if;
  return jsonb_build_object(
    'role', v_role,
    'receiptsEnabled', exists (select 1 from public.tenant_integrations t where t.tenant_id = p_tenant_id
      and public.receipt_provider_supported(t.provider) and t.configuration ->> 'receipts_enabled' = 'true'),
    'orders', coalesce((
      select jsonb_agg(public.kitchen_agent_order_json(o, v_role) order by o.created_at desc)
      from public.orders o
      where o.id in (select x.id from public.orders x
                      where x.tenant_id = p_tenant_id
                        and (v_role <> 'driver' or x.order_type = 'delivery')
                        and (case when v_numbers is not null then x.order_number = any(v_numbers)
                                  else x.status in ('new','confirmed','in_preparation','ready') or x.updated_at > now() - interval '12 hours' end)
                      order by x.created_at desc
                      limit case when v_numbers is not null then 10 else v_limit end)), '[]'::jsonb));
end $$;
revoke all on function public.kitchen_agent_orders_v1(uuid, bigint[], integer) from public, anon;
grant execute on function public.kitchen_agent_orders_v1(uuid, bigint[], integer) to authenticated;

-- One order for the agent: explicit columns only (see the header). Internal.
create function public.kitchen_agent_order_json(o public.orders, p_role public.user_role) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', o.id,
    'orderNumber', o.order_number,
    'channel', o.channel,
    'orderType', o.order_type,
    'status', o.status,
    'paymentMethod', o.payment_method,
    'paymentStatus', o.payment_status,
    'subtotalCents', o.subtotal_cents,
    'deliveryFeeCents', o.delivery_fee_cents,
    'discountCents', o.discount_cents,
    'totalCents', o.total_cents,
    'createdAt', o.created_at,
    'updatedAt', o.updated_at,
    'estimatedReadyAt', o.estimated_ready_at,
    'paymentExpiredAt', o.payment_expired_at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('name', case when i.product_id is null then 'Freie Position' else i.product_name end, 'quantity', i.quantity) order by i.created_at, i.id)
      from public.order_items i where i.tenant_id = o.tenant_id and i.order_id = o.id), '[]'::jsonb),
    'receiptsVisible', v.visible,
    'receipts', case when v.visible then coalesce((select jsonb_agg(jsonb_build_object('provider', r.provider, 'kind', r.kind,
        'status', r.status, 'testMode', r.test_mode, 'request', r.request, 'issuedAt', r.issued_at, 'errorCode', r.error_code)
        order by r.kind desc, r.created_at)
      from public.order_receipts r where r.tenant_id = o.tenant_id and r.order_id = o.id), '[]'::jsonb) end,
    'printJobs', case when v.visible then coalesce((select jsonb_agg(jsonb_build_object('type', p.receipt_type, 'status', p.status,
        'attempts', p.attempts, 'errorCode', p.last_error_code, 'createdAt', p.created_at, 'printedAt', p.printed_at)
        order by p.created_at)
      from public.print_jobs p where p.tenant_id = o.tenant_id and p.order_id = o.id), '[]'::jsonb) end)
  from (select p_role in ('owner','admin','staff','cashier') or (p_role = 'kitchen' and o.order_type = 'pickup')
          or (p_role = 'driver' and o.order_type = 'delivery') as visible) v $$;
revoke all on function public.kitchen_agent_order_json(public.orders, public.user_role) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- "Bestellung annehmen" with the channel in the audit trail
-- ---------------------------------------------------------------------------------------------
create function public.accept_order_v1(p_tenant_id uuid, p_order_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v public.orders%rowtype; begin
  -- Source, signed-in member of the active restaurant with an accepting role (owner, admin, staff, cashier, kitchen).
  v_role := public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  if p_source = 'ai' then perform public.kitchen_agent_role(p_tenant_id); end if;
  select * into v from public.orders where id = p_order_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002', hint = 'order_not_found'; end if;
  if v.status <> 'new' then
    return jsonb_build_object('orderId', v.id, 'orderNumber', v.order_number, 'status', v.status, 'changed', false);
  end if;
  update public.orders set status = 'confirmed', updated_at = now() where id = v.id returning * into v;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'order.accepted', v.id::text,
    jsonb_build_object('status', 'new', 'orderNumber', v.order_number), jsonb_build_object('status', 'confirmed', 'orderNumber', v.order_number));
  return jsonb_build_object('orderId', v.id, 'orderNumber', v.order_number, 'status', v.status, 'changed', true);
end $$;
revoke all on function public.accept_order_v1(uuid, uuid, text) from public, anon;
grant execute on function public.accept_order_v1(uuid, uuid, text) to authenticated;
comment on function public.accept_order_v1(uuid, uuid, text) is
  'Accept a new order (new -> confirmed) as owner, admin, staff, cashier or kitchen; audited with its source. Source ai needs the kitchen agent switched on and the role released.';

-- ---------------------------------------------------------------------------------------------
-- AI usage: the agent's model calls (feature 'agent')
-- ---------------------------------------------------------------------------------------------
alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check check (feature in ('embedding','chat','receipt','agent'));

-- As in 202611012201, with 'agent' among the features.
create or replace function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt','agent') then raise exception 'Invalid feature' using errcode = '22023', hint = 'invalid_feature'; end if;
  if p_model is null or p_model !~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$' then
    raise exception 'Invalid model' using errcode = '22023', hint = 'invalid_model';
  end if;
  if p_input_tokens is null or p_input_tokens < 0 or coalesce(p_output_tokens, 0) < 0 then
    raise exception 'Invalid token count' using errcode = '22023', hint = 'invalid_tokens';
  end if;
  if p_request_id is not null and p_request_id !~ '^[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'Invalid request id' using errcode = '22023', hint = 'invalid_request_id';
  end if;
  select * into v_price from public.ai_price_table where model = p_model;
  if v_price.model is null then select * into v_price from public.ai_price_table where model = '*'; end if;
  if v_price.model is null then raise exception 'No price for this model' using errcode = 'P0002', hint = 'no_price'; end if;
  v_cost := (p_input_tokens::numeric * v_price.input_eur_per_mtok + coalesce(p_output_tokens, 0)::numeric * v_price.output_eur_per_mtok) / 1000000;
  insert into public.ai_usage_events(tenant_id, feature, model, priced_as, input_tokens, output_tokens, cost_eur, request_id)
  values (p_tenant_id, p_feature, p_model, v_price.model, p_input_tokens, coalesce(p_output_tokens, 0), v_cost, p_request_id)
  on conflict (tenant_id, request_id) do nothing returning id into v_id;
  s := public.ai_budget_state(p_tenant_id);
  return jsonb_build_object('recorded', v_id is not null, 'costEur', case when v_id is null then 0 else round(v_cost, 6) end,
    'usedEur', s->'usedEur', 'budgetEur', s->'budgetEur', 'paused', s->'paused');
end $$;
revoke all on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text) from public, anon, authenticated;
grant execute on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text) to service_role;
