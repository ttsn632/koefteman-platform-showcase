-- Role "Verkäufer" (seller, enum value from 202612021901): read access for an external seller who shows the system
-- (docs/VORFUEHRMODUS.md). The seller sees the overview, Bestellungen, the kitchen board and the delivery board of the
-- restaurant, always with customer data masked (customer_data_masked, 202612021902), and changes nothing.
--
-- Enforced in the database, not in the admin:
--   * Reads: no policy and no RPC that lists its roles names the seller, so it reads none of the restaurant's customers,
--     payments, receipts, settings, integrations or team. public.orders has no policy for it either: it reads orders only
--     through list_orders_v1, masked. Here it gets the order items (products, quantities, prices) so the boards show what
--     was ordered. What every member reads (catalog, opening hours, delivery zones, kitchen alarm settings, the order
--     acceptance pause, the restaurant's own name and address) the shop shows publicly anyway.
--   * Writes: every write policy and every RPC that changes something names its roles, none names the seller. On top of
--     that, seller_read_only_request runs before every Data API request (PostgREST db-pre-request) and makes the request's
--     transaction read-only for an account that is a seller and nothing else, so no write can pass, whatever the RPC.
--   * The admin Worker allows no seller on any of its endpoints (payments, Usta, mails, documents, team, staff).
--   * Only the owner invites a seller, changes someone to or from seller, or revokes such an invitation (like the owner role).

-- ---------------------------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------------------------
drop policy order_items_member_select on public.order_items;
create policy order_items_member_select on public.order_items for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,cashier,kitchen,seller}')
         or (public.has_tenant_role(tenant_id, '{driver}')
             and exists (select 1 from public.orders o where o.id = order_id and o.order_type = 'delivery')));

-- Payment alert decisions carry a free-text note of the staff: every role that works orders, not the seller.
drop policy order_payment_alert_events_member_read on public.order_payment_alert_events;
create policy order_payment_alert_events_member_read on public.order_payment_alert_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,cashier,kitchen,driver}'));

-- ---------------------------------------------------------------------------------------------
-- Writes: the read-only request
-- ---------------------------------------------------------------------------------------------
-- PostgREST calls this before every request, after it has set the request's role and JWT claims. An account whose only
-- memberships are seller memberships gets a read-only transaction: any insert, update or delete in the request fails
-- (also inside SECURITY DEFINER functions). Accounts without a seller membership, anonymous requests and the service
-- role are not touched. A person who also works in a restaurant keeps a separate login for the seller access.
-- Accepting an invitation (accept_tenant_invitation_v1: token-bound, adds only the caller's own membership) stays
-- writable, so a seller can join another restaurant or take on a role.
-- It runs before every Data API request (the shop's too): anonymous requests return at once, signed-in ones cost one
-- lookup on idx_tenant_users_user (bool_and of no rows is null: not a seller).
create or replace function public.seller_read_only_request() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); begin
  if v_uid is null then return; end if;
  if current_setting('request.path', true) = '/rpc/accept_tenant_invitation_v1' then return; end if;
  if (select bool_and(role = 'seller') from public.tenant_users where user_id = v_uid) then
    perform set_config('transaction_read_only', 'on', true);
  end if;
end $$;
revoke all on function public.seller_read_only_request() from public;
grant execute on function public.seller_read_only_request() to anon, authenticated, service_role;
comment on function public.seller_read_only_request() is
  'PostgREST db-pre-request: a seller-only account gets a read-only transaction (docs/VORFUEHRMODUS.md).';

alter role authenticator set pgrst.db_pre_request = 'public.seller_read_only_request';
notify pgrst, 'reload config';

-- ---------------------------------------------------------------------------------------------
-- Team: only owners hand out, change or revoke the seller role (202610151747 and 202610101902 bodies, the seller checks
-- added next to the owner checks; nothing else changes).
-- ---------------------------------------------------------------------------------------------
create or replace function public.tenant_member_change_check(p_tenant_id uuid, p_user_id uuid, p_next public.user_role, p_source text,
  out actor_role public.user_role, out member_role public.user_role)
 returns record
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  actor_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select role into member_role from public.tenant_users where tenant_id = p_tenant_id and user_id = p_user_id;
  if actor_role <> 'owner' and 'owner' in (member_role, p_next) then
    raise exception 'Only owners may grant or change the owner role' using errcode = '42501';
  end if;
  if actor_role <> 'owner' and 'seller' in (member_role, p_next) then
    raise exception 'Only owners may grant or change the seller role' using errcode = '42501', hint = 'seller_role';
  end if;
  if member_role = 'owner' and p_next is distinct from 'owner'
     and not exists (select 1 from public.tenant_users where tenant_id = p_tenant_id and role = 'owner' and user_id <> p_user_id) then
    raise exception 'A restaurant must keep at least one owner' using errcode = '23514';
  end if;
end $function$;

create or replace function public.create_tenant_invitation_v1(p_actor_user_id uuid, p_tenant_id uuid, p_email text, p_role public.user_role,
  p_source text default 'api'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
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
  if v_role <> 'owner' and p_role = 'seller' then
    raise exception 'Only owners may grant or change the seller role' using errcode = '42501', hint = 'seller_role';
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
    if v_role <> 'owner' and v_prev.role = 'seller' then
      raise exception 'Only owners may grant or change the seller role' using errcode = '42501', hint = 'seller_role';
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
end $function$;

create or replace function public.resend_tenant_invitation_v1(p_actor_user_id uuid, p_tenant_id uuid, p_invitation_id uuid,
  p_source text default 'api'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_role public.user_role; v_token text; v_prev public.tenant_invitations; v_row public.tenant_invitations; begin
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  select * into v_prev from public.tenant_invitations where id = p_invitation_id and tenant_id = p_tenant_id and status = 'pending' for update;
  if v_prev.id is null then raise exception 'Invitation not found' using errcode = 'P0002', hint = 'invitation_invalid'; end if;
  if v_role <> 'owner' and v_prev.role = 'owner' then
    raise exception 'Only owners may grant or change the owner role' using errcode = '42501', hint = 'owner_role';
  end if;
  if v_role <> 'owner' and v_prev.role = 'seller' then
    raise exception 'Only owners may grant or change the seller role' using errcode = '42501', hint = 'seller_role';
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
end $function$;

create or replace function public.revoke_tenant_invitation_v1(p_tenant_id uuid, p_invitation_id uuid, p_source text default 'api'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_role public.user_role; v_row public.tenant_invitations; begin
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_row from public.tenant_invitations where id = p_invitation_id and tenant_id = p_tenant_id and status = 'pending' for update;
  if v_row.id is null then raise exception 'Invitation not found' using errcode = 'P0002', hint = 'invitation_invalid'; end if;
  if v_role <> 'owner' and v_row.role = 'owner' then
    raise exception 'Only owners may grant or change the owner role' using errcode = '42501', hint = 'owner_role';
  end if;
  if v_role <> 'owner' and v_row.role = 'seller' then
    raise exception 'Only owners may grant or change the seller role' using errcode = '42501', hint = 'seller_role';
  end if;
  update public.tenant_invitations set status = 'revoked', revoked_at = now(), revoked_by = auth.uid() where id = v_row.id;
  perform public.tenant_invitation_audit(v_row, auth.uid(), v_role, p_source, 'invitation.revoked',
    jsonb_build_object('email', v_row.email, 'role', v_row.role), null);
  return public.list_tenant_invitations_v1(p_tenant_id);
end $function$;
