-- Usta-Ausbau, Schritt 0: das Fundament (docs/USTA_BEREICHE.md). Owner's decisions of 03.11.2026: Usta steers the
-- admin area by area (Sortiment, Bestellungen, Öffnungszeiten, Liefergebiet, Angebote/Rabatte, Treueprogramm,
-- Statistiken); without a click only reading, answering and statistics, every change a proposal with "Annehmen";
-- owner and admin everywhere, the kitchen for the orders, cashier and service the orders and opening hours read-only;
-- deleting only as a proposal, accepted only by the owner ("löschen nur vorschlagen und annehmen tue ich"); critical
-- things (payment providers, legal texts, domains, large price changes) as a guided flow, never with credentials set by
-- Usta; customer data always pseudonymised (enforced in the Worker, packages/agents/src/privacyGate.ts).
--
-- * usta_areas: the seven areas of the admin Usta steers, in the owner's order (platform catalog, readable by members).
-- * usta_role_matrix: the one central matrix area x role -> 'propose' (read, answer and propose changes) or 'read'
--   (read and answer only); a role without a row has no Usta in that area. Platform-managed (no write grant). The
--   admin's copy (apps/admin/src/ustaAreas.ts) is checked against this table by apps/admin/tests/usta-foundation.test.mjs.
-- * tenant_usta_areas: the switch of each area per restaurant (default off) and, optionally, the roles released in it
--   (null: every role the matrix gives the area; a list can only narrow the matrix, never widen it). Platform-managed:
--   set_usta_area_v1 (service role / SQL editor), audited in platform_audit_events ('usta.area_set'). Every
--   restaurant gets all seven rows switched off (trigger on tenants, backfill below): a new business (Mint, once the
--   owner has created it) starts with every area off until the owner says so.
--   The restaurant's Usta switch stays tenant_kitchen_agent_settings.enabled ("Usta an/aus", the operator's kill
--   switch, set_kitchen_agent_v1) and gates every area.
--   Migration of today's releases, unchanged for Köfteman: orders = the kitchen agent's switch and released_roles,
--   sortiment = on with sortiment_released_roles where those are set. A released role the matrix does not give the
--   area (e.g. a driver in the orders) is dropped with a NOTICE; the owner's decision caps it.
-- * usta_area_access(tenant, area, user) (internal): enabled (Usta on, area on, restaurant active), the person's role
--   and access ('propose' | 'read' | null). usta_area_role(tenant, area, need) (internal): the caller's role, or 42501
--   with the hint agent_off / role_not_released / read_only. usta_access_v1(tenant): the caller's access per area
--   (admin and Worker, under the caller's JWT).
-- * The existing gates now read the matrix (same names and answers): kitchen_agent_access_v1 / kitchen_agent_role
--   (area orders), usta_sortiment_access_v1 / usta_sortiment_role (area sortiment),
--   record_agent_proposals_v1 (the requester must have 'propose' in the area), agent_proposal_open (every accept of a
--   proposal: 'propose' in the proposal's area) and accept_order_v1 with source ai ('propose' in the orders; read-only
--   roles keep accepting by hand on the boards as before).
-- * Owner-only delete: a proposal whose kind ends in ".delete" (category.delete today, any later *.delete kind) is
--   accepted only by the role owner (agent_proposal_open raises owner_only for everyone else); admins still see and
--   reject it (reject_agent_proposal_v1 unchanged). A product is never deleted by Usta: product.archive stays.
-- * Geführter Ablauf: usta_guide_progress stores the done steps of a guided flow per person (no credentials, no
--   setting: only "Schritt erledigt"), set_usta_guide_step_v1 / usta_guide_progress_v1 under the caller's JWT. The
--   guides themselves (steps and links) are code (apps/admin/src/ustaGuides.ts).
-- * platform_tenant_usta_areas_v1(tenant): the switches of a business for the platform console, read-only and audited
--   ('platform.tenant_usta_areas_read'); switching stays SQL and the owner's word.
-- Explicit grants on every new or replaced object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- The areas and the central role matrix (platform catalog)
-- ---------------------------------------------------------------------------------------------
create table public.usta_areas (
  area text primary key check (area ~ '^[a-z][a-z_]{1,39}$'),
  label text not null check (btrim(label) <> '' and length(label) <= 60),
  sort_order smallint not null unique
);
insert into public.usta_areas(area, label, sort_order) values
  ('sortiment', 'Sortiment', 1),
  ('orders', 'Bestellungen', 2),
  ('hours', 'Öffnungszeiten', 3),
  ('delivery', 'Liefergebiet', 4),
  ('promotions', 'Angebote/Rabatte', 5),
  ('loyalty', 'Treueprogramm', 6),
  ('stats', 'Statistiken', 7);
alter table public.usta_areas enable row level security;
revoke all on table public.usta_areas from public, anon, authenticated, service_role;
grant select on table public.usta_areas to authenticated, service_role;
create policy usta_areas_select_all on public.usta_areas for select to authenticated using (true);
comment on table public.usta_areas is 'The areas of the admin Usta steers, in the owner''s order (03.11.2026). Platform catalog.';

create table public.usta_role_matrix (
  area text not null references public.usta_areas(area),
  role public.user_role not null,
  access text not null check (access in ('propose', 'read')),
  primary key (area, role)
);
-- Owner and admin everywhere; the kitchen for the orders (order actions as proposals); cashier and service (staff) the
-- orders and the opening hours read-only; Statistiken are read-only by nature. Drivers have no Usta.
insert into public.usta_role_matrix(area, role, access) values
  ('sortiment', 'owner', 'propose'), ('sortiment', 'admin', 'propose'),
  ('orders', 'owner', 'propose'), ('orders', 'admin', 'propose'), ('orders', 'kitchen', 'propose'),
  ('orders', 'staff', 'read'), ('orders', 'cashier', 'read'),
  ('hours', 'owner', 'propose'), ('hours', 'admin', 'propose'), ('hours', 'staff', 'read'), ('hours', 'cashier', 'read'),
  ('delivery', 'owner', 'propose'), ('delivery', 'admin', 'propose'),
  ('promotions', 'owner', 'propose'), ('promotions', 'admin', 'propose'),
  ('loyalty', 'owner', 'propose'), ('loyalty', 'admin', 'propose'),
  ('stats', 'owner', 'read'), ('stats', 'admin', 'read');
alter table public.usta_role_matrix enable row level security;
revoke all on table public.usta_role_matrix from public, anon, authenticated, service_role;
grant select on table public.usta_role_matrix to authenticated, service_role;
create policy usta_role_matrix_select_all on public.usta_role_matrix for select to authenticated using (true);
comment on table public.usta_role_matrix is
  'Usta''s central role matrix: per area and role propose (read, answer, propose changes) or read (answer only); no row: no Usta. Platform-managed.';

-- ---------------------------------------------------------------------------------------------
-- The switch of each area per restaurant (platform-managed, default off)
-- ---------------------------------------------------------------------------------------------
create table public.tenant_usta_areas (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  area text not null references public.usta_areas(area),
  enabled boolean not null default false,
  -- null: every role the matrix gives the area. A list only narrows the matrix (set_usta_area_v1 refuses others).
  released_roles public.user_role[] check (released_roles is null or array_position(released_roles, null) is null),
  updated_at timestamptz not null default now(),
  updated_by text not null default 'system' check (length(updated_by) between 1 and 120),
  primary key (tenant_id, area)
);
alter table public.tenant_usta_areas enable row level security;
revoke all on table public.tenant_usta_areas from public, anon, authenticated, service_role;
-- Owners and admins see their restaurant's switches; nobody switches through the Data API.
grant select on table public.tenant_usta_areas to authenticated, service_role;
create policy tenant_usta_areas_select_manager on public.tenant_usta_areas for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.tenant_usta_areas is
  'Usta area switches per restaurant (default off) and optional narrowing of the matrix roles. Written by set_usta_area_v1 only.';

-- Every area of a restaurant, switched off. Idempotent: a repeated call never switches anything on.
create function public.ensure_tenant_usta_areas(p_tenant_id uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.tenant_usta_areas(tenant_id, area)
  select p_tenant_id, a.area from public.usta_areas a order by a.sort_order
  on conflict (tenant_id, area) do nothing $$;
revoke all on function public.ensure_tenant_usta_areas(uuid) from public, anon, authenticated;

create function public.seed_tenant_usta_areas() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.ensure_tenant_usta_areas(new.id);
  return null;
end $$;
revoke all on function public.seed_tenant_usta_areas() from public, anon, authenticated;
create trigger tenants_seed_usta_areas after insert on public.tenants
  for each row execute function public.seed_tenant_usta_areas();

-- Today's releases of one restaurant into its areas, unchanged (capped by the matrix): orders = the kitchen agent's
-- switch and released_roles, sortiment = on with sortiment_released_roles where those are set. Returns the roles
-- dropped from the orders (none for Köfteman: its release is the kitchen). Internal; the backfill below.
create function public.usta_areas_from_legacy(p_tenant_id uuid) returns public.user_role[]
language plpgsql security definer set search_path = public, pg_temp as $$
declare k public.tenant_kitchen_agent_settings; v_orders public.user_role[]; v_dropped public.user_role[]; begin
  perform public.ensure_tenant_usta_areas(p_tenant_id);
  select * into k from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id;
  if k.tenant_id is null then return '{}'; end if;
  v_orders := (select coalesce(array_agg(x order by x), '{}') from unnest(k.released_roles) x
    where exists (select 1 from public.usta_role_matrix m where m.area = 'orders' and m.role = x));
  v_dropped := (select coalesce(array_agg(x order by x), '{}') from unnest(k.released_roles) x where not x = any(v_orders));
  update public.tenant_usta_areas set enabled = k.enabled, released_roles = v_orders, updated_at = now(),
    updated_by = 'migration 202611031801 (kitchen agent release)'
    where tenant_id = p_tenant_id and area = 'orders';
  if cardinality(k.sortiment_released_roles) > 0 then
    update public.tenant_usta_areas set enabled = true, released_roles = k.sortiment_released_roles, updated_at = now(),
      updated_by = 'migration 202611031801 (Sortiment release)'
      where tenant_id = p_tenant_id and area = 'sortiment';
  end if;
  return v_dropped;
end $$;
revoke all on function public.usta_areas_from_legacy(uuid) from public, anon, authenticated;

-- Backfill: every restaurant gets its seven rows, off; then today's releases move over.
do $$ declare r record; v_dropped public.user_role[]; begin
  for r in select id from public.tenants order by created_at, id loop
    v_dropped := public.usta_areas_from_legacy(r.id);
    if cardinality(v_dropped) > 0 then
      raise notice 'tenant %: released roles % have no Usta in the orders (matrix) and are dropped', r.id, v_dropped;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Access per area
-- ---------------------------------------------------------------------------------------------
-- Whether a proposal of this kind is accepted only by the owner: every delete (owner's word of 03.11.2026).
create function public.usta_kind_owner_only(p_kind text) returns boolean
language sql immutable set search_path = public, pg_temp as $$ select coalesce(p_kind, '') ~ '\.delete$' $$;
revoke all on function public.usta_kind_owner_only(text) from public, anon;
grant execute on function public.usta_kind_owner_only(text) to authenticated, service_role;

-- One person's access to one area: enabled (Usta on for the restaurant, the area on, the restaurant active), the
-- person's role in the restaurant and access 'propose' | 'read' | null (matrix, narrowed by released_roles). Internal.
create function public.usta_area_access(p_tenant_id uuid, p_area text, p_user_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with s as (
    select coalesce((select k.enabled and t.is_active and a.enabled
                       from public.tenant_kitchen_agent_settings k
                       join public.tenants t on t.id = k.tenant_id
                       join public.tenant_usta_areas a on a.tenant_id = k.tenant_id and a.area = p_area
                      where k.tenant_id = p_tenant_id), false) as enabled,
           (select a.released_roles from public.tenant_usta_areas a where a.tenant_id = p_tenant_id and a.area = p_area) as roles,
           (select tu.role from public.tenant_users tu where tu.tenant_id = p_tenant_id and tu.user_id = p_user_id) as role),
  m as (select s.*, (select x.access from public.usta_role_matrix x where x.area = p_area and x.role = s.role) as level from s)
  select jsonb_build_object('area', p_area, 'enabled', m.enabled, 'role', m.role,
    'access', case when m.enabled and m.level is not null and (m.roles is null or m.role = any(m.roles)) then m.level end)
  from m $$;
revoke all on function public.usta_area_access(uuid, text, uuid) from public, anon, authenticated;

-- The caller's role when Usta may act for them in the area with at least p_need ('read' or 'propose'); otherwise
-- insufficient_privilege with the hint not_authenticated, agent_off, role_not_released or read_only. Internal.
create function public.usta_area_role(p_tenant_id uuid, p_area text, p_need text default 'read') returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; v_label text := (select label from public.usta_areas where area = p_area); begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501', hint = 'not_authenticated'; end if;
  if p_need is null or p_need not in ('read', 'propose') or v_label is null then
    raise exception 'Unknown area or need' using errcode = '22023', hint = 'invalid_area';
  end if;
  v := public.usta_area_access(p_tenant_id, p_area, auth.uid());
  if not coalesce((v->>'enabled')::boolean, false) then
    raise exception 'Usta is off for this restaurant in %', v_label using errcode = '42501', hint = 'agent_off';
  end if;
  if v->>'access' is null then
    raise exception 'Usta is not released for this role in %', v_label using errcode = '42501', hint = 'role_not_released';
  end if;
  if p_need = 'propose' and v->>'access' <> 'propose' then
    raise exception 'Usta only reads and answers for this role in %', v_label using errcode = '42501', hint = 'read_only';
  end if;
  return (v->>'role')::public.user_role;
end $$;
revoke all on function public.usta_area_role(uuid, text, text) from public, anon, authenticated;

-- The caller's access per area (admin and Worker): {role, areas: [{area, label, enabled, access}]} in the owner's order.
create function public.usta_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('role', public.tenant_member_role(p_tenant_id),
    'areas', coalesce(jsonb_agg(jsonb_build_object('area', a.area, 'label', a.label)
      || (public.usta_area_access(p_tenant_id, a.area, auth.uid()) - 'area' - 'role') order by a.sort_order), '[]'::jsonb))
  from public.usta_areas a $$;
revoke all on function public.usta_access_v1(uuid) from public, anon;
grant execute on function public.usta_access_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The existing gates read the matrix (same names, same answers; "access" added)
-- ---------------------------------------------------------------------------------------------
-- Orders (202611021401), the same answer as before: enabled, role, released (any access; the level: usta_access_v1).
create or replace function public.kitchen_agent_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null)
  from (select public.usta_area_access(p_tenant_id, 'orders', auth.uid()) as v) s $$;
revoke all on function public.kitchen_agent_access_v1(uuid) from public, anon;
grant execute on function public.kitchen_agent_access_v1(uuid) to authenticated;

-- The read gate of the orders (kitchen_agent_orders_v1, …_of_day_v1, …_day_overview_v1): read access is enough.
create or replace function public.kitchen_agent_role(p_tenant_id uuid) returns public.user_role
language sql stable security definer set search_path = public, pg_temp as $$ select public.usta_area_role(p_tenant_id, 'orders', 'read') $$;
revoke all on function public.kitchen_agent_role(uuid) from public, anon, authenticated;

-- Sortiment (202611022101), the same answer as before: enabled, role, released.
create or replace function public.usta_sortiment_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null)
  from (select public.usta_area_access(p_tenant_id, 'sortiment', auth.uid()) as v) s $$;
revoke all on function public.usta_sortiment_access_v1(uuid) from public, anon;
grant execute on function public.usta_sortiment_access_v1(uuid) to authenticated;

create or replace function public.usta_sortiment_role(p_tenant_id uuid) returns public.user_role
language sql stable security definer set search_path = public, pg_temp as $$ select public.usta_area_role(p_tenant_id, 'sortiment', 'read') $$;
revoke all on function public.usta_sortiment_role(uuid) from public, anon, authenticated;

-- "Bestellung annehmen" (202611021401): source ai needs 'propose' in the orders (the kitchen, owner, admin when
-- released); a read-only role is refused there (read_only) and keeps accepting by hand as before.
create or replace function public.accept_order_v1(p_tenant_id uuid, p_order_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v public.orders%rowtype; begin
  v_role := public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  if p_source = 'ai' then perform public.usta_area_role(p_tenant_id, 'orders', 'propose'); end if;
  select * into v from public.orders where id = p_order_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002', hint = 'order_not_found'; end if;
  if v.status <> 'new' then
    return jsonb_build_object('orderId', v.id, 'orderNumber', v.order_number, 'status', v.status, 'changed', false);
  end if;
  update public.orders set status = 'confirmed', updated_at = now() where id = v.id returning * into v;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'order.accepted', v.id::text,
    jsonb_build_object('status', 'new', 'orderNumber', v.order_number), jsonb_build_object('status', 'confirmed', 'orderNumber', v.order_number));
  return jsonb_build_object('orderId', v.id, 'orderNumber', v.order_number, 'status', v.status, 'changed', true);
end $$;
revoke all on function public.accept_order_v1(uuid, uuid, text) from public, anon;
grant execute on function public.accept_order_v1(uuid, uuid, text) to authenticated;
comment on function public.accept_order_v1(uuid, uuid, text) is
  'Accept a new order (new -> confirmed) as owner, admin, staff, cashier or kitchen; audited with its source. Source ai needs propose access in the Usta area orders (usta_role_matrix, tenant_usta_areas).';

-- Opens a proposal for accept (202611022101, 202611031402): only for accept_agent_proposal_v1, which marks the proposal
-- it accepts (koefteman.agent_accept); a direct call is refused (forbidden), so a formula bundle is never accepted in
-- pieces through agent_accept_proposal_steps. The proposal is the restaurant's and still proposed (an expired one
-- becomes 'expired'); the caller has 'propose' in the proposal's area; a delete (usta_kind_owner_only) only the owner.
-- Locks the row and marks it open for agent_proposal_settle in this transaction.
create or replace function public.agent_proposal_open(p_tenant_id uuid, p_proposal_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v public.agent_proposals; begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501', hint = 'not_authenticated'; end if;
  -- 202611031402: only through accept_agent_proposal_v1.
  if coalesce(current_setting('koefteman.agent_accept', true), '') <> p_proposal_id::text then
    raise exception 'Accept through accept_agent_proposal_v1' using errcode = '42501', hint = 'forbidden';
  end if;
  if public.tenant_member_role(p_tenant_id) is null then
    raise exception 'Usta is not released for this role in this area' using errcode = '42501', hint = 'role_not_released';
  end if;
  select * into v from public.agent_proposals where id = p_proposal_id and tenant_id = p_tenant_id for update;
  if v.id is null then
    -- Unknown here: refused as the gate would refuse it when the caller may propose in no area at all.
    if not exists (select 1 from public.usta_areas a where public.usta_area_access(p_tenant_id, a.area, auth.uid())->>'access' = 'propose') then
      if not exists (select 1 from public.usta_areas a where (public.usta_area_access(p_tenant_id, a.area, auth.uid())->>'enabled')::boolean) then
        raise exception 'Usta is off for this restaurant' using errcode = '42501', hint = 'agent_off';
      end if;
      raise exception 'Usta is not released for this role' using errcode = '42501', hint = 'role_not_released';
    end if;
    raise exception 'Proposal not found' using errcode = 'P0002', hint = 'proposal_not_found';
  end if;
  v_role := public.usta_area_role(p_tenant_id, v.area, 'propose');
  if v.status = 'proposed' and v.expires_at <= now() then
    update public.agent_proposals set status = 'expired', decided_at = now(), result = jsonb_build_object('reason', 'expired')
      where id = v.id returning * into v;
  end if;
  if v.status <> 'proposed' then
    return jsonb_build_object('proposalId', v.id, 'status', v.status, 'changed', false, 'result', v.result);
  end if;
  if public.usta_kind_owner_only(v.kind) and v_role <> 'owner' then
    raise exception 'Löschen nimmt nur der Inhaber an.' using errcode = '42501', hint = 'owner_only';
  end if;
  perform set_config('koefteman.agent_proposal_open', v.id::text || ':' || auth.uid()::text, true);
  return jsonb_build_object('proposalId', v.id, 'status', 'open', 'role', v_role, 'kind', v.kind, 'targetId', v.target_id,
    'payload', v.payload, 'before', v.before, 'batchId', v.batch_id);
end $$;
revoke all on function public.agent_proposal_open(uuid, uuid) from public, anon;
grant execute on function public.agent_proposal_open(uuid, uuid) to authenticated;

-- Stores Usta's proposals (202611030901) with the requester's access from the matrix: 'propose' in the area.
create or replace function public.record_agent_proposals_v1(p_tenant_id uuid, p_requested_by uuid, p_area text, p_proposals jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_batch uuid := gen_random_uuid(); v_out jsonb := '[]'::jsonb; v_dropped jsonb := '[]'::jsonb;
  v_cats text[] := '{}'; v_prods text[] := '{}'; v_restored uuid[] := '{}'; v_leaving uuid[] := '{}'; v_item jsonb; v_checked jsonb;
  v_row public.agent_proposals; v_i integer := 0; v_hint text; begin
  if p_area is distinct from 'sortiment' then raise exception 'Unknown area' using errcode = '22023', hint = 'invalid_area'; end if;
  if jsonb_typeof(p_proposals) is distinct from 'array' or jsonb_array_length(p_proposals) not between 1 and 250 then
    raise exception 'Between 1 and 250 proposals' using errcode = '22023', hint = 'invalid_proposals';
  end if;
  if p_requested_by is null or public.usta_area_access(p_tenant_id, p_area, p_requested_by)->>'access' is distinct from 'propose' then
    raise exception 'Usta is not released for this person in Sortiment' using errcode = '42501', hint = 'role_not_released';
  end if;
  for v_item in select value from jsonb_array_elements(p_proposals) loop
    v_i := v_i + 1;
    begin
      v_checked := public.agent_proposal_checked(p_tenant_id, v_item, v_cats, v_prods, v_restored, v_leaving);
      if v_checked->>'kind' = 'category.create' then
        if lower(v_checked->'payload'->>'name') = any(v_cats) then raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate'; end if;
        v_cats := v_cats || lower(v_checked->'payload'->>'name');
      end if;
      if v_checked->>'kind' = 'category.rename' then
        if lower(v_checked->'payload'->>'name') = any(v_cats) then raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate'; end if;
        v_cats := v_cats || lower(v_checked->'payload'->>'name');
      end if;
      if v_checked->>'kind' in ('category.rename', 'category.archive', 'category.delete') and exists (select 1 from jsonb_array_elements(v_out) o
          where o->>'kind' in ('category.rename', 'category.archive', 'category.delete') and o->>'targetId' = v_checked->>'target') then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'kind' = 'category.reorder' and exists (select 1 from jsonb_array_elements(v_out) o where o->>'kind' = 'category.reorder') then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'kind' = 'product.create' then
        if lower(v_checked->'payload'->>'name') = any(v_prods) then raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate'; end if;
        v_prods := v_prods || lower(v_checked->'payload'->>'name');
      end if;
      if v_checked->>'kind' = 'option_group.create' and exists (select 1 from jsonb_array_elements(v_out) o
          where o->>'kind' = 'option_group.create' and lower(o->'payload'->>'name') = lower(v_checked->'payload'->>'name')) then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'target' is not null and exists (select 1 from jsonb_array_elements(v_out) o
          where o->>'targetId' = v_checked->>'target' and o->>'kind' = v_checked->>'kind') then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'kind' = 'product.archive' and exists (select 1 from jsonb_array_elements(v_out) o
          where (o->>'kind' in ('product.update', 'product.listing') and v_checked->'payload'->'productIds' ? (o->>'targetId'))
             or (o->>'kind' = 'product.archive' and o->'payload'->'productIds' ?| array(select jsonb_array_elements_text(v_checked->'payload'->'productIds'))))
      then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'kind' = 'product.update' and v_checked->'payload'->'changes' ? 'restore' then
        v_restored := v_restored || (v_checked->>'target')::uuid;
      end if;
      if v_checked->>'kind' = 'product.archive' then
        v_leaving := v_leaving || array(select e::uuid from jsonb_array_elements_text(v_checked->'payload'->'productIds') e);
      end if;
      if v_checked->>'kind' = 'product.update' and (v_checked->'payload'->'changes' ? 'categoryId' or v_checked->'payload'->'changes' ? 'categoryName') then
        v_leaving := v_leaving || (v_checked->>'target')::uuid;
      end if;
      insert into public.agent_proposals(tenant_id, area, kind, target_id, payload, before, batch_id, requested_by)
      values (p_tenant_id, p_area, v_checked->>'kind', (v_checked->>'target')::uuid, v_checked->'payload', nullif(v_checked->'before', 'null'::jsonb), v_batch, p_requested_by)
      returning * into v_row;
      v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_row.id, 'kind', v_row.kind, 'targetId', v_row.target_id,
        'payload', v_row.payload, 'before', v_row.before, 'status', v_row.status, 'createdAt', v_row.created_at, 'expiresAt', v_row.expires_at));
    exception when sqlstate '22023' or sqlstate '22P02' or sqlstate '22003' then
      get stacked diagnostics v_hint = pg_exception_hint;
      v_dropped := v_dropped || jsonb_build_array(jsonb_build_object('index', v_i, 'hint', coalesce(nullif(v_hint, ''), 'invalid_proposal')));
    end;
  end loop;
  return jsonb_build_object('batchId', v_batch, 'proposals', v_out, 'dropped', v_dropped);
end $$;
revoke all on function public.record_agent_proposals_v1(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_agent_proposals_v1(uuid, uuid, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The operator's switches (service role / SQL editor), audited
-- ---------------------------------------------------------------------------------------------
-- One area of one restaurant: on/off and optionally the roles (null: every role of the matrix; a role the matrix does
-- not give the area is refused). The restaurant's Usta switch (set_kitchen_agent_v1) still gates every area.
create function public.set_usta_area_v1(p_tenant_id uuid, p_area text, p_enabled boolean, p_released_roles public.user_role[], p_actor text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old public.tenant_usta_areas; v_new public.tenant_usta_areas; v_roles public.user_role[]; begin
  if p_actor is null or length(trim(p_actor)) not between 1 and 120 then
    raise exception 'Actor required' using errcode = '22023', hint = 'invalid_actor';
  end if;
  if not exists (select 1 from public.usta_areas where area = p_area) then
    raise exception 'Unknown area' using errcode = '22023', hint = 'invalid_area';
  end if;
  if p_enabled is null or (p_released_roles is not null and array_position(p_released_roles, null) is not null) then
    raise exception 'Switch required' using errcode = '22023', hint = 'invalid_settings';
  end if;
  if p_released_roles is not null and exists (select 1 from unnest(p_released_roles) r
      where not exists (select 1 from public.usta_role_matrix m where m.area = p_area and m.role = r)) then
    raise exception 'A role the matrix does not give this area' using errcode = '22023', hint = 'role_not_in_matrix';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  perform public.ensure_tenant_usta_areas(p_tenant_id);
  v_roles := case when p_released_roles is null then null else (select coalesce(array_agg(distinct r order by r), '{}') from unnest(p_released_roles) r) end;
  select * into v_old from public.tenant_usta_areas where tenant_id = p_tenant_id and area = p_area for update;
  update public.tenant_usta_areas set enabled = p_enabled, released_roles = v_roles, updated_at = now(), updated_by = trim(p_actor)
    where tenant_id = p_tenant_id and area = p_area returning * into v_new;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (trim(p_actor), 'sql', 'usta.area_set',
    jsonb_build_object('tenantId', p_tenant_id, 'area', p_area, 'enabled', v_old.enabled, 'releasedRoles', to_jsonb(v_old.released_roles)),
    jsonb_build_object('tenantId', p_tenant_id, 'area', p_area, 'enabled', v_new.enabled, 'releasedRoles', to_jsonb(v_new.released_roles)));
  return jsonb_build_object('tenantId', p_tenant_id, 'area', p_area, 'enabled', v_new.enabled, 'releasedRoles', to_jsonb(v_new.released_roles));
end $$;
revoke all on function public.set_usta_area_v1(uuid, text, boolean, public.user_role[], text) from public, anon, authenticated;
grant execute on function public.set_usta_area_v1(uuid, text, boolean, public.user_role[], text) to service_role;

-- The kitchen agent's switch (202611021401) as before: Usta on/off for the restaurant and the orders' roles; it now
-- also sets the area orders (on with these roles, or off), so set_kitchen_agent_v1(t, true, '{kitchen}', …) keeps
-- meaning what docs/KUECHEN_AGENT.md says. A role the matrix does not give the orders is refused.
create or replace function public.set_kitchen_agent_v1(p_tenant_id uuid, p_enabled boolean, p_released_roles public.user_role[], p_actor text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old public.tenant_kitchen_agent_settings; v_new public.tenant_kitchen_agent_settings; begin
  if p_actor is null or length(trim(p_actor)) not between 1 and 120 then
    raise exception 'Actor required' using errcode = '22023', hint = 'invalid_actor';
  end if;
  if p_enabled is null or p_released_roles is null or array_position(p_released_roles, null) is not null then
    raise exception 'Switch and roles required' using errcode = '22023', hint = 'invalid_settings';
  end if;
  if exists (select 1 from unnest(p_released_roles) r where not exists (select 1 from public.usta_role_matrix m where m.area = 'orders' and m.role = r)) then
    raise exception 'A role the matrix does not give the orders' using errcode = '22023', hint = 'role_not_in_matrix';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  select * into v_old from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id for update;
  insert into public.tenant_kitchen_agent_settings(tenant_id, enabled, released_roles, updated_at, updated_by)
  values (p_tenant_id, p_enabled, (select coalesce(array_agg(distinct r order by r), '{}') from unnest(p_released_roles) r), now(), trim(p_actor))
  on conflict (tenant_id) do update set enabled = excluded.enabled, released_roles = excluded.released_roles,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by
  returning * into v_new;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (trim(p_actor), 'sql', 'kitchen_agent.set',
    case when v_old.tenant_id is null then null
      else jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_old.enabled, 'releasedRoles', to_jsonb(v_old.released_roles)) end,
    jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_new.enabled, 'releasedRoles', to_jsonb(v_new.released_roles)));
  perform public.set_usta_area_v1(p_tenant_id, 'orders', p_enabled, v_new.released_roles, trim(p_actor));
  return jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_new.enabled, 'releasedRoles', to_jsonb(v_new.released_roles));
end $$;
revoke all on function public.set_kitchen_agent_v1(uuid, boolean, public.user_role[], text) from public, anon, authenticated;
grant execute on function public.set_kitchen_agent_v1(uuid, boolean, public.user_role[], text) to service_role;

-- The release of Sortiment (202611022101) as before (owner and admin only); it now also sets the area sortiment (on
-- with these roles, off with none).
create or replace function public.set_usta_sortiment_v1(p_tenant_id uuid, p_released_roles public.user_role[], p_actor text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old public.tenant_kitchen_agent_settings; v_new public.tenant_kitchen_agent_settings; v_roles public.user_role[]; begin
  if p_actor is null or length(trim(p_actor)) not between 1 and 120 then
    raise exception 'Actor required' using errcode = '22023', hint = 'invalid_actor';
  end if;
  if p_released_roles is null or array_position(p_released_roles, null) is not null
     or not (p_released_roles <@ '{owner,admin}'::public.user_role[]) then
    raise exception 'Only owner and admin can be released for Sortiment' using errcode = '22023', hint = 'invalid_settings';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  v_roles := (select coalesce(array_agg(distinct r order by r), '{}') from unnest(p_released_roles) r);
  select * into v_old from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id for update;
  insert into public.tenant_kitchen_agent_settings(tenant_id, sortiment_released_roles, updated_at, updated_by)
  values (p_tenant_id, v_roles, now(), trim(p_actor))
  on conflict (tenant_id) do update set sortiment_released_roles = excluded.sortiment_released_roles,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by
  returning * into v_new;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (trim(p_actor), 'sql', 'usta.sortiment_set',
    case when v_old.tenant_id is null then null
      else jsonb_build_object('tenantId', p_tenant_id, 'sortimentReleasedRoles', to_jsonb(v_old.sortiment_released_roles)) end,
    jsonb_build_object('tenantId', p_tenant_id, 'sortimentReleasedRoles', to_jsonb(v_new.sortiment_released_roles)));
  perform public.set_usta_area_v1(p_tenant_id, 'sortiment', cardinality(v_roles) > 0, v_roles, trim(p_actor));
  return jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_new.enabled, 'sortimentReleasedRoles', to_jsonb(v_new.sortiment_released_roles));
end $$;
revoke all on function public.set_usta_sortiment_v1(uuid, public.user_role[], text) from public, anon, authenticated;
grant execute on function public.set_usta_sortiment_v1(uuid, public.user_role[], text) to service_role;

comment on column public.tenant_kitchen_agent_settings.released_roles is
  'History of set_kitchen_agent_v1; the gate reads tenant_usta_areas (area orders) since 202611031801.';
comment on column public.tenant_kitchen_agent_settings.sortiment_released_roles is
  'History of set_usta_sortiment_v1; the gate reads tenant_usta_areas (area sortiment) since 202611031801.';

-- ---------------------------------------------------------------------------------------------
-- Geführter Ablauf: the done steps per person (no credentials, no settings)
-- ---------------------------------------------------------------------------------------------
create table public.usta_guide_progress (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  guide text not null check (guide ~ '^[a-z][a-z0-9_]{1,40}$'),
  step text not null check (step ~ '^[a-z][a-z0-9_]{1,40}$'),
  done_at timestamptz not null default now(),
  primary key (tenant_id, user_id, guide, step)
);
alter table public.usta_guide_progress enable row level security;
revoke all on table public.usta_guide_progress from public, anon, authenticated, service_role;
-- Each person reads only their own steps; written only by set_usta_guide_step_v1.
grant select on table public.usta_guide_progress to authenticated, service_role;
create policy usta_guide_progress_select_own on public.usta_guide_progress for select to authenticated
  using (user_id = auth.uid() and public.tenant_member_role(tenant_id) is not null);
comment on table public.usta_guide_progress is
  'Done steps of Usta''s guided flows (Geführter Ablauf) per person. Only a done mark: no credential, no setting is ever stored here.';

-- Marks one step of a guide done (p_done true) or open again (false) for the caller; returns the guide's done steps.
create function public.set_usta_guide_step_v1(p_tenant_id uuid, p_guide text, p_step text, p_done boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501', hint = 'not_authenticated'; end if;
  if public.tenant_member_role(p_tenant_id) is null then raise exception 'Not a member' using errcode = '42501', hint = 'forbidden'; end if;
  if p_guide is null or p_guide !~ '^[a-z][a-z0-9_]{1,40}$' or p_step is null or p_step !~ '^[a-z][a-z0-9_]{1,40}$' or p_done is null then
    raise exception 'Invalid step' using errcode = '22023', hint = 'invalid_step';
  end if;
  if p_done then
    if (select count(*) from public.usta_guide_progress where tenant_id = p_tenant_id and user_id = auth.uid() and guide = p_guide) >= 40 then
      raise exception 'Too many steps' using errcode = '22023', hint = 'invalid_step';
    end if;
    insert into public.usta_guide_progress(tenant_id, user_id, guide, step) values (p_tenant_id, auth.uid(), p_guide, p_step)
      on conflict (tenant_id, user_id, guide, step) do nothing;
  else
    delete from public.usta_guide_progress where tenant_id = p_tenant_id and user_id = auth.uid() and guide = p_guide and step = p_step;
  end if;
  return jsonb_build_object('guide', p_guide, 'done', coalesce((select jsonb_agg(g.step order by g.done_at, g.step)
    from public.usta_guide_progress g where g.tenant_id = p_tenant_id and g.user_id = auth.uid() and g.guide = p_guide), '[]'::jsonb));
end $$;
revoke all on function public.set_usta_guide_step_v1(uuid, text, text, boolean) from public, anon;
grant execute on function public.set_usta_guide_step_v1(uuid, text, text, boolean) to authenticated;

-- The caller's done steps of every guide: {guides: {<guide>: [step, …]}}.
create function public.usta_guide_progress_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501', hint = 'not_authenticated'; end if;
  if public.tenant_member_role(p_tenant_id) is null then raise exception 'Not a member' using errcode = '42501', hint = 'forbidden'; end if;
  return jsonb_build_object('guides', coalesce((select jsonb_object_agg(x.guide, x.steps) from (
    select g.guide, jsonb_agg(g.step order by g.done_at, g.step) as steps from public.usta_guide_progress g
     where g.tenant_id = p_tenant_id and g.user_id = auth.uid() group by g.guide) x), '{}'::jsonb));
end $$;
revoke all on function public.usta_guide_progress_v1(uuid) from public, anon;
grant execute on function public.usta_guide_progress_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Platform console: the switches of a business, read-only
-- ---------------------------------------------------------------------------------------------
-- {tenantId, ustaOn, areas: [{area, label, enabled, roles: [{role, access}]}]}: roles = what the matrix gives the area,
-- narrowed by the restaurant's released_roles. Same gate as the other console reads (platform_admin_actor), audited.
create function public.platform_tenant_usta_areas_v1(p_tenant_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text := public.platform_admin_actor(); v jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Business not found' using errcode = 'P0002', hint = 'tenant_not_found';
  end if;
  select jsonb_build_object('tenantId', p_tenant_id,
    'ustaOn', coalesce((select k.enabled from public.tenant_kitchen_agent_settings k where k.tenant_id = p_tenant_id), false),
    'areas', coalesce(jsonb_agg(jsonb_build_object('area', a.area, 'label', a.label, 'enabled', coalesce(s.enabled, false),
      'roles', coalesce((select jsonb_agg(jsonb_build_object('role', m.role, 'access', m.access) order by m.role)
        from public.usta_role_matrix m where m.area = a.area and (s.released_roles is null or m.role = any(s.released_roles))), '[]'::jsonb))
      order by a.sort_order), '[]'::jsonb))
  into v
  from public.usta_areas a left join public.tenant_usta_areas s on s.tenant_id = p_tenant_id and s.area = a.area;
  insert into public.platform_audit_events(actor, source, action, next)
  values (v_actor, 'admin_ui', 'platform.tenant_usta_areas_read', jsonb_build_object('tenantId', p_tenant_id));
  return v;
end $$;
revoke all on function public.platform_tenant_usta_areas_v1(uuid) from public, anon;
grant execute on function public.platform_tenant_usta_areas_v1(uuid) to authenticated;
