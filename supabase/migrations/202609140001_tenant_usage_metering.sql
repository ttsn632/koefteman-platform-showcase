-- Tenant usage metering foundation.
-- The first billable business metric is completed orders. Additional metrics
-- (email, storage, AI, edge requests) can be appended server-side later.

create table if not exists public.tenant_usage_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  metric text not null,
  quantity numeric(20,4) not null default 1,
  amount_cents bigint,
  reference_type text,
  reference_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (quantity >= 0)
);

create index if not exists idx_tenant_usage_events_tenant_time
  on public.tenant_usage_events(tenant_id, occurred_at desc);
create index if not exists idx_tenant_usage_events_metric_time
  on public.tenant_usage_events(metric, occurred_at desc);
create unique index if not exists idx_tenant_usage_events_reference_metric_unique
  on public.tenant_usage_events(tenant_id, metric, reference_type, reference_id)
  where reference_id is not null;

alter table public.tenant_usage_events enable row level security;

-- Tenant members may inspect their own usage, but client applications cannot
-- write usage events directly. Events are written by trusted database/server code.
create policy tenant_usage_events_select_member
  on public.tenant_usage_events
  for select
  using (public.is_tenant_member(tenant_id));

create or replace function public.record_order_usage_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- A created order is useful operational telemetry, but is not necessarily billable.
  if tg_op = 'INSERT' then
    insert into public.tenant_usage_events (
      tenant_id, metric, quantity, reference_type, reference_id, metadata, occurred_at
    ) values (
      new.tenant_id,
      'orders_created',
      1,
      'order',
      new.id,
      jsonb_build_object('order_type', new.order_type, 'payment_method', new.payment_method),
      new.created_at
    ) on conflict do nothing;
    return new;
  end if;

  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    -- Pickup is completed when handed to the customer.
    if new.order_type = 'pickup'
       and new.status = 'picked_up'
       and old.status <> 'picked_up' then
      insert into public.tenant_usage_events (
        tenant_id, metric, quantity, amount_cents, reference_type, reference_id, metadata, occurred_at
      ) values (
        new.tenant_id,
        'orders_completed',
        1,
        new.total_cents,
        'order',
        new.id,
        jsonb_build_object('order_type', new.order_type, 'payment_method', new.payment_method),
        now()
      ) on conflict do nothing;
    end if;

    -- Delivery is completed only after the driver marks it delivered.
    if new.order_type = 'delivery'
       and new.status = 'delivered'
       and old.status <> 'delivered' then
      insert into public.tenant_usage_events (
        tenant_id, metric, quantity, amount_cents, reference_type, reference_id, metadata, occurred_at
      ) values (
        new.tenant_id,
        'orders_completed',
        1,
        new.total_cents,
        'order',
        new.id,
        jsonb_build_object('order_type', new.order_type, 'payment_method', new.payment_method),
        now()
      ) on conflict do nothing;
    end if;

    if new.status = 'cancelled' and old.status <> 'cancelled' then
      insert into public.tenant_usage_events (
        tenant_id, metric, quantity, amount_cents, reference_type, reference_id, metadata, occurred_at
      ) values (
        new.tenant_id,
        'orders_cancelled',
        1,
        new.total_cents,
        'order',
        new.id,
        jsonb_build_object('order_type', new.order_type, 'payment_method', new.payment_method),
        now()
      ) on conflict do nothing;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_record_order_usage_event on public.orders;
create trigger trg_record_order_usage_event
after insert or update of status on public.orders
for each row execute function public.record_order_usage_event();

create or replace view public.tenant_usage_daily
with (security_invoker = true)
as
select
  tenant_id,
  (occurred_at at time zone 'UTC')::date as usage_date,
  sum(quantity) filter (where metric = 'orders_created')::bigint as orders_created,
  sum(quantity) filter (where metric = 'orders_completed')::bigint as orders_completed,
  sum(quantity) filter (where metric = 'orders_cancelled')::bigint as orders_cancelled,
  coalesce(sum(amount_cents) filter (where metric = 'orders_completed'), 0)::bigint as completed_gmv_cents
from public.tenant_usage_events
group by tenant_id, (occurred_at at time zone 'UTC')::date;

grant select on public.tenant_usage_events to authenticated;
grant select on public.tenant_usage_daily to authenticated;

comment on table public.tenant_usage_events is
  'Append-only tenant usage ledger. Client apps have read-only access through RLS; writes come from trusted database/server code.';
comment on view public.tenant_usage_daily is
  'Daily per-tenant business usage summary used for internal cost analysis and future usage-based billing.';
