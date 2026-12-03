-- Köfteman Platform V2
-- Initial tenant-aware commerce schema for Supabase/Postgres.

create extension if not exists pgcrypto;

create type public.user_role as enum ('owner', 'admin', 'staff', 'kitchen', 'driver');
create type public.order_status as enum ('new', 'confirmed', 'in_preparation', 'ready', 'picked_up', 'delivered', 'cancelled');
create type public.payment_status as enum ('pending', 'authorized', 'paid', 'failed', 'refunded');
create type public.payment_method as enum ('cash', 'stripe', 'paypal');

create table public.tenants (id uuid primary key default gen_random_uuid(), name text not null, slug text not null unique, domain text unique, phone text, email text, address_line1 text, address_line2 text, postal_code text, city text, country_code text not null default 'DE', currency text not null default 'EUR', timezone text not null default 'Europe/Berlin', is_active boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.tenant_users (tenant_id uuid not null references public.tenants(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, role public.user_role not null default 'staff', created_at timestamptz not null default now(), primary key (tenant_id, user_id));
create table public.categories (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, name text not null, slug text not null, description text, sort_order integer not null default 0, is_active boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (tenant_id, slug));
create table public.products (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, category_id uuid references public.categories(id) on delete set null, name text not null, slug text not null, description text, price_cents integer not null check (price_cents >= 0), image_url text, is_available boolean not null default true, sort_order integer not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (tenant_id, slug));
create table public.product_options (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, product_id uuid not null references public.products(id) on delete cascade, name text not null, price_delta_cents integer not null default 0, is_active boolean not null default true, sort_order integer not null default 0, created_at timestamptz not null default now());
create table public.customers (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, name text not null, email text, phone text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.customer_addresses (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, customer_id uuid not null references public.customers(id) on delete cascade, label text, address_line1 text not null, address_line2 text, postal_code text not null, city text not null, country_code text not null default 'DE', created_at timestamptz not null default now());
create table public.orders (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete restrict, customer_id uuid references public.customers(id) on delete set null, customer_name text not null, customer_email text, customer_phone text, delivery_address jsonb, status public.order_status not null default 'new', payment_method public.payment_method not null, payment_status public.payment_status not null default 'pending', subtotal_cents integer not null default 0 check (subtotal_cents >= 0), delivery_fee_cents integer not null default 0 check (delivery_fee_cents >= 0), discount_cents integer not null default 0 check (discount_cents >= 0), total_cents integer not null default 0 check (total_cents >= 0), notes text, external_reference text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.order_items (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, order_id uuid not null references public.orders(id) on delete cascade, product_id uuid references public.products(id) on delete set null, product_name text not null, unit_price_cents integer not null check (unit_price_cents >= 0), quantity integer not null check (quantity > 0), options jsonb not null default '[]'::jsonb, line_total_cents integer not null check (line_total_cents >= 0), created_at timestamptz not null default now());
create table public.payments (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, order_id uuid not null references public.orders(id) on delete cascade, provider text not null, provider_payment_id text, status public.payment_status not null default 'pending', amount_cents integer not null check (amount_cents >= 0), currency text not null default 'EUR', metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(), updated_at timestamptz not null default now());

create index idx_tenant_users_user on public.tenant_users(user_id);
create index idx_categories_tenant on public.categories(tenant_id);
create index idx_products_tenant on public.products(tenant_id);
create index idx_products_category on public.products(category_id);
create index idx_product_options_product on public.product_options(product_id);
create index idx_customers_tenant on public.customers(tenant_id);
create index idx_orders_tenant_created on public.orders(tenant_id, created_at desc);
create index idx_orders_tenant_status on public.orders(tenant_id, status);
create index idx_order_items_order on public.order_items(order_id);
create index idx_payments_order on public.payments(order_id);

create or replace function public.is_tenant_member(target_tenant_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.tenant_users where tenant_id = target_tenant_id and user_id = auth.uid()); $$;

alter table public.tenants enable row level security;
alter table public.tenant_users enable row level security;
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.product_options enable row level security;
alter table public.customers enable row level security;
alter table public.customer_addresses enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.payments enable row level security;

create policy tenants_select_member on public.tenants for select using (public.is_tenant_member(id));
create policy tenant_users_select_member on public.tenant_users for select using (public.is_tenant_member(tenant_id));
create policy categories_member_access on public.categories for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
create policy products_member_access on public.products for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
create policy product_options_member_access on public.product_options for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
create policy customers_member_access on public.customers for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
create policy customer_addresses_member_access on public.customer_addresses for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
create policy orders_member_access on public.orders for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
create policy order_items_member_access on public.order_items for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
create policy payments_member_access on public.payments for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));

-- Public storefront access: only active tenants, categories and products are visible.
create policy tenants_public_storefront on public.tenants for select using (is_active = true);
create policy categories_public_storefront on public.categories for select using (is_active = true and exists (select 1 from public.tenants t where t.id = tenant_id and t.is_active = true));
create policy products_public_storefront on public.products for select using (is_available = true and exists (select 1 from public.tenants t where t.id = tenant_id and t.is_active = true));
create policy product_options_public_storefront on public.product_options for select using (is_active = true and exists (select 1 from public.products p join public.tenants t on t.id = p.tenant_id where p.id = product_id and p.is_available = true and t.is_active = true));
