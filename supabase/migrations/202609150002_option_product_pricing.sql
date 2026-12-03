-- Additional option selections use the linked catalog product price.
-- This keeps the product catalog as the single price source for helloCash and ordering.

alter table public.product_option_groups
  add column if not exists charge_additional_from_product boolean not null default true;

comment on column public.product_option_groups.charge_additional_from_product is
  'When true, selections above free_selection_count are charged using each linked product gross selling price.';

comment on column public.product_option_groups.extra_selection_price_cents is
  'Legacy field. Do not use for new product-backed option pricing; retained temporarily for backwards compatibility.';
