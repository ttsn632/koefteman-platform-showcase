-- Team invitations with consent. Owners and admins invite a person by e-mail and role; the person becomes a
-- member only after opening the link from the invitation e-mail and either setting a password (new account)
-- or signing in (existing account). Nothing here looks at auth.users before acceptance, so creating or
-- resending an invitation answers the same whether or not the address already has an account.
--
-- The link carries a random token that only the invitation e-mail contains: the table stores its SHA-256,
-- the service-role RPCs hand the token to the admin Worker, which mails it and never returns it to the caller.
-- Every change is audited in tenant_admin_audit_events. Admin UI, API and AI use the same interfaces:
--   create/resend: admin Worker POST /api/team/invitations[/resend] (service role, mails the link)
--   list/revoke:   list_tenant_invitations_v1, revoke_tenant_invitation_v1 (member JWT)
--   accept:        accept_tenant_invitation_v1 (signed-in invitee) or the Worker's /api/invitations/accept
--                  (new account: creates the auth user, then accept_tenant_invitation_for_user_v1)

create table public.tenant_invitations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and length(email) <= 254 and email ~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$'),
  role public.user_role not null,
  token_hash bytea not null unique,
  status text not null default 'pending' check (status in ('pending','accepted','revoked')),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- When the current link was issued; a resend issues a new link and invalidates the previous one.
  sent_at timestamptz not null default now(),
  send_count integer not null default 1,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null
);
-- One open invitation per address and restaurant; inviting again renews it.
create unique index tenant_invitations_pending_uidx on public.tenant_invitations(tenant_id, email) where status = 'pending';
alter table public.tenant_invitations enable row level security;
-- No API access to the table (token hashes); everything goes through the RPCs below.
revoke all on public.tenant_invitations from public, anon, authenticated;

-- The invitation as owners and admins see it in the team list.
create function public.tenant_invitation_json(p_inv public.tenant_invitations) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', p_inv.id, 'email', p_inv.email, 'role', p_inv.role, 'createdAt', p_inv.created_at,
    'sentAt', p_inv.sent_at, 'sendCount', p_inv.send_count, 'expiresAt', p_inv.expires_at, 'expired', p_inv.expires_at <= now(),
    'invitedBy', (select email from auth.users where id = p_inv.invited_by));
$$;
revoke all on function public.tenant_invitation_json(public.tenant_invitations) from public, anon, authenticated;

-- What the admin Worker needs to mail a freshly issued link: the invitation, the token and the tenant's sender.
-- Like the order e-mails, the tenant's sender address is used only on the tenant's own verified domain.
create function public.tenant_invitation_mail(p_inv public.tenant_invitations, p_token text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select public.tenant_invitation_json(p_inv) || jsonb_build_object('token', p_token,
    'tenantId', p_inv.tenant_id, 'tenantName', t.name, 'timezone', t.timezone,
    'sender', jsonb_build_object('name', coalesce(s.sender_name, s.brand_name, t.name),
      'email', case when s.domain_status = 'verified' and lower(split_part(s.sender_email, '@', 2)) = lower(s.email_domain) then s.sender_email end,
      'replyTo', s.reply_to_email))
  from public.tenants t left join public.tenant_email_settings s on s.tenant_id = t.id where t.id = p_inv.tenant_id;
$$;
revoke all on function public.tenant_invitation_mail(public.tenant_invitations, text) from public, anon, authenticated;

create function public.tenant_invitation_audit(p_inv public.tenant_invitations, p_actor uuid, p_actor_role public.user_role,
  p_source text, p_action text, p_previous jsonb, p_next jsonb) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_inv.tenant_id, p_actor, p_actor_role, p_source, p_action, p_inv.id::text, p_previous, p_next);
$$;
revoke all on function public.tenant_invitation_audit(public.tenant_invitations, uuid, public.user_role, text, text, jsonb, jsonb) from public, anon, authenticated;

-- At most 50 open invitations per restaurant; a new or revived (expired) invitation counts against it.
create function public.tenant_invitation_check_limit(p_tenant_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (select count(*) from public.tenant_invitations where tenant_id = p_tenant_id and status = 'pending' and expires_at > now()) >= 50 then
    raise exception 'Too many open invitations' using errcode = '54000', hint = 'invitation_limit';
  end if;
end $$;
revoke all on function public.tenant_invitation_check_limit(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Create and resend (service role: the admin Worker mails the returned token and drops it).
-- Both serialize with the team RPCs on the tenant's team lock. Admins cannot invite owners.
-- ---------------------------------------------------------------------------------------------
create function public.create_tenant_invitation_v1(p_actor_user_id uuid, p_tenant_id uuid, p_email text,
  p_role public.user_role, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_email text := lower(btrim(coalesce(p_email, ''))); v_token text;
  v_prev public.tenant_invitations; v_row public.tenant_invitations; begin
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_role is null then raise exception 'Role is required' using errcode = '22023', hint = 'invalid_role'; end if;
  if length(v_email) > 254 or v_email !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' then
    raise exception 'Invalid e-mail address' using errcode = '22023', hint = 'invalid_email';
  end if;
  if v_role <> 'owner' and p_role = 'owner' then
    raise exception 'Only owners may grant or change the owner role' using errcode = '42501', hint = 'owner_role';
  end if;
  -- Only this restaurant's own members are compared, which its owners and admins already see in the team list.
  if exists (select 1 from public.tenant_users tu join auth.users u on u.id = tu.user_id
             where tu.tenant_id = p_tenant_id and lower(btrim(u.email)) = v_email) then
    raise exception 'Already a member of this restaurant' using errcode = '23505', hint = 'already_member';
  end if;
  select * into v_prev from public.tenant_invitations where tenant_id = p_tenant_id and email = v_email and status = 'pending' for update;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  if v_prev.id is null then
    perform public.tenant_invitation_check_limit(p_tenant_id);
    insert into public.tenant_invitations(tenant_id, email, role, token_hash, invited_by, expires_at)
    values (p_tenant_id, v_email, p_role, extensions.digest(v_token, 'sha256'), p_actor_user_id, now() + interval '7 days')
    returning * into v_row;
  else
    if v_role <> 'owner' and v_prev.role = 'owner' then
      raise exception 'Only owners may grant or change the owner role' using errcode = '42501', hint = 'owner_role';
    end if;
    if v_prev.sent_at > now() - interval '1 minute' then
      raise exception 'Invitation was sent less than a minute ago' using errcode = '55000', hint = 'invitation_cooldown';
    end if;
    if v_prev.expires_at <= now() then perform public.tenant_invitation_check_limit(p_tenant_id); end if;
    update public.tenant_invitations set role = p_role, token_hash = extensions.digest(v_token, 'sha256'), invited_by = p_actor_user_id,
      sent_at = now(), send_count = send_count + 1, expires_at = now() + interval '7 days'
    where id = v_prev.id returning * into v_row;
  end if;
  perform public.tenant_invitation_audit(v_row, p_actor_user_id, v_role, p_source, 'invitation.created',
    case when v_prev.id is not null then jsonb_build_object('email', v_prev.email, 'role', v_prev.role, 'expiresAt', v_prev.expires_at) end,
    jsonb_build_object('email', v_row.email, 'role', v_row.role, 'expiresAt', v_row.expires_at));
  return public.tenant_invitation_mail(v_row, v_token);
end $$;

-- Issues a new link for an open (or expired, not yet revoked) invitation; the previous link stops working.
create function public.resend_tenant_invitation_v1(p_actor_user_id uuid, p_tenant_id uuid, p_invitation_id uuid,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_token text; v_prev public.tenant_invitations; v_row public.tenant_invitations; begin
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  select * into v_prev from public.tenant_invitations where id = p_invitation_id and tenant_id = p_tenant_id and status = 'pending' for update;
  if v_prev.id is null then raise exception 'Invitation not found' using errcode = 'P0002', hint = 'invitation_invalid'; end if;
  if v_role <> 'owner' and v_prev.role = 'owner' then
    raise exception 'Only owners may grant or change the owner role' using errcode = '42501', hint = 'owner_role';
  end if;
  if v_prev.sent_at > now() - interval '1 minute' then
    raise exception 'Invitation was sent less than a minute ago' using errcode = '55000', hint = 'invitation_cooldown';
  end if;
  if v_prev.expires_at <= now() then perform public.tenant_invitation_check_limit(p_tenant_id); end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  update public.tenant_invitations set token_hash = extensions.digest(v_token, 'sha256'), sent_at = now(),
    send_count = send_count + 1, expires_at = now() + interval '7 days'
  where id = v_prev.id returning * into v_row;
  perform public.tenant_invitation_audit(v_row, p_actor_user_id, v_role, p_source, 'invitation.resent',
    jsonb_build_object('email', v_prev.email, 'role', v_prev.role, 'expiresAt', v_prev.expires_at),
    jsonb_build_object('email', v_row.email, 'role', v_row.role, 'expiresAt', v_row.expires_at));
  return public.tenant_invitation_mail(v_row, v_token);
end $$;

revoke all on function public.create_tenant_invitation_v1(uuid, uuid, text, public.user_role, text) from public, anon, authenticated;
revoke all on function public.resend_tenant_invitation_v1(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_tenant_invitation_v1(uuid, uuid, text, public.user_role, text) to service_role;
grant execute on function public.resend_tenant_invitation_v1(uuid, uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- List and revoke (member JWT; owners and admins). Suspended restaurants can list but not revoke.
-- ---------------------------------------------------------------------------------------------
create function public.list_tenant_invitations_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may view the team' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(public.tenant_invitation_json(i) order by i.created_at, i.email)
    from public.tenant_invitations i where i.tenant_id = p_tenant_id and i.status = 'pending'), '[]'::jsonb);
end $$;

create function public.revoke_tenant_invitation_v1(p_tenant_id uuid, p_invitation_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.tenant_invitations; begin
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_row from public.tenant_invitations where id = p_invitation_id and tenant_id = p_tenant_id and status = 'pending' for update;
  if v_row.id is null then raise exception 'Invitation not found' using errcode = 'P0002', hint = 'invitation_invalid'; end if;
  if v_role <> 'owner' and v_row.role = 'owner' then
    raise exception 'Only owners may grant or change the owner role' using errcode = '42501', hint = 'owner_role';
  end if;
  update public.tenant_invitations set status = 'revoked', revoked_at = now(), revoked_by = auth.uid() where id = v_row.id;
  perform public.tenant_invitation_audit(v_row, auth.uid(), v_role, p_source, 'invitation.revoked',
    jsonb_build_object('email', v_row.email, 'role', v_row.role), null);
  return public.list_tenant_invitations_v1(p_tenant_id);
end $$;

revoke all on function public.list_tenant_invitations_v1(uuid) from public, anon;
revoke all on function public.revoke_tenant_invitation_v1(uuid, uuid, text) from public, anon;
grant execute on function public.list_tenant_invitations_v1(uuid) to authenticated;
grant execute on function public.revoke_tenant_invitation_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Preview and accept. The token is the invitee's proof that they read the invitation e-mail; the
-- accepting account must carry the invited address. Only then is the membership created.
-- ---------------------------------------------------------------------------------------------

-- What the invitation page shows before acceptance (service role: the Worker's public preview endpoint).
-- An unknown, used or revoked token reveals nothing.
create function public.get_tenant_invitation_v1(p_token text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select jsonb_build_object('status', case when i.expires_at <= now() then 'expired' else 'pending' end,
      'email', i.email, 'role', i.role, 'expiresAt', i.expires_at, 'tenantName', t.name)
    from public.tenant_invitations i join public.tenants t on t.id = i.tenant_id
    where i.token_hash = extensions.digest(coalesce(p_token, ''), 'sha256') and i.status = 'pending'),
    jsonb_build_object('status', 'invalid'));
$$;
revoke all on function public.get_tenant_invitation_v1(text) from public, anon, authenticated;
grant execute on function public.get_tenant_invitation_v1(text) to service_role;

create function public.tenant_invitation_accept(p_token text, p_user_id uuid, p_source text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_hash bytea := extensions.digest(coalesce(p_token, ''), 'sha256'); v_tenant uuid; v_inv public.tenant_invitations;
  v_email text; v_existing public.user_role; v_tenant_name text; begin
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
  update public.tenant_invitations set status = 'accepted', accepted_at = now(), accepted_by = p_user_id where id = v_inv.id;
  perform public.tenant_invitation_audit(v_inv, p_user_id, coalesce(v_existing, v_inv.role), p_source, 'invitation.accepted',
    null, jsonb_build_object('email', v_inv.email, 'role', v_inv.role, 'alreadyMember', v_existing is not null));
  if v_existing is null then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (v_inv.tenant_id, p_user_id, v_inv.role, p_source, 'member.added', p_user_id::text, null,
      jsonb_build_object('role', v_inv.role, 'email', v_inv.email, 'invitationId', v_inv.id));
  end if;
  return jsonb_build_object('tenantId', v_inv.tenant_id, 'tenantName', v_tenant_name, 'role', coalesce(v_existing, v_inv.role),
    'alreadyMember', v_existing is not null);
end $$;
revoke all on function public.tenant_invitation_accept(text, uuid, text) from public, anon, authenticated;

-- The signed-in invitee accepts (admin UI after login, or an API/AI client with the invitee's token).
create function public.accept_tenant_invitation_v1(p_token text, p_source text default 'api') returns jsonb
language sql security definer set search_path = public, pg_temp as $$
  select public.tenant_invitation_accept(p_token, auth.uid(), p_source);
$$;
revoke all on function public.accept_tenant_invitation_v1(text, text) from public, anon;
grant execute on function public.accept_tenant_invitation_v1(text, text) to authenticated;

-- The admin Worker accepts for the account it has just created with the invited address and the password
-- the invitee chose (service role).
create function public.accept_tenant_invitation_for_user_v1(p_token text, p_user_id uuid, p_source text default 'api') returns jsonb
language sql security definer set search_path = public, pg_temp as $$
  select public.tenant_invitation_accept(p_token, p_user_id, p_source);
$$;
revoke all on function public.accept_tenant_invitation_for_user_v1(text, uuid, text) from public, anon, authenticated;
grant execute on function public.accept_tenant_invitation_for_user_v1(text, uuid, text) to service_role;
