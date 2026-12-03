alter table public.order_items
  add column if not exists preparation_note text;

comment on column public.order_items.preparation_note is
  'Kitchen-only preparation request for this specific order item. Maximum 500 characters accepted by create_public_order_v1.';

-- create_public_order_v1 is updated in production to read p_items[].preparation_note,
-- trim it to 500 characters and persist it on order_items.preparation_note.
-- Keep product options for billable/catalog choices; preparation_note is non-billable kitchen text.
