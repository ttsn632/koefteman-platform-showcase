-- Admin authorization: payee binding, e-mail settings, team management and their audit trail
-- (DEV-002 review F-01, DEV-003 F-01..F-04/F-10, DEV-004 F-01/F-05/F-12).
-- tenant_integrations.external_account_id is the payee every checkout charges on. Members could write it
-- through PostgREST, so any role, even kitchen or driver, could divert payments. Integrations are now
-- server-managed: members with role owner/admin read them, and only the admin Worker writes them, through
-- save_tenant_integration_v1 with the service role, after it checked the caller's role and verified with
-- Stripe/PayPal that the account was onboarded for this tenant.

-- One audit trail for payee/integration and team changes. Rows are written by the RPCs below only.
create table public.tenant_admin_audit_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role public.user_role,
  source text not null check (source in ('admin_ui','api','ai')),
  action text not null,
  target text not null,
  previous jsonb,
  next jsonb,
  created_at timestamptz not null default now()
);
create index idx_tenant_admin_audit_events_tenant_created on public.tenant_admin_audit_events(tenant_id, created_at desc);
alter table public.tenant_admin_audit_events enable row level security;
revoke all on public.tenant_admin_audit_events from public, anon, authenticated;
grant select on public.tenant_admin_audit_events to authenticated;
create policy tenant_admin_audit_events_select_manager on public.tenant_admin_audit_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- Role of p_actor as owner/admin of an active tenant, or an insufficient_privilege error.
-- Also validates the declared channel (admin_ui, api, ai).
create function public.tenant_manager_role(p_tenant_id uuid, p_actor uuid, p_source text) returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if p_actor is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = p_actor;
  if v_role is null or v_role not in ('owner','admin') then
    raise exception 'Only owners and admins of an active restaurant may do this' using errcode = '42501';
  end if;
  return v_role;
end $$;
revoke all on function public.tenant_manager_role(uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Integrations (payee binding)
-- ---------------------------------------------------------------------------------------------
drop policy "Tenant members manage integrations" on public.tenant_integrations;
drop policy "Tenant members read integrations" on public.tenant_integrations;
create policy tenant_integrations_select_manager on public.tenant_integrations for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke insert, update, delete, truncate on public.tenant_integrations from authenticated;
-- One provider account pays out to one restaurant only.
create unique index tenant_integrations_provider_account_uidx
  on public.tenant_integrations(provider, external_account_id) where external_account_id is not null;

-- The only write path for integrations; service role only (admin Worker). The Worker passes the caller's
-- user id from get_tenant_access_v1; the role is checked again here. p_external_account_id null keeps the
-- bound account; a different value rebinds the payee. Changes of account or status are audited.
create function public.save_tenant_integration_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_provider text, p_external_account_id text, p_status text,
  p_configuration jsonb default null, p_last_error text default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_row public.tenant_integrations%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_provider not in ('stripe','paypal') then raise exception 'Unsupported provider' using errcode = '22023'; end if;
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, p_provider) on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider for update;
  update public.tenant_integrations set
    external_account_id = coalesce(p_external_account_id, external_account_id),
    status = p_status,
    connected_at = case when p_status <> 'connected' then null
                        when v_prev.status = 'connected' and v_prev.external_account_id is not distinct from coalesce(p_external_account_id, v_prev.external_account_id)
                          then coalesce(v_prev.connected_at, now())
                        else now() end,
    configuration = coalesce(p_configuration, configuration),
    last_sync_at = now(), last_error = p_last_error, updated_at = now()
  where id = v_prev.id returning * into v_row;
  if (v_row.external_account_id, v_row.status) is distinct from (v_prev.external_account_id, v_prev.status) then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source,
      case when v_row.external_account_id is distinct from v_prev.external_account_id then 'integration.account_bound' else 'integration.status_changed' end,
      p_provider,
      jsonb_build_object('external_account_id', v_prev.external_account_id, 'status', v_prev.status),
      jsonb_build_object('external_account_id', v_row.external_account_id, 'status', v_row.status));
  end if;
  return jsonb_build_object('provider', v_row.provider, 'status', v_row.status,
    'externalAccountId', v_row.external_account_id, 'connected', v_row.status = 'connected');
end $$;
revoke all on function public.save_tenant_integration_v1(uuid, uuid, text, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.save_tenant_integration_v1(uuid, uuid, text, text, text, jsonb, text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- E-mail settings: owners and admins only (the late-payment and order mails go to primary_email).
-- Writes already go through set_tenant_notification_settings_v1 only (D1 revoked the member write grants);
-- reading is now limited to owners and admins as well.
-- ---------------------------------------------------------------------------------------------
drop policy if exists "Tenant members manage email settings" on public.tenant_email_settings;
drop policy if exists "Tenant members read email settings" on public.tenant_email_settings;
create policy tenant_email_settings_select_manager on public.tenant_email_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- Team management. The same RPCs serve the admin UI ("Team") and API/AI callers with a member token.
-- Owners and admins manage members; only owners grant the owner role or change an owner; a restaurant
-- always keeps at least one owner. The actor is always auth.uid().
-- ---------------------------------------------------------------------------------------------
create function public.list_tenant_members_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may view the team' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('userId', tu.user_id, 'email', u.email, 'role', tu.role,
      'createdAt', tu.created_at, 'isSelf', tu.user_id = auth.uid()) order by tu.role, u.email)
    from public.tenant_users tu left join auth.users u on u.id = tu.user_id where tu.tenant_id = p_tenant_id), '[]'::jsonb);
end $$;

-- Shared checks for a change of p_user_id's membership to p_next (null: removal). Serializes team changes
-- per tenant first, so the roles it reads (actor and member) cannot change before the caller writes and the
-- last-owner check cannot race. Returns the actor's role and the member's current role (null: not a member).
create function public.tenant_member_change_check(p_tenant_id uuid, p_user_id uuid, p_next public.user_role,
  p_source text, out actor_role public.user_role, out member_role public.user_role)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  actor_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select role into member_role from public.tenant_users where tenant_id = p_tenant_id and user_id = p_user_id;
  if actor_role <> 'owner' and 'owner' in (member_role, p_next) then
    raise exception 'Only owners may grant or change the owner role' using errcode = '42501';
  end if;
  if member_role = 'owner' and p_next is distinct from 'owner'
     and not exists (select 1 from public.tenant_users where tenant_id = p_tenant_id and role = 'owner' and user_id <> p_user_id) then
    raise exception 'A restaurant must keep at least one owner' using errcode = '23514';
  end if;
end $$;
revoke all on function public.tenant_member_change_check(uuid, uuid, public.user_role, text) from public, anon, authenticated;

create function public.tenant_member_audit(p_tenant_id uuid, p_actor_role public.user_role, p_source text, p_action text,
  p_user_id uuid, p_previous public.user_role, p_next public.user_role) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_email text := (select email from auth.users where id = p_user_id); begin
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), p_actor_role, p_source, p_action, p_user_id::text,
    case when p_previous is not null then jsonb_build_object('role', p_previous, 'email', v_email) end,
    case when p_next is not null then jsonb_build_object('role', p_next, 'email', v_email) end);
end $$;
revoke all on function public.tenant_member_audit(uuid, public.user_role, text, text, uuid, public.user_role, public.user_role) from public, anon, authenticated;

create function public.set_tenant_member_role_v1(p_tenant_id uuid, p_user_id uuid, p_role public.user_role, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_check record; begin
  if p_role is null then raise exception 'Role is required' using errcode = '22023'; end if;
  select * into v_check from public.tenant_member_change_check(p_tenant_id, p_user_id, p_role, p_source);
  if v_check.member_role is null then raise exception 'Not a member of this restaurant' using errcode = 'P0002'; end if;
  if v_check.member_role <> p_role then
    update public.tenant_users set role = p_role where tenant_id = p_tenant_id and user_id = p_user_id;
    perform public.tenant_member_audit(p_tenant_id, v_check.actor_role, p_source, 'member.role_changed', p_user_id, v_check.member_role, p_role);
  end if;
  -- A manager who left the owner/admin roles no longer sees the team.
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then return '[]'::jsonb; end if;
  return public.list_tenant_members_v1(p_tenant_id);
end $$;

create function public.remove_tenant_member_v1(p_tenant_id uuid, p_user_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_check record; begin
  select * into v_check from public.tenant_member_change_check(p_tenant_id, p_user_id, null, p_source);
  if v_check.member_role is null then raise exception 'Not a member of this restaurant' using errcode = 'P0002'; end if;
  delete from public.tenant_users where tenant_id = p_tenant_id and user_id = p_user_id;
  perform public.tenant_member_audit(p_tenant_id, v_check.actor_role, p_source, 'member.removed', p_user_id, v_check.member_role, null);
  -- A manager who removed themselves no longer sees the team.
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then return '[]'::jsonb; end if;
  return public.list_tenant_members_v1(p_tenant_id);
end $$;

revoke all on function public.list_tenant_members_v1(uuid) from public, anon;
revoke all on function public.set_tenant_member_role_v1(uuid, uuid, public.user_role, text) from public, anon;
revoke all on function public.remove_tenant_member_v1(uuid, uuid, text) from public, anon;
grant execute on function public.list_tenant_members_v1(uuid) to authenticated;
grant execute on function public.set_tenant_member_role_v1(uuid, uuid, public.user_role, text) to authenticated;
grant execute on function public.remove_tenant_member_v1(uuid, uuid, text) to authenticated;
