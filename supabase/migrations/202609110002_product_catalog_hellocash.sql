-- Köfteman Platform V2
-- Product/catalog hardening for gastronomy and helloCash integration.
-- helloCash's exact CSV import template is account-provided; this migration
-- keeps our internal model provider-neutral and maps to helloCash separately.

-- ------------------------------------------------------------
-- Categories
-- ------------------------------------------------------------

alter table public.categories
  add column if not exists parent_id uuid references public.categories(id) on delete set null;

create index if not exists idx_categories_parent on public.categories(parent_id);

-- ------------------------------------------------------------
-- Products
-- ------------------------------------------------------------

alter table public.products
  add column if not exists sku text,
  add column if not exists ean text,
  add column if not exists unit text not null default 'piece',
  add column if not exists purchase_price_net_cents integer,
  add column if not exists selling_price_net_cents integer,
  add column if not exists selling_price_gross_cents integer,
  add column if not exists tax_rate numeric(5,2) not null default 19.00,
  add column if not exists stock_quantity numeric(12,3) not null default 0,
  add column if not exists minimum_stock numeric(12,3) not null default 0,
  add column if not exists stock_management boolean not null default false,
  add column if not exists allow_negative_stock boolean not null default false,
  add column if not exists quick_edit boolean not null default false,
  add column if not exists image_alt text;

alter table public.products
  add constraint products_purchase_price_net_nonnegative
    check (purchase_price_net_cents is null or purchase_price_net_cents >= 0),
  add constraint products_selling_price_net_nonnegative
    check (selling_price_net_cents is null or selling_price_net_cents >= 0),
  add constraint products_selling_price_gross_nonnegative
    check (selling_price_gross_cents is null or selling_price_gross_cents >= 0),
  add constraint products_tax_rate_valid
    check (tax_rate >= 0 and tax_rate <= 100),
  add constraint products_minimum_stock_nonnegative
    check (minimum_stock >= 0);

create unique index if not exists idx_products_tenant_sku
  on public.products(tenant_id, sku)
  where sku is not null;

create unique index if not exists idx_products_tenant_ean
  on public.products(tenant_id, ean)
  where ean is not null;

-- ------------------------------------------------------------
-- Product option groups / modifiers
-- ------------------------------------------------------------

create table if not exists public.product_option_groups (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  description text,
  min_selections integer not null default 0 check (min_selections >= 0),
  max_selections integer check (max_selections is null or max_selections >= min_selections),
  is_required boolean not null default false,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.product_option_group_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  group_id uuid not null references public.product_option_groups(id) on delete cascade,
  name text not null,
  price_delta_cents integer not null default 0,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.product_option_group_products (
  product_id uuid not null references public.products(id) on delete cascade,
  group_id uuid not null references public.product_option_groups(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  sort_order integer not null default 0,
  primary key (product_id, group_id)
);

create index if not exists idx_option_groups_tenant on public.product_option_groups(tenant_id);
create index if not exists idx_option_group_items_group on public.product_option_group_items(group_id);
create index if not exists idx_option_group_products_product on public.product_option_group_products(product_id);
create index if not exists idx_option_group_products_group on public.product_option_group_products(group_id);

-- ------------------------------------------------------------
-- External integration mappings
-- ------------------------------------------------------------

create table if not exists public.product_external_mappings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  provider text not null,
  external_id text,
  external_code text,
  sync_status text not null default 'pending',
  last_synced_at timestamptz,
  last_error text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, product_id, provider),
  unique (tenant_id, provider, external_id)
);

create index if not exists idx_product_external_mappings_provider
  on public.product_external_mappings(tenant_id, provider);

-- ------------------------------------------------------------
-- RLS
-- ------------------------------------------------------------

alter table public.product_option_groups enable row level security;
alter table public.product_option_group_items enable row level security;
alter table public.product_option_group_products enable row level security;
alter table public.product_external_mappings enable row level security;

create policy product_option_groups_member_access
  on public.product_option_groups for all
  using (public.is_tenant_member(tenant_id))
  with check (public.is_tenant_member(tenant_id));

create policy product_option_group_items_member_access
  on public.product_option_group_items for all
  using (public.is_tenant_member(tenant_id))
  with check (public.is_tenant_member(tenant_id));

create policy product_option_group_products_member_access
  on public.product_option_group_products for all
  using (public.is_tenant_member(tenant_id))
  with check (public.is_tenant_member(tenant_id));

create policy product_external_mappings_member_access
  on public.product_external_mappings for all
  using (public.is_tenant_member(tenant_id))
  with check (public.is_tenant_member(tenant_id));

-- Public storefront may read only active option groups/items belonging to an
-- active, available product. External mappings remain private.
create policy product_option_groups_public_storefront
  on public.product_option_groups for select
  using (
    is_active = true
    and exists (
      select 1
      from public.product_option_group_products pogp
      join public.products p on p.id = pogp.product_id
      join public.tenants t on t.id = p.tenant_id
      where pogp.group_id = product_option_groups.id
        and p.is_available = true
        and t.is_active = true
    )
  );

create policy product_option_group_items_public_storefront
  on public.product_option_group_items for select
  using (
    is_active = true
    and exists (
      select 1
      from public.product_option_groups pog
      where pog.id = product_option_group_items.group_id
        and pog.is_active = true
    )
  );

create policy product_option_group_products_public_storefront
  on public.product_option_group_products for select
  using (
    exists (
      select 1
      from public.products p
      join public.tenants t on t.id = p.tenant_id
      where p.id = product_option_group_products.product_id
        and p.is_available = true
        and t.is_active = true
    )
  );

-- ------------------------------------------------------------
-- updated_at helper
-- ------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_tenants_updated_at on public.tenants;
create trigger trg_tenants_updated_at before update on public.tenants
for each row execute function public.set_updated_at();

drop trigger if exists trg_categories_updated_at on public.categories;
create trigger trg_categories_updated_at before update on public.categories
for each row execute function public.set_updated_at();

drop trigger if exists trg_products_updated_at on public.products;
create trigger trg_products_updated_at before update on public.products
for each row execute function public.set_updated_at();

drop trigger if exists trg_customers_updated_at on public.customers;
create trigger trg_customers_updated_at before update on public.customers
for each row execute function public.set_updated_at();

drop trigger if exists trg_orders_updated_at on public.orders;
create trigger trg_orders_updated_at before update on public.orders
for each row execute function public.set_updated_at();

drop trigger if exists trg_payments_updated_at on public.payments;
create trigger trg_payments_updated_at before update on public.payments
for each row execute function public.set_updated_at();

drop trigger if exists trg_product_option_groups_updated_at on public.product_option_groups;
create trigger trg_product_option_groups_updated_at before update on public.product_option_groups
for each row execute function public.set_updated_at();

drop trigger if exists trg_product_external_mappings_updated_at on public.product_external_mappings;
create trigger trg_product_external_mappings_updated_at before update on public.product_external_mappings
for each row execute function public.set_updated_at();

-- ------------------------------------------------------------
-- Tenant-consistency indexes/constraints
-- ------------------------------------------------------------

create unique index if not exists idx_categories_tenant_id_id
  on public.categories(tenant_id, id);

create unique index if not exists idx_products_tenant_id_id
  on public.products(tenant_id, id);

create unique index if not exists idx_orders_tenant_id_id
  on public.orders(tenant_id, id);

-- Composite foreign keys prevent accidental cross-tenant references.
alter table public.products
  add constraint products_category_same_tenant_fk
  foreign key (tenant_id, category_id)
  references public.categories(tenant_id, id)
  not valid;

alter table public.product_options
  add constraint product_options_product_same_tenant_fk
  foreign key (tenant_id, product_id)
  references public.products(tenant_id, id)
  not valid;

alter table public.order_items
  add constraint order_items_order_same_tenant_fk
  foreign key (tenant_id, order_id)
  references public.orders(tenant_id, id)
  not valid;

alter table public.payments
  add constraint payments_order_same_tenant_fk
  foreign key (tenant_id, order_id)
  references public.orders(tenant_id, id)
  not valid;
