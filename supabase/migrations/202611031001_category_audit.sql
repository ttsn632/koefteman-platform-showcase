-- Category audit ("in den Kategorien keinen Stift wo ich es selbst ändern kann", 03.11.2026): the admin's Sortiment ->
-- Kategorien gets an edit pencil (name, description, parent, order, active). Owners and admins already update categories
-- through the Data API (RLS categories_manager_update, 202610101901); staff and other roles are refused there. This adds
-- the audit: a trigger on categories, as for products (202611030102), so every path is covered - the edit dialog, the
-- "Aktiv"/"Inaktiv" switch in the list, RPCs (Usta) and the SQL editor.
--
-- * category.updated (target = category id): previous and next {name, description, sort_order, is_active, parent_id};
--   one row per category where one of these changed, none when only slug/updated_at or nothing changed.
-- * A statement that changes several categories at once adds "batch": <number of categories> to next, on each row.
-- * Actor: auth.uid() and that person's role in the restaurant; source from public.catalog_audit_source()
--   (admin_ui for a signed-in person, ai/api/sync as the caller states, api without a person).
-- Statement-level trigger with transition tables, as the product audit.

create function public.audit_category_updated() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor uuid := auth.uid(); v_source text := public.catalog_audit_source(); v_count integer; begin
  select count(*) into v_count from new_rows n join old_rows o on o.id = n.id
  where (o.name, o.description, o.sort_order, o.is_active, o.parent_id) is distinct from (n.name, n.description, n.sort_order, n.is_active, n.parent_id);
  if v_count = 0 then return null; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  select n.tenant_id, v_actor,
    (select tu.role from public.tenant_users tu where tu.tenant_id = n.tenant_id and tu.user_id = v_actor),
    v_source, 'category.updated', n.id::text,
    jsonb_build_object('name', o.name, 'description', o.description, 'sort_order', o.sort_order, 'is_active', o.is_active, 'parent_id', o.parent_id),
    jsonb_build_object('name', n.name, 'description', n.description, 'sort_order', n.sort_order, 'is_active', n.is_active, 'parent_id', n.parent_id)
      || case when v_count > 1 then jsonb_build_object('batch', v_count) else '{}'::jsonb end
  from new_rows n join old_rows o on o.id = n.id
  where (o.name, o.description, o.sort_order, o.is_active, o.parent_id) is distinct from (n.name, n.description, n.sort_order, n.is_active, n.parent_id)
    and exists (select 1 from public.tenants t where t.id = n.tenant_id);
  return null;
end $$;
revoke all on function public.audit_category_updated() from public, anon, authenticated, service_role;
create trigger categories_audit_update after update on public.categories
  referencing old table as old_rows new table as new_rows
  for each statement execute function public.audit_category_updated();
