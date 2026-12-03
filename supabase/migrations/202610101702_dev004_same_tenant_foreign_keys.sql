-- DEV-004 F-03: references between tenant-scoped rows stay inside one tenant.
-- These foreign keys pointed at the parent id only. Member policies check just the tenant_id of the new
-- row and FK checks ignore RLS, so tenant B could attach option items, option links, addresses, orders,
-- order items, external mappings, sub-categories and referrals to tenant A's rows (and probe A's ids).
-- Composite keys (tenant_id, <fk>) -> parent(tenant_id, id) close that, like the existing
-- products_category_same_tenant_fk. Nullable references null only the reference column on delete.
-- Validation fails the migration if existing rows already cross tenants; fix those rows first.

create unique index if not exists idx_option_groups_tenant_id_id on public.product_option_groups(tenant_id,id);
create unique index if not exists idx_customers_tenant_id_id on public.customers(tenant_id,id);

alter table public.product_option_group_items
 add constraint option_items_group_same_tenant_fk foreign key (tenant_id,group_id)
 references public.product_option_groups(tenant_id,id) on delete cascade not valid;
alter table public.product_option_group_products
 add constraint option_links_product_same_tenant_fk foreign key (tenant_id,product_id)
 references public.products(tenant_id,id) on delete cascade not valid,
 add constraint option_links_group_same_tenant_fk foreign key (tenant_id,group_id)
 references public.product_option_groups(tenant_id,id) on delete cascade not valid;
alter table public.product_external_mappings
 add constraint external_mappings_product_same_tenant_fk foreign key (tenant_id,product_id)
 references public.products(tenant_id,id) on delete cascade not valid;
alter table public.categories
 add constraint categories_parent_same_tenant_fk foreign key (tenant_id,parent_id)
 references public.categories(tenant_id,id) on delete set null (parent_id) not valid;
alter table public.customer_addresses
 add constraint customer_addresses_customer_same_tenant_fk foreign key (tenant_id,customer_id)
 references public.customers(tenant_id,id) on delete cascade not valid;
alter table public.customers
 add constraint customers_referrer_same_tenant_fk foreign key (tenant_id,referred_by_customer_id)
 references public.customers(tenant_id,id) on delete set null (referred_by_customer_id) not valid;
alter table public.orders
 add constraint orders_customer_same_tenant_fk foreign key (tenant_id,customer_id)
 references public.customers(tenant_id,id) on delete set null (customer_id) not valid;
alter table public.order_items
 add constraint order_items_product_same_tenant_fk foreign key (tenant_id,product_id)
 references public.products(tenant_id,id) on delete set null (product_id) not valid;

alter table public.product_option_group_items validate constraint option_items_group_same_tenant_fk;
alter table public.product_option_group_products validate constraint option_links_product_same_tenant_fk;
alter table public.product_option_group_products validate constraint option_links_group_same_tenant_fk;
alter table public.product_external_mappings validate constraint external_mappings_product_same_tenant_fk;
alter table public.categories validate constraint categories_parent_same_tenant_fk;
alter table public.customer_addresses validate constraint customer_addresses_customer_same_tenant_fk;
alter table public.customers validate constraint customers_referrer_same_tenant_fk;
alter table public.orders validate constraint orders_customer_same_tenant_fk;
alter table public.order_items validate constraint order_items_product_same_tenant_fk;
