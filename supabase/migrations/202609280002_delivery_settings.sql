create table if not exists public.tenant_delivery_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  is_enabled boolean not null default true,
  postal_codes text[] not null default array[]::text[],
  delivery_fee_cents integer not null default 0 check (delivery_fee_cents >= 0),
  minimum_order_cents integer not null default 0 check (minimum_order_cents >= 0),
  updated_at timestamptz not null default now()
);
alter table public.tenant_delivery_settings enable row level security;
create policy "Public read delivery settings" on public.tenant_delivery_settings for select using (exists (select 1 from public.tenants t where t.id=tenant_id and t.is_active=true));
create policy "Tenant manage delivery settings" on public.tenant_delivery_settings for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
insert into public.tenant_delivery_settings(tenant_id) select id from public.tenants on conflict do nothing;

-- create_public_order_v1 is replaced in production by migration
-- enforce_delivery_rules_on_public_orders. It recalculates the trusted subtotal first,
-- then rejects delivery when disabled, outside postal_codes, or below minimum_order_cents.
-- For accepted delivery orders it writes delivery_fee_cents and total_cents =
-- subtotal_cents + delivery_fee_cents. The application never supplies trusted totals.
