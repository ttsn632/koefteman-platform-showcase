-- Admin authorization cases: one statement each, run by aa.try as a PostgREST caller and rolled back.
-- Expectations encode role model A (docs/security/ADMIN_AUTHORIZATION.md). {A}/{B}/{C} are tenant ids.
-- Ids in brackets name the audit finding a case closes; DEV-004 ids (PAY-, K-) match supabase/tests/dev004.
\set ON_ERROR_STOP on

-- Shorthands for "rows affected" statements.
create function aa.upd(p_table text, p_set text, p_where text) returns text language sql immutable as $$
  select format('with x as (update public.%s set %s where %s returning 1) select count(*) from x', p_table, p_set, p_where) $$;
create function aa.del(p_table text, p_where text) returns text language sql immutable as $$
  select format('with x as (delete from public.%s where %s returning 1) select count(*) from x', p_table, p_where) $$;
create function aa.ins(p_table text, p_values text) returns text language sql immutable as $$
  select format('with x as (insert into public.%s %s returning 1) select count(*) from x', p_table, p_values) $$;
create function aa.cnt(p_table text, p_where text) returns text language sql immutable as $$
  select format('select count(*) from public.%s where %s', p_table, p_where) $$;

-- ---------------------------------------------------------------------------------------------
-- Payee binding: tenant_integrations is server-managed (DEV-002 F-01, DEV-003 F-10, DEV-004 F-01).
-- ---------------------------------------------------------------------------------------------
select aa.add('I-01','owner_a',aa.upd('tenant_integrations',$$external_account_id='acct_aa_b',status='connected'$$,$$tenant_id='{A}' and provider='stripe'$$),'ERR:42501','[PAY-02] owner cannot point A''s Stripe payee at B''s account via REST');
select aa.add('I-02','kitchen_a',aa.upd('tenant_integrations',$$external_account_id='MERCHANT_EVIL'$$,$$tenant_id='{A}' and provider='paypal'$$),'ERR:42501','[PAY-03] kitchen cannot rewrite the PayPal payee');
select aa.add('I-03','driver_a',aa.upd('tenant_integrations',$$external_account_id=null$$,$$tenant_id='{A}'$$),'ERR:42501','[DEV-002 F-01] driver cannot clear the Stripe account to mint a new one');
select aa.add('I-04','owner_b',aa.upd('tenant_integrations',$$external_account_id='acct_aa_a'$$,$$tenant_id='{B}' and provider='stripe'$$),'ERR:42501','[PAY-05] B cannot bind A''s account via REST');
select aa.add('I-05','owner_a',aa.ins('tenant_integrations',$$(tenant_id,provider) values('{A}','hellocash')$$),'ERR:42501','[M-…-ins] members do not insert integrations');
select aa.add('I-06','owner_a',aa.del('tenant_integrations',$$tenant_id='{A}'$$),'ERR:42501','[M-…-del] members do not delete integrations');
select aa.add('I-07','owner_a',aa.cnt('tenant_integrations',$$tenant_id='{A}'$$),'2','owner reads A''s integrations');
select aa.add('I-08','admin_a',aa.cnt('tenant_integrations',$$tenant_id='{A}'$$),'2','admin reads A''s integrations');
select aa.add('I-09','staff_a',aa.cnt('tenant_integrations',$$tenant_id='{A}'$$),'0','staff does not see integrations');
select aa.add('I-10','kitchen_a',aa.cnt('tenant_integrations',$$tenant_id='{A}'$$),'0','kitchen does not see integrations');
select aa.add('I-11','owner_b',aa.cnt('tenant_integrations',$$tenant_id='{A}'$$),'0','another tenant does not see A''s integrations');
select aa.add('I-12','owner_a',$$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000101','{A}','paypal','MERCHANT_X','connected')::text$$,'ERR:42501','the integration write RPC is service-role only');
select aa.add('I-13','service',$$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000104','{A}','paypal','MERCHANT_X','connected')->>'status'$$,'ERR:42501','service write is refused when the acting user is kitchen');
select aa.add('I-14','service',$$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000111','{A}','stripe','acct_x','connected')->>'status'$$,'ERR:42501','service write is refused when the acting user belongs to another tenant');
select aa.add('I-15','service',$$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000101','{A}','stripe','acct_aa_b','connected')->>'status'$$,'ERR:23505','[PAY-05] one provider account cannot pay out to two restaurants');
select aa.add('I-16','service',$$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000121','{C}','stripe','acct_c','pending')->>'status'$$,'ERR:42501','[F-07] a suspended restaurant cannot bind a payee');
select aa.add('I-17','service',$$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000101','{A}','stripe',null,'pending',null,null,'browser')->>'status'$$,'ERR:22023','unknown source is rejected');
select aa.add('I-18','service',$$select public.save_tenant_integration_v1('a0a00000-0000-4000-8000-000000000102','{A}','paypal','MERCHANT_AA_A2','connected',null,null,'admin_ui')->>'externalAccountId'$$,'MERCHANT_AA_A2','admin binds a verified PayPal merchant through the Worker path');

-- ---------------------------------------------------------------------------------------------
-- Role model inside a tenant (DEV-004 F-05).
-- ---------------------------------------------------------------------------------------------
-- Catalog: owner/admin manage, staff toggles availability only, kitchen/driver read.
select aa.add('R-01','kitchen_a',aa.upd('products','price_cents=1,selling_price_gross_cents=1',$$tenant_id='{A}'$$),'0','[K-04] kitchen cannot change catalog prices');
select aa.add('R-02','staff_a',aa.upd('products','price_cents=1',$$tenant_id='{A}'$$),'ERR:42501','staff cannot change catalog prices');
select aa.add('R-03','staff_a',aa.upd('products','is_available=false',$$tenant_id='{A}'$$),'1','staff marks a product sold out');
select aa.add('R-04','staff_a',aa.upd('product_option_group_items','is_active=false',$$tenant_id='{A}'$$),'1','staff marks an option sold out');
select aa.add('R-05','staff_a',aa.upd('product_option_group_items','price_delta_cents=0',$$tenant_id='{A}'$$),'ERR:42501','staff cannot change option prices');
select aa.add('R-06','staff_a',aa.ins('products',$$(tenant_id,name,slug,price_cents) values('{A}','x','x-staff',1)$$),'ERR:42501','staff cannot add products');
select aa.add('R-07','staff_a',aa.del('products',$$tenant_id='{A}'$$),'0','staff cannot delete products');
select aa.add('R-08','staff_a',aa.upd('categories','name=''x''',$$tenant_id='{A}'$$),'0','staff cannot edit categories');
select aa.add('R-09','owner_a',aa.upd('products','price_cents=1200',$$tenant_id='{A}'$$),'1','owner changes prices');
select aa.add('R-10','admin_a',aa.ins('categories',$$(tenant_id,name,slug) values('{A}','Neu','neu')$$),'1','admin adds a category');
select aa.add('R-11','kitchen_a',aa.cnt('products',$$tenant_id='{A}'$$),'1','kitchen reads the catalog');
select aa.add('R-12','driver_a',aa.upd('product_option_groups','name=''x''',$$tenant_id='{A}'$$),'0','driver cannot edit option groups');
-- Settings.
select aa.add('R-13','kitchen_a',aa.upd('tenant_email_settings',$$primary_email='attacker@example.invalid'$$,$$tenant_id='{A}'$$),'ERR:42501','[K-05] kitchen cannot redirect the restaurant e-mail');
select aa.add('R-14','staff_a',aa.upd('tenant_email_settings',$$primary_email='attacker@example.invalid'$$,$$tenant_id='{A}'$$),'ERR:42501','staff cannot redirect the restaurant e-mail');
select aa.add('R-15','staff_a',aa.cnt('tenant_email_settings',$$tenant_id='{A}'$$),'0','staff does not read e-mail settings');
select aa.add('R-16','owner_a',$$select public.set_tenant_notification_settings_v1('{A}','{"restaurantEmail":"neu@restaurant-a.example.invalid"}','admin_ui')->>'restaurantEmail'$$,'neu@restaurant-a.example.invalid','owner changes the restaurant e-mail through the audited settings RPC');
select aa.add('R-16b','owner_a',aa.upd('tenant_email_settings',$$primary_email='neu@restaurant-a.example.invalid'$$,$$tenant_id='{A}'$$),'ERR:42501','e-mail settings are not written through REST, not even by the owner');
select aa.add('R-16c','kitchen_a',$$select public.set_tenant_notification_settings_v1('{A}','{"restaurantEmail":"attacker@example.invalid"}','api')::text$$,'ERR:42501','[K-05] kitchen cannot redirect the restaurant e-mail through the RPC');
select aa.add('R-16d','owner_a',aa.cnt('tenant_email_settings',$$tenant_id='{A}'$$),'1','owner reads the e-mail settings');
select aa.add('R-17','staff_a',aa.upd('tenant_opening_hours','is_closed=true',$$tenant_id='{A}'$$),'0','staff cannot change opening hours');
select aa.add('R-18','admin_a',aa.upd('tenant_opening_hours','is_closed=true',$$tenant_id='{A}' and weekday=1$$),'1','admin changes opening hours');
select aa.add('R-19','kitchen_a',aa.del('tenant_delivery_zones',$$tenant_id='{A}'$$),'ERR:42501','kitchen cannot delete delivery zones');
select aa.add('R-20','staff_a',aa.upd('tenant_delivery_settings','is_enabled=false',$$tenant_id='{A}'$$),'ERR:42501','staff cannot switch delivery off');
select aa.add('R-21','driver_a',aa.cnt('tenant_delivery_zone_postal_codes',$$tenant_id='{A}'$$),'1','driver reads delivery postal codes');
-- Tenant profile (DEV-004 K-14): owner/admin edit profile columns; slug, domain and suspension stay platform-managed.
select aa.add('R-22','owner_a',aa.upd('tenants',$$name='AA Neu',phone='+49 30 1',timezone='Europe/Berlin'$$,$$id='{A}'$$),'1','[K-14] owner saves the restaurant profile');
select aa.add('R-23','staff_a',aa.upd('tenants',$$name='x'$$,$$id='{A}'$$),'0','staff cannot edit the restaurant profile');
select aa.add('R-24','owner_a',aa.upd('tenants','is_active=false',$$id='{A}'$$),'ERR:42501','owner cannot change suspension');
select aa.add('R-25','owner_a',aa.upd('tenants',$$slug='taken'$$,$$id='{A}'$$),'ERR:42501','owner cannot change the slug');
select aa.add('R-26','owner_b',aa.upd('tenants',$$name='x'$$,$$id='{A}'$$),'0','another tenant cannot edit A''s profile');

-- Orders: kitchen reads all of A and sets status/ETA; driver sees and moves delivery orders only.
select aa.add('O-01','kitchen_a',aa.cnt('orders',$$tenant_id='{A}'$$),'3','kitchen reads own-tenant orders');
select aa.add('O-02','driver_a',aa.cnt('orders',$$tenant_id='{A}'$$),'1','driver reads delivery orders only');
select aa.add('O-03','driver_a',aa.cnt('order_items',$$tenant_id='{A}'$$),'1','driver reads items of delivery orders only');
select aa.add('O-04','staff_a',aa.cnt('orders',$$tenant_id='{A}'$$),'3','staff reads orders');
select aa.add('O-05','kitchen_a',aa.del('orders',$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'0','[K-03] kitchen cannot delete an order');
select aa.add('O-06','staff_a',aa.del('orders',$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'0','staff cannot delete an order');
select aa.add('O-07','admin_a',aa.del('orders',$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'1','admin deletes an order');
select aa.add('O-08','owner_a',aa.upd('orders','total_cents=1',$$id='a4a30000-0000-4000-8000-0000000004a3' and payment_status='pending'$$),'ERR:42501','[PAY-09] nobody rewrites the total of an unpaid online order');
select aa.add('O-09','staff_a',aa.upd('orders','discount_cents=500',$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'ERR:42501','staff cannot discount an order after it was placed');
select aa.add('O-10','kitchen_a',aa.upd('orders',$$status='confirmed',updated_at=now()$$,$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'1','[K-01] kitchen advances the status');
select aa.add('O-11','kitchen_a',aa.upd('orders',$$status='in_preparation',estimated_ready_at=now()+interval '20 minutes',updated_at=now()$$,$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'1','kitchen sets the ETA');
select aa.add('O-12','kitchen_a',aa.upd('orders',$$notes='x'$$,$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'ERR:42501','kitchen cannot edit other order fields');
select aa.add('O-13','kitchen_a',aa.upd('orders',$$payment_status='paid'$$,$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'ERR:42501','kitchen cannot confirm payments');
select aa.add('O-14','staff_a',aa.upd('orders',$$payment_status='paid',updated_at=now()$$,$$id='a4a10000-0000-4000-8000-0000000004a1' and payment_method='cash'$$),'1','staff confirms a cash payment');
select aa.add('O-15','driver_a',aa.upd('orders',$$status='picked_up',updated_at=now()$$,$$id='a4a20000-0000-4000-8000-0000000004a2'$$),'1','driver picks up a ready delivery');
select aa.add('O-16','driver_a',aa.upd('orders',$$status='delivered'$$,$$id='a4a20000-0000-4000-8000-0000000004a2'$$),'ERR:42501','driver cannot skip from ready to delivered');
select aa.add('O-17','driver_a',aa.upd('orders',$$status='cancelled'$$,$$id='a4a20000-0000-4000-8000-0000000004a2'$$),'ERR:42501','driver cannot cancel');
select aa.add('O-18','driver_a',aa.upd('orders',$$customer_phone='0'$$,$$id='a4a20000-0000-4000-8000-0000000004a2'$$),'ERR:42501','driver cannot edit order fields');
select aa.add('O-19','driver_a',aa.upd('orders',$$status='picked_up'$$,$$id='a4a10000-0000-4000-8000-0000000004a1'$$),'0','driver cannot touch pickup orders');
select aa.add('O-20','kitchen_a',aa.ins('orders',$$(tenant_id,customer_name,payment_method) values('{A}','x','cash')$$),'ERR:42501','kitchen cannot create orders');
select aa.add('O-21','staff_a',aa.ins('orders',$$(tenant_id,customer_name,payment_method) values('{A}','Telefon','cash')$$),'1','staff records a phone order');
select aa.add('O-22','staff_a',aa.upd('order_items','quantity=9',$$tenant_id='{A}'$$),'0','staff cannot edit order items');
select aa.add('O-23','owner_b',aa.cnt('orders',$$tenant_id='{A}'$$),'0','another tenant does not see A''s orders');
-- Customers, payments, usage.
select aa.add('C-01','staff_a',aa.cnt('customers',$$tenant_id='{A}'$$),'1','staff reads customers');
select aa.add('C-02','staff_a',aa.upd('customers',$$name='x'$$,$$tenant_id='{A}'$$),'0','staff cannot edit customers');
select aa.add('C-03','kitchen_a',aa.cnt('customers',$$tenant_id='{A}'$$),'0','kitchen does not read the customer base');
select aa.add('C-04','driver_a',aa.cnt('customer_addresses',$$tenant_id='{A}'$$),'0','driver does not read the address book');
select aa.add('C-05','owner_a',aa.upd('customers',$$phone='+49 30 2'$$,$$tenant_id='{A}'$$),'1','owner edits customers');
select aa.add('C-06','staff_a',aa.cnt('payments',$$tenant_id='{A}'$$),'1','staff reads payments');
select aa.add('C-07','kitchen_a',aa.cnt('payments',$$tenant_id='{A}'$$),'0','kitchen does not read payments');
select aa.add('C-08','staff_a',aa.ins('payments',$$(tenant_id,order_id,provider,amount_cents) values('{A}','a4a10000-0000-4000-8000-0000000004a1','cash',1)$$),'ERR:42501','staff cannot write payment rows');
select aa.add('C-09','staff_a',aa.cnt('tenant_usage_events',$$tenant_id='{A}'$$),'0','usage (billing) data is owner/admin only');
select aa.add('C-10','owner_a',$$select (count(*)>0)::text from public.tenant_usage_events where tenant_id='{A}'$$,'true','owner reads usage data');
-- Team and audit tables are written through the RPCs only.
select aa.add('T-01','kitchen_a',aa.cnt('tenant_users',$$tenant_id='{A}'$$),'1','kitchen sees only its own membership');
select aa.add('T-02','admin_a',aa.cnt('tenant_users',$$tenant_id='{A}'$$),'5','admin sees the team');
select aa.add('T-03','owner_a',aa.ins('tenant_users',$$(tenant_id,user_id,role) values('{A}','a0a00000-0000-4000-8000-000000000132','staff')$$),'ERR:42501','[K-11] membership is not written via REST');
select aa.add('T-04','kitchen_a',aa.upd('tenant_users',$$role='owner'$$,$$user_id=auth.uid()$$),'0','[K-07] kitchen cannot promote itself');
select aa.add('T-05','owner_a',aa.ins('tenant_admin_audit_events',$$(tenant_id,source,action,target) values('{A}','api','x','x')$$),'ERR:42501','audit rows cannot be forged');
select aa.add('T-06','staff_a',aa.cnt('tenant_admin_audit_events',$$tenant_id='{A}'$$),'0','staff does not read the admin audit trail');
select aa.add('T-07','kitchen_a',$$select public.list_tenant_members_v1('{A}')::text$$,'ERR:42501','kitchen cannot list the team');
select aa.add('T-08','anon',$$select public.get_tenant_access_v1('{A}')::text$$,'ERR:42501','anon cannot call the access RPC');
select aa.add('T-09','staff_a',$$select public.get_tenant_access_v1('{A}')->>'role'$$,'staff','access RPC reports the caller''s role');
select aa.add('T-10','outsider',$$select coalesce(public.get_tenant_access_v1('{A}')->>'role','none')$$,'none','access RPC reports no role for non-members');

-- ---------------------------------------------------------------------------------------------
-- Suspended tenant C: read-only for every role (DEV-004 F-07; replaces the "no access" draft of K-13).
-- ---------------------------------------------------------------------------------------------
select aa.add('S-01','staff_c',aa.cnt('orders',$$tenant_id='{C}'$$),'1','[K-13] staff of a suspended tenant still reads orders');
select aa.add('S-02','staff_c',aa.upd('orders',$$status='confirmed'$$,$$tenant_id='{C}'$$),'0','[K-13] staff of a suspended tenant cannot change orders');
select aa.add('S-03','owner_c',aa.upd('products','price_cents=1',$$tenant_id='{C}'$$),'0','owner of a suspended tenant cannot change prices');
select aa.add('S-04','owner_c',aa.ins('categories',$$(tenant_id,name,slug) values('{C}','x','x')$$),'ERR:42501','owner of a suspended tenant cannot add categories');
select aa.add('S-05','owner_c',aa.upd('tenants',$$name='x'$$,$$id='{C}'$$),'0','owner of a suspended tenant cannot edit the profile');
select aa.add('S-06','owner_c',aa.del('orders',$$tenant_id='{C}'$$),'0','owner of a suspended tenant cannot delete orders');
select aa.add('S-07','owner_c',$$select jsonb_array_length(public.list_tenant_members_v1('{C}'))::text$$,'2','owner of a suspended tenant still sees the team');
select aa.add('S-08','owner_c',$$select public.set_tenant_member_role_v1('{C}','a0a00000-0000-4000-8000-000000000122','admin')::text$$,'ERR:42501','owner of a suspended tenant cannot change roles');
select aa.add('S-09','owner_c',$$select public.get_tenant_access_v1('{C}')->>'tenantActive'$$,'false','access RPC reports the suspension');
select aa.add('S-10','staff_c',$$select public.set_order_acceptance_v1('{C}','paused',now()+interval '1 hour')->>'state'$$,'ERR:42501','staff of a suspended tenant cannot pause or reopen ordering');
select aa.add('S-11','owner_c',$$select public.set_order_acceptance_v1('{C}','open')->>'state'$$,'ERR:42501','owner of a suspended tenant cannot change order acceptance');
select aa.add('S-12','staff_c',$$select public.acknowledge_payment_alert_v1('a4c10000-0000-4000-8000-0000000004c1','refund')::text$$,'false','staff of a suspended tenant cannot decide a payment alert');
select aa.add('S-13','staff_a',$$select public.set_order_acceptance_v1('{A}','paused',now()+interval '1 hour')->>'state'$$,'paused','staff of an active tenant still pauses ordering');
select aa.add('S-14','staff_a',$$select public.acknowledge_payment_alert_v1('a4a30000-0000-4000-8000-0000000004a3','refund')::text$$,'true','staff of an active tenant still decides a payment alert');
select aa.add('S-15','owner_c',$$select public.set_tenant_notification_settings_v1('{C}','{"restaurantEmail":"neu@restaurant-c.example.invalid"}','admin_ui')::text$$,'ERR:42501','owner of a suspended tenant cannot change e-mail settings');
select aa.add('S-16','owner_c',$$select (public.get_tenant_notification_settings_v1('{C}')->>'tenantName')$$,'AA Restaurant C','owner of a suspended tenant still reads e-mail settings');
select aa.add('S-17','staff_c',$$select public.retry_order_notification_v1('{C}',gen_random_uuid(),'admin_ui')::text$$,'ERR:42501','staff of a suspended tenant cannot resend notifications');
select aa.add('S-18','owner_c',$$select public.set_kitchen_alert_settings_v1('{C}','{"soundEnabled":false}','admin_ui')::text$$,'ERR:42501','owner of a suspended tenant cannot change the kitchen alert defaults');
select aa.add('S-19','staff_c',$$select public.set_kitchen_alert_device_settings_v1('{C}',gen_random_uuid(),'{"label":"Tablet"}','admin_ui')::text$$,'ERR:42501','staff of a suspended tenant cannot add an alert device');
select aa.add('S-20','owner_c',$$select public.remove_kitchen_alert_device_v1('{C}',gen_random_uuid(),'admin_ui')::text$$,'ERR:42501','owner of a suspended tenant cannot remove an alert device');
select aa.add('S-21','staff_c',$$select public.get_kitchen_alert_settings_v1('{C}')->'tenant'->>'soundEnabled'$$,'true','staff of a suspended tenant still reads the kitchen alert settings');
select aa.add('S-22','owner_a',$$select public.set_kitchen_alert_settings_v1('{A}','{"soundEnabled":false}','admin_ui')->'tenant'->>'soundEnabled'$$,'false','owner of an active tenant still changes the kitchen alert defaults');

-- ---------------------------------------------------------------------------------------------
-- Catalog: grants and policy shape.
-- ---------------------------------------------------------------------------------------------
select aa.add('G-01','postgres',$$select coalesce(string_agg(p, ',' order by p), 'ok') from unnest(array[
  'public.save_tenant_integration_v1(uuid,uuid,text,text,text,jsonb,text,text)','public.tenant_manager_role(uuid,uuid,text)',
  'public.tenant_member_change_check(uuid,uuid,public.user_role,text)','public.tenant_member_audit(uuid,public.user_role,text,text,uuid,public.user_role,public.user_role)',
  'public.guard_order_role_update()','public.guard_staff_catalog_update()']) p
  where has_function_privilege('anon', p, 'execute') or has_function_privilege('authenticated', p, 'execute')$$,'ok','internal and service-only functions are not callable by API roles');
select aa.add('G-02','postgres',$$select coalesce(string_agg(p, ',' order by p), 'ok') from unnest(array[
  'public.get_tenant_access_v1(uuid)','public.list_tenant_members_v1(uuid)',
  'public.set_tenant_member_role_v1(uuid,uuid,public.user_role,text)','public.remove_tenant_member_v1(uuid,uuid,text)']) p
  where has_function_privilege('anon', p, 'execute') or not has_function_privilege('authenticated', p, 'execute')$$,'ok','team RPCs: authenticated only');
-- Every member write policy goes through can_write_tenant (role + active tenant). The two exceptions are
-- the customers' own profile and address policies, which are bound to auth_user_id, not to a role.
select aa.add('G-03','postgres',$$select coalesce(string_agg(tablename||'.'||policyname, ',' order by 1), 'ok') from pg_policies
  where schemaname='public' and cmd<>'SELECT' and coalesce(qual,'')||coalesce(with_check,'') not like '%can_write_tenant%'
    and policyname not in ('customers_self_update','customer_addresses_self_access')$$,'ok','no write policy bypasses the role model or the suspension check');
select aa.add('G-04','postgres',$$select coalesce(string_agg(privilege_type, ',' order by 1), 'ok') from information_schema.role_table_grants
  where table_schema='public' and table_name='tenant_integrations' and grantee='authenticated' and privilege_type<>'SELECT'
    and privilege_type not in ('REFERENCES','TRIGGER')$$,'ok','authenticated holds no write grant on tenant_integrations');
