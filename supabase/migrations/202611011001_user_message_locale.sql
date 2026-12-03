-- Message language per person: the language in which we send messages to a restaurant's owners and staff
-- (team invitation, alarm mails, later report, push and agent answers). Shop, website and admin stay German.
-- This migration only stores and resolves the language; nothing sends in it yet, so every message stays German.
--
--   message_locales           the languages we offer (short BCP-47 codes). Adding one is one insert in a migration.
--   user_message_settings     one language per person, not per membership. No row means German ('de').
--   tenant_invitations.locale the language the inviter picked, or null when they set none; a picked language is
--                             copied to the person when they accept and have no stored language yet.
--
-- Admin UI, API and AI use the same interfaces (p_source 'admin_ui' | 'api' | 'ai'):
--   get_my_message_locale_v1, set_my_message_locale_v1   the signed-in person (member JWT)
--   set_member_message_locale_v1                         owners/admins for a member of only restaurants they manage (member JWT)
--   message_locale_for_v1                                senders resolve the language for a restaurant address (service role)
-- Changes are audited in tenant_admin_audit_events ('member.message_locale_changed').

create table public.message_locales (
  code text primary key check (code ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  -- The language's own name in its own script, as the language select shows it.
  native_name text not null check (btrim(native_name) <> ''),
  position integer not null unique
);
insert into public.message_locales(code, native_name, position) values
  ('de', 'Deutsch', 1),
  ('tr', 'Türkçe', 2),
  ('ar', 'العربية', 3),
  ('en', 'English', 4);
alter table public.message_locales enable row level security;
-- Read-only for signed-in people and the senders; the list changes only through migrations.
revoke all on table public.message_locales from anon, authenticated, service_role;
grant select on table public.message_locales to authenticated, service_role;
create policy message_locales_select_signed_in on public.message_locales for select to authenticated using (true);

create table public.user_message_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  locale text not null default 'de' references public.message_locales(code),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_source text not null check (updated_source in ('admin_ui','api','ai'))
);
alter table public.user_message_settings enable row level security;
-- Reading only; every write goes through the RPCs below.
revoke all on table public.user_message_settings from anon, authenticated, service_role;
grant select on table public.user_message_settings to authenticated, service_role;

-- The caller is an owner or admin of a restaurant p_user_id belongs to (suspended restaurants included, like the
-- other read gates). Security definer so the policy does not depend on the caller's view of tenant_users.
create function public.manages_team_member(p_user_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.tenant_users me join public.tenant_users them on them.tenant_id = me.tenant_id
    where me.user_id = auth.uid() and me.role in ('owner','admin') and them.user_id = p_user_id);
$$;
revoke all on function public.manages_team_member(uuid) from public, anon;
grant execute on function public.manages_team_member(uuid) to authenticated;

create policy user_message_settings_select_self_or_manager on public.user_message_settings for select to authenticated
  using (user_id = auth.uid() or public.manages_team_member(user_id));

-- Null: the inviter set no language, so accepting stores nothing and the person keeps the German default.
alter table public.tenant_invitations add column locale text references public.message_locales(code);

-- The offered code for p_locale (case-insensitive, surrounding blanks ignored) or invalid_locale.
create function public.message_locale_code(p_locale text) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_code text; begin
  select code into v_code from public.message_locales where lower(code) = lower(btrim(coalesce(p_locale, '')));
  if v_code is null then raise exception 'Unsupported message language' using errcode = '22023', hint = 'invalid_locale'; end if;
  return v_code;
end $$;
revoke all on function public.message_locale_code(text) from public, anon, authenticated;

-- Stores p_locale for p_user_id and audits a change of the effective language in every restaurant listed in
-- p_audit (tenant id -> actor role). An explicit choice always gets a row, even German, so a later invitation
-- cannot override it. Returns the previous effective language.
create function public.store_message_locale(p_user_id uuid, p_locale text, p_actor uuid, p_source text, p_audit jsonb)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_prev text; v_email text; v_tenant text; begin
  select locale into v_prev from public.user_message_settings where user_id = p_user_id for update;
  insert into public.user_message_settings(user_id, locale, updated_at, updated_by, updated_source)
  values (p_user_id, p_locale, now(), p_actor, p_source)
  on conflict (user_id) do update set locale = excluded.locale, updated_at = excluded.updated_at,
    updated_by = excluded.updated_by, updated_source = excluded.updated_source;
  v_prev := coalesce(v_prev, 'de');
  if v_prev <> p_locale then
    select email into v_email from auth.users where id = p_user_id;
    for v_tenant in select jsonb_object_keys(coalesce(p_audit, '{}'::jsonb)) loop
      insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
      values (v_tenant::uuid, p_actor, (p_audit->>v_tenant)::public.user_role, p_source, 'member.message_locale_changed',
        p_user_id::text, jsonb_build_object('locale', v_prev, 'email', v_email), jsonb_build_object('locale', p_locale, 'email', v_email));
    end loop;
  end if;
  return v_prev;
end $$;
revoke all on function public.store_message_locale(uuid, text, uuid, text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The signed-in person: read and set their own message language.
-- ---------------------------------------------------------------------------------------------
-- {"locale", "isDefault" (no choice stored yet), "available": [{"code", "nativeName"}]}
create function public.get_my_message_locale_v1() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_locale text; begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select locale into v_locale from public.user_message_settings where user_id = auth.uid();
  return jsonb_build_object('locale', coalesce(v_locale, 'de'), 'isDefault', v_locale is null,
    'available', (select jsonb_agg(jsonb_build_object('code', code, 'nativeName', native_name) order by position)
      from public.message_locales));
end $$;

-- Audited in every restaurant the person belongs to, so its owners and admins see the change.
create function public.set_my_message_locale_v1(p_locale text, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_locale text; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  v_locale := public.message_locale_code(p_locale);
  perform public.store_message_locale(auth.uid(), v_locale, auth.uid(), p_source,
    (select jsonb_object_agg(tenant_id, role) from public.tenant_users where user_id = auth.uid()));
  return public.get_my_message_locale_v1();
end $$;

revoke all on function public.get_my_message_locale_v1() from public, anon;
revoke all on function public.set_my_message_locale_v1(text, text) from public, anon;
grant execute on function public.get_my_message_locale_v1() to authenticated;
grant execute on function public.set_my_message_locale_v1(text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Owners and admins set the language of a member of their active restaurant, e.g. for kitchen staff or drivers
-- who do not read German. The language is one per person, so the actor must manage EVERY restaurant the person
-- belongs to (owner or admin there, restaurant active; else 42501/member_elsewhere), and in each of them only an
-- owner changes an owner's language (else 42501/owner_role). The person can always set their own with
-- set_my_message_locale_v1. The team lock of each of the person's restaurants is taken in id order, so role and
-- membership changes there cannot interleave. Audited in every restaurant the person belongs to.
-- Returns {"userId", "locale"}.
-- ---------------------------------------------------------------------------------------------
create function public.set_member_message_locale_v1(p_tenant_id uuid, p_user_id uuid, p_locale text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_locale text; v_audit jsonb := '{}'::jsonb; r record; begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  for v_tenant in select tenant_id from public.tenant_users where user_id = p_user_id order by tenant_id loop
    perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || v_tenant::text, 0));
  end loop;
  if not exists (select 1 from public.tenant_users where tenant_id = p_tenant_id and user_id = p_user_id) then
    raise exception 'Not a member of this restaurant' using errcode = 'P0002';
  end if;
  for r in select them.tenant_id, them.role as member_role, me.role as actor_role
      from public.tenant_users them
      left join public.tenants t on t.id = them.tenant_id and t.is_active
      left join public.tenant_users me on me.tenant_id = t.id and me.user_id = auth.uid() and me.role in ('owner','admin')
      where them.user_id = p_user_id order by them.tenant_id loop
    if r.actor_role is null then
      raise exception 'This person also belongs to a restaurant you do not manage' using errcode = '42501', hint = 'member_elsewhere';
    end if;
    if r.actor_role <> 'owner' and r.member_role = 'owner' then
      raise exception 'Only owners may change an owner''s settings' using errcode = '42501', hint = 'owner_role';
    end if;
    v_audit := v_audit || jsonb_build_object(r.tenant_id, r.actor_role);
  end loop;
  v_locale := public.message_locale_code(p_locale);
  perform public.store_message_locale(p_user_id, v_locale, auth.uid(), p_source, v_audit);
  return jsonb_build_object('userId', p_user_id, 'locale', v_locale);
end $$;
revoke all on function public.set_member_message_locale_v1(uuid, uuid, text, text) from public, anon;
grant execute on function public.set_member_message_locale_v1(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Resolver for messages to a restaurant address (alarm address, restaurant e-mail), service role only:
--   1. a member of that restaurant with that e-mail address -> that person's language;
--   2. otherwise the restaurant's first owner (oldest membership) -> that owner's language;
--   3. otherwise German.
-- A person without a stored choice reads German. Always returns an offered code.
-- ---------------------------------------------------------------------------------------------
create function public.message_locale_for_v1(p_tenant_id uuid, p_email text default null) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select coalesce(s.locale, 'de') from public.tenant_users tu join auth.users u on u.id = tu.user_id
       left join public.user_message_settings s on s.user_id = tu.user_id
     where tu.tenant_id = p_tenant_id and lower(btrim(u.email)) = lower(btrim(p_email))
     order by tu.created_at, tu.user_id limit 1),
    (select coalesce(s.locale, 'de') from public.tenant_users tu left join public.user_message_settings s on s.user_id = tu.user_id
     where tu.tenant_id = p_tenant_id and tu.role = 'owner'
     order by tu.created_at, tu.user_id limit 1),
    'de');
$$;
revoke all on function public.message_locale_for_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.message_locale_for_v1(uuid, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Accepting an invitation with a language copies it to the person if they have no stored language yet; an
-- invitation without one stores nothing. Otherwise the body is unchanged from 202610151747_member_invitations.sql;
-- the acceptance audit records the copied language (null when nothing was copied).
-- ---------------------------------------------------------------------------------------------
create or replace function public.tenant_invitation_accept(p_token text, p_user_id uuid, p_source text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_hash bytea := extensions.digest(coalesce(p_token, ''), 'sha256'); v_tenant uuid; v_inv public.tenant_invitations;
  v_email text; v_existing public.user_role; v_tenant_name text; v_locale text; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if p_user_id is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tenant_id into v_tenant from public.tenant_invitations where token_hash = v_hash and status = 'pending';
  if v_tenant is null then raise exception 'Invitation not found' using errcode = 'P0002', hint = 'invitation_invalid'; end if;
  -- Same lock order as the team RPCs: team lock first, then the invitation row.
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || v_tenant::text, 0));
  select * into v_inv from public.tenant_invitations where token_hash = v_hash and status = 'pending' for update;
  if v_inv.id is null then raise exception 'Invitation not found' using errcode = 'P0002', hint = 'invitation_invalid'; end if;
  if v_inv.expires_at <= now() then raise exception 'Invitation expired' using errcode = '22023', hint = 'invitation_expired'; end if;
  select lower(btrim(email)) into v_email from auth.users where id = p_user_id;
  if v_email is distinct from v_inv.email then
    raise exception 'This invitation is for another e-mail address' using errcode = '42501', hint = 'email_mismatch';
  end if;
  select name into v_tenant_name from public.tenants where id = v_inv.tenant_id and is_active;
  if v_tenant_name is null then raise exception 'This restaurant is suspended' using errcode = '42501', hint = 'tenant_suspended'; end if;
  -- An existing member keeps their role; the invitation is used up either way.
  select role into v_existing from public.tenant_users where tenant_id = v_inv.tenant_id and user_id = p_user_id;
  if v_existing is null then
    insert into public.tenant_users(tenant_id, user_id, role) values (v_inv.tenant_id, p_user_id, v_inv.role);
  end if;
  -- A stored language (chosen by the person, set by a manager or copied earlier) wins over the invitation's.
  if v_inv.locale is not null then
    insert into public.user_message_settings(user_id, locale, updated_at, updated_by, updated_source)
    values (p_user_id, v_inv.locale, now(), p_user_id, p_source)
    on conflict (user_id) do nothing returning locale into v_locale;
  end if;
  update public.tenant_invitations set status = 'accepted', accepted_at = now(), accepted_by = p_user_id where id = v_inv.id;
  perform public.tenant_invitation_audit(v_inv, p_user_id, coalesce(v_existing, v_inv.role), p_source, 'invitation.accepted',
    null, jsonb_build_object('email', v_inv.email, 'role', v_inv.role, 'alreadyMember', v_existing is not null,
      'messageLocale', v_locale));
  if v_existing is null then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (v_inv.tenant_id, p_user_id, v_inv.role, p_source, 'member.added', p_user_id::text, null,
      jsonb_build_object('role', v_inv.role, 'email', v_inv.email, 'invitationId', v_inv.id));
  end if;
  return jsonb_build_object('tenantId', v_inv.tenant_id, 'tenantName', v_tenant_name, 'role', coalesce(v_existing, v_inv.role),
    'alreadyMember', v_existing is not null);
end $$;
revoke all on function public.tenant_invitation_accept(text, uuid, text) from public, anon, authenticated;
