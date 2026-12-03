-- Store a concrete preparation ETA on each order.
-- A timestamp is used instead of a duration so Admin, Kitchen and customer notifications
-- can all refer to the same point in time.

alter table public.orders
  add column if not exists estimated_ready_at timestamptz;

create index if not exists orders_tenant_estimated_ready_at_idx
  on public.orders (tenant_id, estimated_ready_at)
  where estimated_ready_at is not null;
