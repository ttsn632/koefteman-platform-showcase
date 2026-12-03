-- Product-backed option groups for menus/modifiers.
-- Billable choices reference canonical products so pricing, stock and helloCash mapping stay central.

alter table public.product_option_groups
  add column if not exists free_selection_count integer not null default 0,
  add column if not exists extra_selection_price_cents integer not null default 0;

alter table public.product_option_groups
  drop constraint if exists product_option_groups_free_selection_count_check,
  add constraint product_option_groups_free_selection_count_check check (free_selection_count >= 0),
  drop constraint if exists product_option_groups_extra_selection_price_cents_check,
  add constraint product_option_groups_extra_selection_price_cents_check check (extra_selection_price_cents >= 0);

alter table public.product_option_group_items
  add column if not exists linked_product_id uuid,
  add column if not exists default_selected boolean not null default false;

create unique index if not exists idx_option_group_items_tenant_id_id
  on public.product_option_group_items(tenant_id, id);

-- Canonical product reference. A linked product remains the source for product metadata,
-- inventory and external mappings (including helloCash).
alter table public.product_option_group_items
  drop constraint if exists option_items_linked_product_same_tenant_fk,
  add constraint option_items_linked_product_same_tenant_fk
  foreign key (tenant_id, linked_product_id)
  references public.products(tenant_id, id)
  on delete restrict
  not valid;

create index if not exists idx_option_group_items_linked_product
  on public.product_option_group_items(tenant_id, linked_product_id);

comment on column public.product_option_groups.free_selection_count is
  'Number of selected items included without the group-level extra selection charge.';
comment on column public.product_option_groups.extra_selection_price_cents is
  'Charge applied per selected item after free_selection_count.';
comment on column public.product_option_group_items.linked_product_id is
  'Canonical catalog product used by this option; keeps stock/tax/helloCash mapping centralized.';
comment on column public.product_option_group_items.default_selected is
  'Whether this option is preselected when the customer opens the product.';
