-- Superadmin stage 1, ship A (docs/PLATTFORM_KONSOLE.md): the platform role, strong sign-in and the console shell.
-- Prepared migration ONLY. Never apply to production without review.
--
--   platform_admins            who is a platform admin (superadmin). Filled ONLY through the SQL editor or the service
--                              role; there is no UI and no RPC that adds anyone. Adding and removing is audited.
--   is_platform_admin()        a row for the signed-in user AND a session at aal2 (TOTP second factor, Supabase MFA).
--                              Without the second factor a platform admin is an ordinary user.
--   platform_admin_status_v1   the signed-in user's own state (listed, aal, active), so the admin can offer the
--                              second-factor step before the console opens. Says nothing about anyone else.
--   platform_tenants_v1        console: every business (name, slug, domain, active), platform-managed fields only.
--   platform_health_v1         console: ops_platform_health_v1 read-only (counts and job heartbeats, no customer data).
--
-- Every platform RPC checks is_platform_admin() and writes platform_audit_events; the source check gains 'admin_ui'.
-- Nothing here bypasses tenant RLS: a platform admin reads a business's orders, customers or settings only as a normal
-- member of that business. No impersonation, no business creation (ship B), no superagent.

-- ---------------------------------------------------------------------------------------------
-- Audit source: the console calls from the admin UI.
-- ---------------------------------------------------------------------------------------------
alter table public.platform_audit_events drop constraint platform_audit_events_source_check;
alter table public.platform_audit_events add constraint platform_audit_events_source_check
  check (source in ('sql','api','ai','admin_ui'));

-- ---------------------------------------------------------------------------------------------
-- Platform admins.
-- ---------------------------------------------------------------------------------------------
create table public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  note text check (note is null or length(note) <= 200),
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
-- No policy: nobody reads or writes it through the Data API except the service role (which bypasses RLS).
revoke all on table public.platform_admins from public, anon, authenticated, service_role;
grant select, insert, delete on table public.platform_admins to service_role;

-- Adding or removing a platform admin is a platform action: one audit row each, whoever did it (SQL editor or service
-- role). Runs as the caller (no security definer), so current_user names who changed it.
create function public.platform_admins_audit() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (left(current_user, 80), case when current_user = 'service_role' then 'api' else 'sql' end,
    case tg_op when 'INSERT' then 'platform_admin.added' else 'platform_admin.removed' end,
    case when tg_op = 'DELETE' then jsonb_build_object('userId', old.user_id) end,
    case when tg_op = 'INSERT' then jsonb_build_object('userId', new.user_id) end);
  return null;
end $$;
revoke all on function public.platform_admins_audit() from public, anon, authenticated;
create trigger platform_admins_audit after insert or delete on public.platform_admins
  for each row execute function public.platform_admins_audit();

-- The gate. auth.jwt() carries the session's authenticator assurance level: aal1 after the password, aal2 only after
-- the TOTP factor was verified in this session. plpgsql so the migration also loads where auth.jwt() is missing.
create function public.is_platform_admin() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return auth.uid() is not null
    and coalesce(auth.jwt()->>'aal', '') = 'aal2'
    and exists (select 1 from public.platform_admins where user_id = auth.uid());
end $$;
revoke all on function public.is_platform_admin() from public, anon;
grant execute on function public.is_platform_admin() to authenticated;

-- Raises 42501 unless is_platform_admin(); returns the actor for the audit row.
create function public.platform_admin_actor() returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  return auth.uid()::text;
end $$;
revoke all on function public.platform_admin_actor() from public, anon, authenticated;

-- {"listed", "aal", "active"}: listed = a platform_admins row for me; active = is_platform_admin().
create function public.platform_admin_status_v1() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_listed boolean; begin
  if auth.uid() is null then raise exception 'not authorized' using errcode = '42501'; end if;
  v_listed := exists (select 1 from public.platform_admins where user_id = auth.uid());
  return jsonb_build_object('listed', v_listed, 'aal', coalesce(auth.jwt()->>'aal', 'aal1'), 'active', public.is_platform_admin());
end $$;
revoke all on function public.platform_admin_status_v1() from public, anon;
grant execute on function public.platform_admin_status_v1() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Console RPCs (platform admins at aal2; audited).
-- ---------------------------------------------------------------------------------------------
-- [{"id", "name", "slug", "domain", "isActive", "createdAt"}] by name. Nothing from inside a business.
create function public.platform_tenants_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text := public.platform_admin_actor(); v jsonb; begin
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug, 'domain', t.domain,
    'isActive', t.is_active, 'createdAt', t.created_at) order by lower(t.name), t.id), '[]'::jsonb) into v
  from public.tenants t;
  insert into public.platform_audit_events(actor, source, action, next)
  values (v_actor, 'admin_ui', 'platform.tenants_listed', jsonb_build_object('count', jsonb_array_length(v)));
  return v;
end $$;
revoke all on function public.platform_tenants_v1() from public, anon;
grant execute on function public.platform_tenants_v1() to authenticated;

-- ops_platform_health_v1 as it is (generatedAt, thresholds, jobs, tenants with something to report): counts only.
create function public.platform_health_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text := public.platform_admin_actor(); v jsonb; begin
  v := public.ops_platform_health_v1();
  insert into public.platform_audit_events(actor, source, action, next)
  values (v_actor, 'admin_ui', 'platform.health_read', jsonb_build_object('tenantsReporting', jsonb_array_length(v->'tenants')));
  return v;
end $$;
revoke all on function public.platform_health_v1() from public, anon;
grant execute on function public.platform_health_v1() to authenticated;
