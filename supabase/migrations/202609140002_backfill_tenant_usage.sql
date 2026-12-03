-- Backfill usage for orders that existed before tenant usage metering was enabled.

insert into public.tenant_usage_events (
  tenant_id, metric, quantity, reference_type, reference_id, metadata, occurred_at
)
select
  o.tenant_id,
  'orders_created',
  1,
  'order',
  o.id,
  jsonb_build_object('order_type', o.order_type, 'payment_method', o.payment_method),
  o.created_at
from public.orders o
on conflict do nothing;

insert into public.tenant_usage_events (
  tenant_id, metric, quantity, amount_cents, reference_type, reference_id, metadata, occurred_at
)
select
  o.tenant_id,
  'orders_completed',
  1,
  o.total_cents,
  'order',
  o.id,
  jsonb_build_object('order_type', o.order_type, 'payment_method', o.payment_method),
  o.updated_at
from public.orders o
where (o.order_type = 'pickup' and o.status = 'picked_up')
   or (o.order_type = 'delivery' and o.status = 'delivered')
on conflict do nothing;

insert into public.tenant_usage_events (
  tenant_id, metric, quantity, amount_cents, reference_type, reference_id, metadata, occurred_at
)
select
  o.tenant_id,
  'orders_cancelled',
  1,
  o.total_cents,
  'order',
  o.id,
  jsonb_build_object('order_type', o.order_type, 'payment_method', o.payment_method),
  o.updated_at
from public.orders o
where o.status = 'cancelled'
on conflict do nothing;

create or replace view public.tenant_usage_daily
with (security_invoker = true)
as
select
  tenant_id,
  (occurred_at at time zone 'UTC')::date as usage_date,
  coalesce(sum(quantity) filter (where metric = 'orders_created'), 0)::bigint as orders_created,
  coalesce(sum(quantity) filter (where metric = 'orders_completed'), 0)::bigint as orders_completed,
  coalesce(sum(quantity) filter (where metric = 'orders_cancelled'), 0)::bigint as orders_cancelled,
  coalesce(sum(amount_cents) filter (where metric = 'orders_completed'), 0)::bigint as completed_gmv_cents
from public.tenant_usage_events
group by tenant_id, (occurred_at at time zone 'UTC')::date;
