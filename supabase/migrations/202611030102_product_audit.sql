-- Product audit (diagnosis "Speisen wieder da", 02.11.2026, option 6): deleting a product and switching "Im Shop"
-- (is_available) or "Ausverkauft" (is_sold_out) leave a row in tenant_admin_audit_events, so "who hid or deleted
-- what, when, from where" can be answered from the audit. The admin's catalog writes these columns straight through
-- the Data API (RLS), so the audit is a trigger on products and covers every path: single switch, bulk "Im Shop" /
-- "Nur als Option" (ProductCatalog setListing), the menu editor (save_product_bundle_v1), RPCs and the SQL editor.
--
-- * product.availability_changed (target = product id): previous {name, is_available, is_sold_out}, next
--   {is_available, is_sold_out}; one row per product whose switches changed, only when one of them changed.
-- * product.deleted (target = product id): previous {name, category_id, is_available, is_sold_out}, next {deleted}.
-- * A statement that changes or deletes several products at once (a bulk action) adds "batch": <number of products>
--   to next, on each of its rows.
-- * Actor: auth.uid() (the signed-in person, null for the service role or the SQL editor) and that person's role in
--   the restaurant. No other personal data: product name and switches only, as the other catalog audit rows.
-- * Source ('admin_ui','api','ai','sync'): an RPC that serves several channels states its p_source for the trigger
--   with set_config('koefteman.audit_source', p_source, true); a change applied from an integration
--   (koefteman.integration_apply = 'on') is 'sync'; otherwise a signed-in person's write is 'admin_ui' (the admin's
--   catalog writes the table directly) and a write without a person is 'api'. The settings are set in SQL
--   (set_config is not part of the Data API), so a Data API caller cannot choose its source. tenant_admin_audit_events.source gains 'sync' for this.
-- * A restaurant being deleted takes its products with it; that leaves no rows (the audit goes with the restaurant).
-- Statement-level triggers with transition tables, so a bulk action of 40 products is one trigger call.

alter table public.tenant_admin_audit_events drop constraint tenant_admin_audit_events_source_check;
alter table public.tenant_admin_audit_events add constraint tenant_admin_audit_events_source_check
  check (source in ('admin_ui','api','ai','sync'));

-- The channel of the current catalog write (see above).
create function public.catalog_audit_source() returns text
language sql stable set search_path = public, pg_temp as $$
  select case
    when coalesce(current_setting('koefteman.audit_source', true), '') in ('admin_ui','api','ai','sync') then current_setting('koefteman.audit_source', true)
    when coalesce(current_setting('koefteman.integration_apply', true), '') = 'on' then 'sync'
    when auth.uid() is not null then 'admin_ui'
    else 'api' end
$$;
revoke all on function public.catalog_audit_source() from public, anon, authenticated, service_role;

create function public.audit_product_availability() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor uuid := auth.uid(); v_source text := public.catalog_audit_source(); v_count integer; begin
  select count(*) into v_count from new_rows n join old_rows o on o.id = n.id
  where o.is_available is distinct from n.is_available or o.is_sold_out is distinct from n.is_sold_out;
  if v_count = 0 then return null; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  select n.tenant_id, v_actor,
    (select tu.role from public.tenant_users tu where tu.tenant_id = n.tenant_id and tu.user_id = v_actor),
    v_source, 'product.availability_changed', n.id::text,
    jsonb_build_object('name', o.name, 'is_available', o.is_available, 'is_sold_out', o.is_sold_out),
    jsonb_build_object('is_available', n.is_available, 'is_sold_out', n.is_sold_out)
      || case when v_count > 1 then jsonb_build_object('batch', v_count) else '{}'::jsonb end
  from new_rows n join old_rows o on o.id = n.id
  where (o.is_available is distinct from n.is_available or o.is_sold_out is distinct from n.is_sold_out)
    and exists (select 1 from public.tenants t where t.id = n.tenant_id);
  return null;
end $$;
revoke all on function public.audit_product_availability() from public, anon, authenticated, service_role;
create trigger products_audit_availability after update on public.products
  referencing old table as old_rows new table as new_rows
  for each statement execute function public.audit_product_availability();

create function public.audit_product_deleted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor uuid := auth.uid(); v_source text := public.catalog_audit_source(); v_count integer; begin
  select count(*) into v_count from old_rows o where exists (select 1 from public.tenants t where t.id = o.tenant_id);
  if v_count = 0 then return null; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  select o.tenant_id, v_actor,
    (select tu.role from public.tenant_users tu where tu.tenant_id = o.tenant_id and tu.user_id = v_actor),
    v_source, 'product.deleted', o.id::text,
    jsonb_build_object('name', o.name, 'category_id', o.category_id, 'is_available', o.is_available, 'is_sold_out', o.is_sold_out),
    jsonb_build_object('deleted', true) || case when v_count > 1 then jsonb_build_object('batch', v_count) else '{}'::jsonb end
  from old_rows o
  where exists (select 1 from public.tenants t where t.id = o.tenant_id);
  return null;
end $$;
revoke all on function public.audit_product_deleted() from public, anon, authenticated, service_role;
create trigger products_audit_delete after delete on public.products
  referencing old table as old_rows
  for each statement execute function public.audit_product_deleted();
