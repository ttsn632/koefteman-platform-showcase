-- Team invitations: SQL checks. Each block raises on failure and prints PASS on success. Blocks keep their
-- effects and build on each other (a top-level statement is one transaction, like one PostgREST request).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- V-00 grants: create/resend/preview/accept-for-user are service-role only, list/revoke/accept are for
-- signed-in users, helpers are internal, and the table (token hashes) has no API grants at all.
do $$ declare f text; p text; begin
  foreach f in array array['public.create_tenant_invitation_v1(uuid,uuid,text,public.user_role,text)',
    'public.resend_tenant_invitation_v1(uuid,uuid,uuid,text)','public.get_tenant_invitation_v1(text)',
    'public.accept_tenant_invitation_for_user_v1(text,uuid,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
    assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
  end loop;
  foreach f in array array['public.list_tenant_invitations_v1(uuid)','public.revoke_tenant_invitation_v1(uuid,uuid,text)',
    'public.accept_tenant_invitation_v1(text,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  foreach f in array array['public.tenant_invitation_json(public.tenant_invitations)','public.tenant_invitation_mail(public.tenant_invitations,text)',
    'public.tenant_invitation_audit(public.tenant_invitations,uuid,public.user_role,text,text,jsonb,jsonb)',
    'public.tenant_invitation_accept(text,uuid,text)','public.tenant_invitation_check_limit(uuid)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute helper '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
  end loop;
  foreach p in array array['select','insert','update','delete','truncate'] loop
    assert not has_table_privilege('anon','public.tenant_invitations',p),'anon may '||p||' tenant_invitations';
    assert not has_table_privilege('authenticated','public.tenant_invitations',p),'authenticated may '||p||' tenant_invitations';
  end loop;
  assert (select relrowsecurity from pg_class where oid = 'public.tenant_invitations'::regclass), 'RLS off on tenant_invitations';
  raise notice 'PASS V-00 grants: service-only create/resend/preview, member RPCs for list/revoke/accept, no table access';
end $$;

-- V-01 who may invite: owners and admins of an active restaurant; admins never the owner role; only through
-- the service path (the admin Worker), never directly with a member token.
do $$ declare v text; a constant text := 'e1000000-0000-4000-8000-00000000000a'; begin
  foreach v in array array['staff_a','kitchen_a','driver_a','owner_b','existing'] loop
    assert mi.invite(v, a, 'x1@example.invalid', 'kitchen') = 'ERR:42501', v || ' could invite into A';
  end loop;
  assert mi.invite('owner_s', 'e1000000-0000-4000-8000-000000000005', 'x1@example.invalid', 'kitchen') = 'ERR:42501', 'suspended restaurant invited';
  v := mi.invite('admin_a', a, 'x1@example.invalid', 'owner');
  assert v = 'ERR:42501:owner_role', 'admin invited an owner: ' || v;
  v := mi.step('owner_a', format($q$select public.create_tenant_invitation_v1(%L,%L,'x1@example.invalid','kitchen','admin_ui')::text$q$, mi.uid('owner_a'), a));
  assert v = 'ERR:42501', 'member token called create directly: ' || v;
  v := mi.step('anon', $q$select public.get_tenant_invitation_v1('x')::text$q$);
  assert v = 'ERR:42501', 'anon previewed: ' || v;
  assert mi.invite('owner_a', a, 'not-an-address', 'kitchen') = 'ERR:22023:invalid_email', 'invalid address accepted';
  assert mi.invite('owner_a', a, 'x1@example.invalid', 'kitchen', 'browser') = 'ERR:22023', 'unknown source accepted';
  assert mi.invite('owner_a', a, 'Staff-A@Example.invalid', 'kitchen') = 'ERR:23505:already_member', 'current member re-invited';
  assert not exists (select 1 from public.tenant_invitations), 'refused invitations were stored';
  raise notice 'PASS V-01 only owners/admins of an active restaurant invite, admins never as owner, only via the service path';
end $$;

-- V-02 no existence leak: inviting an address that already has an account and one that has none returns the
-- same shape and creates nothing but the invitation (no auth user, no membership). The token is stored hashed.
create table mi.tokens(name text primary key, invitation uuid, token text);
grant all on mi.tokens to public;
do $$ declare r1 jsonb; r2 jsonb; a constant text := 'e1000000-0000-4000-8000-00000000000a'; users int := (select count(*) from auth.users);
  members int := (select count(*) from public.tenant_users); begin
  r1 := mi.invite('owner_a', a, ' Existing.Cook@example.INVALID ', 'kitchen')::jsonb;
  r2 := mi.invite('admin_a', a, 'new.driver@example.invalid', 'driver', 'ai')::jsonb;
  assert (select array_agg(k order by k) from jsonb_object_keys(r1) k) = (select array_agg(k order by k) from jsonb_object_keys(r2) k), 'result keys differ';
  assert (select array_agg(jsonb_typeof(r1->k) order by k) from jsonb_object_keys(r1) k) = (select array_agg(jsonb_typeof(r2->k) order by k) from jsonb_object_keys(r2) k), 'result types differ';
  assert r1->>'email' = 'existing.cook@example.invalid' and r1->>'role' = 'kitchen' and r1->>'tenantName' = 'MI Restaurant A', 'r1 ' || r1;
  assert r1->'sender'->>'email' = 'team@restaurant-a.example.invalid' and r1->'sender'->>'name' = 'Restaurant A', 'sender ' || r1;
  update public.tenant_email_settings set domain_status = 'pending' where tenant_id = a::uuid;
  assert (select public.tenant_invitation_mail(i, 'x')->'sender'->>'email' from public.tenant_invitations i where i.id = (r1->>'id')::uuid) is null,
    'sender address used on an unverified domain';
  update public.tenant_email_settings set domain_status = 'verified', email_domain = 'other.example.invalid' where tenant_id = a::uuid;
  assert (select public.tenant_invitation_mail(i, 'x')->'sender'->>'email' from public.tenant_invitations i where i.id = (r1->>'id')::uuid) is null,
    'sender address used off the tenant domain';
  update public.tenant_email_settings set email_domain = 'restaurant-a.example.invalid' where tenant_id = a::uuid;
  assert r2->>'role' = 'driver' and (r2->>'expired')::boolean = false and r2->>'invitedBy' = 'admin-a@example.invalid', 'r2 ' || r2;
  assert (r1->>'expiresAt')::timestamptz between now() + interval '7 days' - interval '1 minute' and now() + interval '7 days', 'expiry ' || r1;
  assert (select count(*) from auth.users) = users, 'an auth user was created';
  assert (select count(*) from public.tenant_users) = members, 'a membership was created before consent';
  assert length(r1->>'token') = 64 and r1->>'token' <> r2->>'token', 'tokens';
  assert (select token_hash from public.tenant_invitations where id = (r1->>'id')::uuid) = extensions.digest(r1->>'token', 'sha256'), 'hash';
  assert not exists (select 1 from public.tenant_invitations i where position(convert_to(r1->>'token','utf8') in i.token_hash) > 0
    or row_to_json(i)::text like '%' || (r1->>'token') || '%'), 'the token is stored in clear';
  assert coalesce(mi.step('existing', format($q$select public.get_tenant_access_v1(%L)->>'role'$q$, a)), 'none') = 'none', 'invitee has a role before accepting';
  insert into mi.tokens values ('existing', (r1->>'id')::uuid, r1->>'token'), ('driver', (r2->>'id')::uuid, r2->>'token');
  assert (select count(*) from public.tenant_admin_audit_events where action = 'invitation.created' and tenant_id = a::uuid) = 2, 'create not audited';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.created' and source = 'ai' and actor_role = 'admin'
    and actor_user_id = mi.uid('admin_a') and target = r2->>'id' and next->>'role' = 'driver' and previous is null), 'audit row of the AI invitation';
  raise notice 'PASS V-02 identical answer with or without an account; nothing but a hashed invitation exists before consent';
end $$;

-- V-03 owners and admins list open invitations (never a token or hash); other roles and restaurants cannot.
do $$ declare v text; l jsonb; a constant text := 'e1000000-0000-4000-8000-00000000000a'; begin
  l := mi.step('admin_a', format('select public.list_tenant_invitations_v1(%L)::text', a))::jsonb;
  assert jsonb_array_length(l) = 2, 'list ' || l;
  assert l::text not like '%token%' and l::text not like '%hash%', 'list leaks the token: ' || l;
  foreach v in array array['staff_a','kitchen_a','driver_a','owner_b','existing'] loop
    assert mi.step(v, format('select public.list_tenant_invitations_v1(%L)::text', a)) = 'ERR:42501', v || ' listed A''s invitations';
  end loop;
  v := mi.step('owner_a', 'select count(*) from public.tenant_invitations'); assert v = 'ERR:42501', 'table readable by members: ' || v;
  raise notice 'PASS V-03 owners and admins list open invitations without tokens; nobody else can';
end $$;

-- V-04 expiry: an expired link is shown as expired and cannot be accepted; resending renews it with a new link.
do $$ declare v text; r jsonb; t mi.tokens; begin
  select * into t from mi.tokens where name = 'driver';
  update public.tenant_invitations set expires_at = now() - interval '1 second' where id = t.invitation;
  v := mi.step('service', format('select public.get_tenant_invitation_v1(%L)::text', t.token));
  assert (v::jsonb)->>'status' = 'expired' and (v::jsonb)->>'tenantName' = 'MI Restaurant A', 'preview ' || v;
  insert into auth.users(id,email,created_at) values ('e1000000-0000-4000-8000-000000000141','new.driver@example.invalid',now());
  v := mi.step('service', format($q$select public.accept_tenant_invitation_for_user_v1(%L,'e1000000-0000-4000-8000-000000000141','admin_ui')::text$q$, t.token));
  assert v = 'ERR:22023:invitation_expired', 'expired invitation accepted: ' || v;
  v := mi.step('owner_a', $q$select public.list_tenant_invitations_v1('e1000000-0000-4000-8000-00000000000a')::text$q$);
  assert v::jsonb @> jsonb_build_array(jsonb_build_object('id', t.invitation, 'expired', true)), 'list does not mark it expired: ' || v;
  perform mi.age(t.invitation);
  r := mi.step('service', format($q$select public.resend_tenant_invitation_v1(%L,'e1000000-0000-4000-8000-00000000000a',%L,'admin_ui')::text$q$, mi.uid('admin_a'), t.invitation))::jsonb;
  assert r->>'token' <> t.token and (r->>'sendCount')::int = 2 and (r->>'expired')::boolean = false, 'resend ' || r;
  assert (mi.step('service', format('select public.get_tenant_invitation_v1(%L)::text', t.token))::jsonb)->>'status' = 'invalid', 'old link still valid';
  assert (mi.step('service', format('select public.get_tenant_invitation_v1(%L)::text', r->>'token'))::jsonb)->>'status' = 'pending', 'new link not valid';
  update mi.tokens set token = r->>'token' where name = 'driver';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.resent' and target = t.invitation::text
    and actor_user_id = mi.uid('admin_a') and (previous->>'expiresAt')::timestamptz < now()), 'resend not audited';
  raise notice 'PASS V-04 an expired link shows as expired and is refused; a resend issues a new link and kills the old one';
end $$;

-- V-05 resend rules: one-minute cooldown, owner invitations only by owners, other restaurants never.
do $$ declare v text; r jsonb; t mi.tokens; a constant text := 'e1000000-0000-4000-8000-00000000000a'; begin
  select * into t from mi.tokens where name = 'driver';
  v := mi.step('service', format('select public.resend_tenant_invitation_v1(%L,%L,%L,%L)::text', mi.uid('owner_a'), a, t.invitation, 'admin_ui'));
  assert v = 'ERR:55000:invitation_cooldown', 'resend within a minute: ' || v;
  perform mi.age(t.invitation);
  v := mi.step('service', format('select public.resend_tenant_invitation_v1(%L,%L,%L,%L)::text', mi.uid('owner_b'), a, t.invitation, 'admin_ui'));
  assert v = 'ERR:42501', 'B resent A''s invitation: ' || v;
  v := mi.step('service', format('select public.resend_tenant_invitation_v1(%L,%L,%L,%L)::text', mi.uid('owner_b'), 'e1000000-0000-4000-8000-00000000000b', t.invitation, 'admin_ui'));
  assert v = 'ERR:P0002:invitation_invalid', 'B resent A''s invitation through its own tenant: ' || v;
  v := mi.step('service', format('select public.resend_tenant_invitation_v1(%L,%L,%L,%L)::text', mi.uid('kitchen_a'), a, t.invitation, 'admin_ui'));
  assert v = 'ERR:42501', 'kitchen resent: ' || v;
  r := mi.invite('owner_a', a, 'co-owner@example.invalid', 'owner')::jsonb;
  assert r->>'role' = 'owner', 'owner invites an owner: ' || r;
  perform mi.age((r->>'id')::uuid);
  v := mi.step('service', format('select public.resend_tenant_invitation_v1(%L,%L,%L,%L)::text', mi.uid('admin_a'), a, r->>'id', 'admin_ui'));
  assert v = 'ERR:42501:owner_role', 'admin resent an owner invitation: ' || v;
  insert into mi.tokens values ('coowner', (r->>'id')::uuid, r->>'token');
  raise notice 'PASS V-05 resend: cooldown, owner invitations by owners only, never across restaurants';
end $$;

-- V-06 inviting an address with an open invitation renews that invitation (same row, new link, new role).
do $$ declare r jsonb; t mi.tokens; a constant text := 'e1000000-0000-4000-8000-00000000000a'; begin
  select * into t from mi.tokens where name = 'existing';
  assert mi.invite('owner_a', a, 'existing.cook@example.invalid', 'staff') = 'ERR:55000:invitation_cooldown', 'renewal within a minute';
  perform mi.age(t.invitation);
  r := mi.invite('owner_a', a, 'existing.cook@example.invalid', 'staff')::jsonb;
  assert (r->>'id')::uuid = t.invitation and r->>'role' = 'staff' and r->>'token' <> t.token and (r->>'sendCount')::int = 2, 'renewal ' || r;
  assert (select count(*) from public.tenant_invitations where tenant_id = a::uuid and email = 'existing.cook@example.invalid') = 1, 'duplicate invitation';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.created' and target = t.invitation::text
    and previous->>'role' = 'kitchen' and next->>'role' = 'staff'), 'renewal not audited with the previous role';
  update mi.tokens set token = r->>'token' where name = 'existing';
  raise notice 'PASS V-06 inviting again renews the open invitation in place and audits the change';
end $$;

-- V-07 revoke: owners/admins of the restaurant, owner invitations by owners only; a revoked link is dead.
do $$ declare v text; l jsonb; t mi.tokens; a constant text := 'e1000000-0000-4000-8000-00000000000a'; begin
  select * into t from mi.tokens where name = 'coowner';
  assert mi.step('admin_a', format($q$select public.revoke_tenant_invitation_v1(%L,%L,'admin_ui')::text$q$, a, t.invitation)) = 'ERR:42501:owner_role', 'admin revoked an owner invitation';
  assert mi.step('owner_b', format($q$select public.revoke_tenant_invitation_v1(%L,%L,'admin_ui')::text$q$, a, t.invitation)) = 'ERR:42501', 'B revoked A''s invitation';
  assert mi.step('staff_a', format($q$select public.revoke_tenant_invitation_v1(%L,%L,'admin_ui')::text$q$, a, t.invitation)) = 'ERR:42501', 'staff revoked';
  assert mi.step('owner_s', format($q$select public.revoke_tenant_invitation_v1(%L,%L,'admin_ui')::text$q$, 'e1000000-0000-4000-8000-000000000005', t.invitation)) = 'ERR:42501', 'suspended owner revoked';
  l := mi.step('owner_a', format($q$select public.revoke_tenant_invitation_v1(%L,%L,'api')::text$q$, a, t.invitation))::jsonb;
  assert not l @> jsonb_build_array(jsonb_build_object('id', t.invitation)), 'revoked invitation still listed ' || l;
  assert (mi.step('service', format('select public.get_tenant_invitation_v1(%L)::text', t.token))::jsonb)->>'status' = 'invalid', 'revoked link previews';
  insert into auth.users(id,email,created_at) values ('e1000000-0000-4000-8000-000000000142','co-owner@example.invalid',now());
  insert into mi.actors values ('coowner','e1000000-0000-4000-8000-000000000142');
  v := mi.step('coowner', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')::text$q$, t.token));
  assert v = 'ERR:P0002:invitation_invalid', 'revoked invitation accepted: ' || v;
  assert not exists (select 1 from public.tenant_users where user_id = mi.uid('coowner')), 'membership from a revoked invitation';
  v := mi.step('owner_a', format($q$select public.revoke_tenant_invitation_v1(%L,%L,'api')::text$q$, a, t.invitation));
  assert v = 'ERR:P0002:invitation_invalid', 'revoked twice: ' || v;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.revoked' and target = t.invitation::text
    and actor_user_id = mi.uid('owner_a') and source = 'api' and previous->>'role' = 'owner'), 'revoke not audited';
  raise notice 'PASS V-07 revoke is restricted like role changes, audited, and leaves a dead link';
end $$;

-- V-08 acceptance by a signed-in account: only the invited address (any case), once (the link no longer previews); the membership appears
-- with the invited role only now, and both the acceptance and the new member are audited.
do $$ declare v text; r jsonb; t mi.tokens; a constant text := 'e1000000-0000-4000-8000-00000000000a'; begin
  select * into t from mi.tokens where name = 'existing';
  v := mi.step('other', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')::text$q$, t.token));
  assert v = 'ERR:42501:email_mismatch', 'another account accepted: ' || v;
  v := mi.step('anon', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')::text$q$, t.token));
  assert v = 'ERR:42501', 'anon accepted: ' || v;
  v := mi.step('existing', $q$select public.accept_tenant_invitation_v1(repeat('0',64),'admin_ui')::text$q$);
  assert v = 'ERR:P0002:invitation_invalid', 'unknown token: ' || v;
  assert not exists (select 1 from public.tenant_users where user_id = mi.uid('existing')), 'membership before acceptance';
  r := mi.step('existing', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')::text$q$, t.token))::jsonb;
  assert r = jsonb_build_object('tenantId', a, 'tenantName', 'MI Restaurant A', 'role', 'staff', 'alreadyMember', false), 'accept ' || r;
  assert mi.step('existing', format($q$select public.get_tenant_access_v1(%L)->>'role'$q$, a)) = 'staff', 'role after accepting';
  v := mi.step('existing', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')::text$q$, t.token));
  assert v = 'ERR:P0002:invitation_invalid', 'accepted twice: ' || v;
  assert (select status from public.tenant_invitations where id = t.invitation) = 'accepted', 'status';
  assert (mi.step('service', format('select public.get_tenant_invitation_v1(%L)::text', t.token))::jsonb)->>'status' = 'invalid', 'accepted link still previews';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.accepted' and target = t.invitation::text
    and actor_user_id = mi.uid('existing') and actor_role = 'staff'), 'acceptance not audited';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'member.added' and target = mi.uid('existing')::text
    and next->>'role' = 'staff' and next->>'email' = 'existing.cook@example.invalid'), 'new member not audited';
  assert jsonb_array_length(mi.step('owner_a', format('select public.list_tenant_invitations_v1(%L)::text', a))::jsonb) = 1, 'accepted invitation still listed';
  raise notice 'PASS V-08 a signed-in invitee accepts once, only with the invited address; membership and audit follow';
end $$;

-- V-09 acceptance for a new account (the Worker created the auth user with the invited address): service role
-- only; the membership is created with the invited role.
do $$ declare v text; r jsonb; t mi.tokens; begin
  select * into t from mi.tokens where name = 'driver';
  v := mi.step('driver_a', format($q$select public.accept_tenant_invitation_for_user_v1(%L,'e1000000-0000-4000-8000-000000000141','admin_ui')::text$q$, t.token));
  assert v = 'ERR:42501', 'member token used the service accept: ' || v;
  v := mi.step('service', format($q$select public.accept_tenant_invitation_for_user_v1(%L,%L,'admin_ui')::text$q$, t.token, mi.uid('other')));
  assert v = 'ERR:42501:email_mismatch', 'service accepted for another account: ' || v;
  r := mi.step('service', format($q$select public.accept_tenant_invitation_for_user_v1(%L,'e1000000-0000-4000-8000-000000000141','admin_ui')::text$q$, t.token))::jsonb;
  assert r->>'role' = 'driver' and (r->>'alreadyMember')::boolean = false, 'accept ' || r;
  assert (select role from public.tenant_users where tenant_id = 'e1000000-0000-4000-8000-00000000000a' and user_id = 'e1000000-0000-4000-8000-000000000141') = 'driver', 'membership';
  raise notice 'PASS V-09 a new account joins through the service path with the invited role';
end $$;

-- V-10 several restaurants: a member of B accepts an invitation to A and then belongs to both. A person who
-- became a member meanwhile keeps their role; the invitation is used up.
do $$ declare r jsonb; a constant text := 'e1000000-0000-4000-8000-00000000000a'; begin
  r := mi.invite('owner_a', a, 'member-b@example.invalid', 'kitchen')::jsonb;
  r := mi.step('member_b', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')::text$q$, r->>'token'))::jsonb;
  assert r->>'role' = 'kitchen', 'accept ' || r;
  assert (select string_agg(t.slug || ':' || tu.role, ',' order by t.slug) from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id
    where tu.user_id = mi.uid('member_b')) = 'mi-a:kitchen,mi-b:driver', 'memberships of member_b';
  r := mi.invite('owner_a', a, 'other@example.invalid', 'admin')::jsonb;
  insert into public.tenant_users(tenant_id,user_id,role) values (a::uuid, mi.uid('other'), 'driver');
  r := mi.step('other', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')::text$q$, r->>'token'))::jsonb;
  assert r->>'role' = 'driver' and (r->>'alreadyMember')::boolean, 'existing member ' || r;
  assert (select role from public.tenant_users where tenant_id = a::uuid and user_id = mi.uid('other')) = 'driver', 'role escalated by an invitation';
  raise notice 'PASS V-10 accepting adds a second restaurant; an existing member keeps their role';
end $$;

-- V-11 a restaurant suspended after inviting: the invitation cannot be accepted.
do $$ declare v text; r jsonb; begin
  r := mi.invite('owner_b', 'e1000000-0000-4000-8000-00000000000b', 'existing.cook@example.invalid', 'kitchen')::jsonb;
  update public.tenants set is_active = false where id = 'e1000000-0000-4000-8000-00000000000b';
  v := mi.step('existing', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')::text$q$, r->>'token'));
  update public.tenants set is_active = true where id = 'e1000000-0000-4000-8000-00000000000b';
  assert v = 'ERR:42501:tenant_suspended', 'accepted into a suspended restaurant: ' || v;
  assert not exists (select 1 from public.tenant_users where tenant_id = 'e1000000-0000-4000-8000-00000000000b' and user_id = mi.uid('existing')), 'membership';
  raise notice 'PASS V-11 a suspended restaurant gains no members through open invitations';
end $$;

-- V-12 at most 50 open invitations per restaurant.
do $$ declare v text; i int; b constant text := 'e1000000-0000-4000-8000-00000000000b'; begin
  for i in 1..49 loop
    v := mi.invite('owner_b', b, format('bulk%s@example.invalid', i), 'driver');
    assert v not like 'ERR:%', 'bulk ' || i || ' ' || v;
  end loop;
  v := mi.invite('owner_b', b, 'bulk50@example.invalid', 'driver');
  assert v = 'ERR:54000:invitation_limit', 'limit: ' || v;
  -- Two expire, two new ones fill the freed places; reviving an expired one must not exceed the cap.
  update public.tenant_invitations set expires_at = now() - interval '1 second', sent_at = sent_at - interval '2 minutes'
  where tenant_id = b::uuid and email in ('bulk1@example.invalid', 'bulk2@example.invalid');
  assert mi.invite('owner_b', b, 'bulk50@example.invalid', 'driver') not like 'ERR:%', 'bulk50 after expiry';
  assert mi.invite('owner_b', b, 'bulk51@example.invalid', 'driver') not like 'ERR:%', 'bulk51 after expiry';
  v := mi.step('service', format('select public.resend_tenant_invitation_v1(%L,%L,%L,%L)::text', mi.uid('owner_b'), b,
    (select id from public.tenant_invitations where tenant_id = b::uuid and email = 'bulk1@example.invalid'), 'admin_ui'));
  assert v = 'ERR:54000:invitation_limit', 'expired invitation resent past the cap: ' || v;
  v := mi.invite('owner_b', b, 'bulk2@example.invalid', 'driver');
  assert v = 'ERR:54000:invitation_limit', 'expired invitation renewed past the cap: ' || v;
  assert (select count(*) from public.tenant_invitations where tenant_id = b::uuid and status = 'pending' and expires_at > now()) = 50, 'open count';
  -- Renewing an invitation that is still open does not add one and stays possible at the cap.
  perform mi.age((select id from public.tenant_invitations where tenant_id = b::uuid and email = 'bulk3@example.invalid'));
  assert mi.invite('owner_b', b, 'bulk3@example.invalid', 'kitchen') not like 'ERR:%', 'open invitation renewed at the cap';
  raise notice 'PASS V-12 open invitations per restaurant are capped at 50, also when expired ones are revived';
end $$;
