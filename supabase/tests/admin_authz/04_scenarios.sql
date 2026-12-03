-- Multi-step scenarios whose steps keep their effects (aa.step). Each block raises on failure and
-- prints PASS on success. Runs after 03_report.sql, which rolls every single case back.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- P-01 [DEV-004 PAY-04] payment diversion: a kitchen account tries to rebind the payee, then a guest
-- pays online at A. The checkout claim still charges on A's own Stripe account.
do $$ declare v text; r jsonb; begin
  v := aa.step('kitchen_a', $q$update public.tenant_integrations set external_account_id='acct_aa_b' where tenant_id='a0a00000-0000-4000-8000-00000000000a' and provider='stripe'$q$);
  assert v = 'ERR:42501', 'P-01 kitchen rebind: ' || coalesce(v, '<null>');
  r := aa.step('anon', $q$select public.create_public_order_secure_v1('a0a00000-0000-4000-8000-00000000000a',
    '{"name":"Gast","email":"gast@example.invalid","phone":"+49 30 0"}'::jsonb,'pickup','stripe',null,null,
    '[{"product_id":"a0a00000-0000-4000-8000-0000000002a1","quantity":1}]'::jsonb)::text$q$)::jsonb;
  v := aa.step('service', format($q$select public.claim_checkout_attempt_v1(%L,'a0a00000-0000-4000-8000-00000000000a',%L,'stripe')->>'providerAccount'$q$,
    r->>'orderId', r->>'checkoutToken'));
  assert v = 'acct_aa_a', 'P-01 checkout charges on ' || coalesce(v, '<null>');
  raise notice 'PASS P-01 [PAY-04] a member cannot divert the next online payment; checkout charges A''s own account';
end $$;

-- P-02 the Worker path binds a verified account and leaves an audit trail; unchanged syncs add no rows.
do $$ declare v text; a public.tenant_admin_audit_events; n int; begin
  v := aa.step('service', $q$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000101','a0a00000-0000-4000-8000-00000000000a',
    'paypal','MERCHANT_AA_A3','connected','{"payments_receivable":true}','','admin_ui')->>'externalAccountId'$q$);
  assert v = 'MERCHANT_AA_A3', 'P-02 bind: ' || coalesce(v, '<null>');
  select * into a from public.tenant_admin_audit_events where tenant_id='a0a00000-0000-4000-8000-00000000000a' and target='paypal';
  assert a.action = 'integration.account_bound' and a.actor_user_id = 'a0a00000-0000-4000-8000-000000000101' and a.actor_role = 'owner'
     and a.source = 'admin_ui' and a.previous->>'external_account_id' = 'MERCHANT_AA_A' and a.next->>'external_account_id' = 'MERCHANT_AA_A3',
    'P-02 audit row ' || row_to_json(a)::text;
  v := aa.step('service', $q$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000101','a0a00000-0000-4000-8000-00000000000a',
    'paypal',null,'connected')->>'externalAccountId'$q$);
  assert v = 'MERCHANT_AA_A3', 'P-02 status sync kept the account: ' || coalesce(v, '<null>');
  select count(*) into n from public.tenant_admin_audit_events where tenant_id='a0a00000-0000-4000-8000-00000000000a' and target='paypal';
  assert n = 1, 'P-02 unchanged sync was audited: ' || n;
  v := aa.step('service', $q$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000102','a0a00000-0000-4000-8000-00000000000a',
    'paypal',null,'pending',null,null,'ai')->>'status'$q$);
  select * into a from public.tenant_admin_audit_events where tenant_id='a0a00000-0000-4000-8000-00000000000a' and target='paypal' and action='integration.status_changed';
  assert v = 'pending' and a.next->>'status' = 'pending' and a.source = 'ai' and a.actor_role = 'admin', 'P-02 status change audit ' || row_to_json(a)::text;
  raise notice 'PASS P-02 payee binding through the service path is audited (actor, role, channel, old and new account); unchanged syncs are not';
end $$;

-- P-03 [DEV-003 F-01] a missing integration row is created instead of silently matching 0 rows.
do $$ declare v text; begin
  v := aa.step('service', $q$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000111','a0a00000-0000-4000-8000-00000000000b',
    'paypal','MERCHANT_AA_B','pending')->>'externalAccountId'$q$);
  assert v = 'MERCHANT_AA_B', 'P-03 ' || coalesce(v, '<null>');
  assert (select external_account_id from public.tenant_integrations where tenant_id='a0a00000-0000-4000-8000-00000000000b' and provider='paypal') = 'MERCHANT_AA_B', 'P-03 row';
  raise notice 'PASS P-03 binding persists even when the tenant had no integration row yet';
end $$;

-- M-03..M-08 team management of existing members through the RPCs (admin UI, API and AI use the same calls).
do $$ declare v text; n int; a public.tenant_admin_audit_events;
  t constant text := 'a0a00000-0000-4000-8000-00000000000a';
  hire constant text := 'a0a00000-0000-4000-8000-000000000132'; begin
  insert into public.tenant_users(tenant_id, user_id, role) values (t::uuid, hire::uuid, 'staff');

  v := aa.step('admin_a', format($q$select public.set_tenant_member_role_v1(%L,%L,'owner')::text$q$, t, hire));
  assert v = 'ERR:42501', 'M-03 admin grants owner: ' || v;
  v := aa.step('admin_a', format($q$select public.set_tenant_member_role_v1(%L,'a0a00000-0000-4000-8000-000000000101','staff')::text$q$, t));
  assert v = 'ERR:42501', 'M-03 admin demotes owner: ' || v;
  v := aa.step('admin_a', format($q$select public.remove_tenant_member_v1(%L,'a0a00000-0000-4000-8000-000000000101')::text$q$, t));
  assert v = 'ERR:42501', 'M-03 admin removes owner: ' || v;
  v := aa.step('kitchen_a', format($q$select public.set_tenant_member_role_v1(%L,'a0a00000-0000-4000-8000-000000000104','owner')::text$q$, t));
  assert v = 'ERR:42501', 'M-03 kitchen promotes itself: ' || v;
  v := aa.step('owner_b', format($q$select public.remove_tenant_member_v1(%L,%L)::text$q$, t, hire));
  assert v = 'ERR:42501', 'M-03 foreign owner: ' || v;
  raise notice 'PASS M-03 only owners grant or change the owner role; kitchen and other tenants cannot manage A''s team';

  v := aa.step('owner_a', format($q$select public.set_tenant_member_role_v1(%L,%L,'kitchen','ai')->0->>'role'$q$, t, hire));
  assert v is not null and v not like 'ERR:%', 'M-04 role change: ' || coalesce(v, '<null>');
  assert (select role from public.tenant_users where tenant_id = t::uuid and user_id = hire::uuid) = 'kitchen', 'M-04 role not changed';
  select * into a from public.tenant_admin_audit_events where tenant_id = t::uuid and action = 'member.role_changed' and target = hire;
  assert a.previous->>'role' = 'staff' and a.next->>'role' = 'kitchen' and a.source = 'ai' and a.actor_role = 'owner', 'M-04 audit ' || row_to_json(a)::text;
  raise notice 'PASS M-04 owner changes a role (via the AI channel) and the old and new role are audited';

  v := aa.step('owner_a', format($q$select public.set_tenant_member_role_v1(%L,'a0a00000-0000-4000-8000-000000000101','admin')::text$q$, t));
  assert v = 'ERR:23514', 'M-05 last owner demoted: ' || v;
  v := aa.step('owner_a', format($q$select public.remove_tenant_member_v1(%L,'a0a00000-0000-4000-8000-000000000101')::text$q$, t));
  assert v = 'ERR:23514', 'M-05 last owner removed: ' || v;
  v := aa.step('owner_a', format($q$select public.set_tenant_member_role_v1(%L,'a0a00000-0000-4000-8000-000000000102','owner')::text$q$, t));
  assert v not like 'ERR:%', 'M-05 promote admin: ' || v;
  v := aa.step('owner_a', format($q$select public.set_tenant_member_role_v1(%L,'a0a00000-0000-4000-8000-000000000101','admin')::text$q$, t));
  assert v not like 'ERR:%', 'M-05 hand over ownership: ' || v;
  raise notice 'PASS M-05 a restaurant always keeps an owner; ownership can be handed over';

  v := aa.step('admin_a', format($q$select public.remove_tenant_member_v1(%L,%L,'api')::text$q$, t, hire));
  assert v not like 'ERR:%', 'M-06 remove: ' || v;
  assert not exists (select 1 from public.tenant_users where tenant_id = t::uuid and user_id = hire::uuid), 'M-06 still a member';
  select * into a from public.tenant_admin_audit_events where tenant_id = t::uuid and action = 'member.removed';
  assert a.previous->>'role' = 'kitchen' and a.next is null and a.actor_role = 'owner', 'M-06 audit ' || row_to_json(a)::text;
  raise notice 'PASS M-06 removing a member is audited';

  v := aa.step('admin_a', format($q$select public.set_tenant_member_role_v1(%L,'a0a00000-0000-4000-8000-000000000103','superadmin')::text$q$, t));
  assert v = 'ERR:22P02', 'M-07 unknown role: ' || v;
  v := aa.step('admin_a', format($q$select public.set_tenant_member_role_v1(%L,'a0a00000-0000-4000-8000-000000000103','admin','browser')::text$q$, t));
  assert v = 'ERR:22023', 'M-07 unknown source: ' || v;
  raise notice 'PASS M-07 unknown roles and channels are rejected';

  select count(*) into n from public.tenant_admin_audit_events where tenant_id = t::uuid and action like 'member.%';
  assert n = 4, 'M-08 audit rows: ' || n;
  v := aa.step('admin_a', format($q$select count(*) from public.tenant_admin_audit_events where tenant_id=%L$q$, t));
  assert v::int >= 4, 'M-08 owner reads audit: ' || v;
  v := aa.step('staff_a', format($q$select count(*) from public.tenant_admin_audit_events where tenant_id=%L$q$, t));
  assert v = '0', 'M-08 staff reads audit: ' || v;
  raise notice 'PASS M-08 every team change left exactly one audit row, readable by owners and admins only';
end $$;

-- M-09 a manager who demotes themselves keeps the change: the role and the audit row commit, the team list is empty.
do $$ declare v text; a public.tenant_admin_audit_events;
  t constant text := 'a0a00000-0000-4000-8000-00000000000a';
  self constant text := 'a0a00000-0000-4000-8000-000000000101'; begin
  v := aa.step('owner_a', format($q$select public.set_tenant_member_role_v1(%L,%L,'staff','admin_ui')::text$q$, t, self));
  assert v = '[]', 'M-09 self-demotion: ' || coalesce(v, '<null>');
  assert (select role from public.tenant_users where tenant_id = t::uuid and user_id = self::uuid) = 'staff', 'M-09 role not changed';
  select * into a from public.tenant_admin_audit_events where tenant_id = t::uuid and action = 'member.role_changed' and target = self
    and next->>'role' = 'staff';
  assert a.previous->>'role' = 'admin' and a.next->>'role' = 'staff' and a.actor_user_id = self::uuid and a.actor_role = 'admin',
    'M-09 audit ' || row_to_json(a)::text;
  v := aa.step('owner_a', format($q$select public.list_tenant_members_v1(%L)::text$q$, t));
  assert v = 'ERR:42501', 'M-09 demoted member still lists the team: ' || v;
  raise notice 'PASS M-09 a manager can demote themselves; the change is audited and they lose the team view';
end $$;
