-- Order receipt fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, admin, staff, driver and kitchen, HelloCash connected (receipts still off), a menu with its
-- components, a reward product and article links. Tenant two: its own owner, no HelloCash.
insert into public.tenants(id,name,slug,is_active) values
 ('ce000000-0000-4000-8000-000000000001','Receipts One','rc-one',true),
 ('ce000000-0000-4000-8000-000000000002','Receipts Two','rc-two',true);
insert into auth.users(id,email,created_at) values
 ('ce000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('ce000000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('ce000000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('ce000000-0000-4000-8001-000000000004','driver-one@example.invalid',now()),
 ('ce000000-0000-4000-8001-000000000005','kitchen-one@example.invalid',now()),
 ('ce000000-0000-4000-8001-000000000006','owner-two@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('ce000000-0000-4000-8000-000000000001','ce000000-0000-4000-8001-000000000001','owner'),
 ('ce000000-0000-4000-8000-000000000001','ce000000-0000-4000-8001-000000000002','admin'),
 ('ce000000-0000-4000-8000-000000000001','ce000000-0000-4000-8001-000000000003','staff'),
 ('ce000000-0000-4000-8000-000000000001','ce000000-0000-4000-8001-000000000004','driver'),
 ('ce000000-0000-4000-8000-000000000001','ce000000-0000-4000-8001-000000000005','kitchen'),
 ('ce000000-0000-4000-8000-000000000002','ce000000-0000-4000-8001-000000000006','owner');
insert into public.products(id,tenant_id,name,slug,price_cents,selling_price_gross_cents,tax_rate) values
 ('ce000000-0000-4000-8003-000000000001','ce000000-0000-4000-8000-000000000001','Köfte Menü','koefte-menue',1150,1150,7),
 ('ce000000-0000-4000-8003-000000000002','ce000000-0000-4000-8000-000000000001','Köfte Classic','koefte-classic',750,750,7),
 ('ce000000-0000-4000-8003-000000000003','ce000000-0000-4000-8000-000000000001','Cola','cola',250,250,19);
insert into public.product_bundles(tenant_id,product_id) values ('ce000000-0000-4000-8000-000000000001','ce000000-0000-4000-8003-000000000001');
-- HelloCash connected directly (the connection RPCs have their own suite); receipts off, test mode on.
insert into public.tenant_integrations(tenant_id,provider,external_account_id,status,configuration) values
 ('ce000000-0000-4000-8000-000000000001','hellocash','4711','connected','{"test_mode":true,"company_name":"Köfteman GmbH"}');
insert into public.product_external_mappings(tenant_id,product_id,provider,external_id,sync_status) values
 ('ce000000-0000-4000-8000-000000000001','ce000000-0000-4000-8003-000000000001','hellocash','301','synced'),
 ('ce000000-0000-4000-8000-000000000001','ce000000-0000-4000-8003-000000000003','hellocash','202','synced');

create schema rc;
grant usage on schema rc to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and keeps its effects; returns the
-- value or ERR:<sqlstate>.
create function rc.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
  reset role;
  return v;
end $$;
grant execute on function rc.run(text, uuid, text) to anon, authenticated, service_role;
create function rc.svc(p_sql text) returns text language sql as $$ select rc.run('service_role', null, p_sql) $$;
create function rc.member(p_user uuid, p_sql text) returns text language sql as $$ select rc.run('authenticated', p_user, p_sql) $$;
grant execute on function rc.svc(text), rc.member(uuid, text) to anon, authenticated, service_role;

-- A new order of tenant one (status new, payment pending) with one line, as the order RPC writes it.
create function rc.order(p_method text, p_type text default 'pickup', p_total integer default 1000) returns uuid language plpgsql as $$
declare v uuid; begin
  insert into public.orders(tenant_id,customer_name,customer_email,payment_method,order_type,subtotal_cents,total_cents,delivery_address)
  values ('ce000000-0000-4000-8000-000000000001','Gast','gast@example.invalid',p_method::public.payment_method,p_type,p_total,p_total,
    case when p_type='delivery' then '{"address_line1":"Teststraße 1","postal_code":"10115","city":"Berlin"}'::jsonb end) returning id into v;
  insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate)
  values ('ce000000-0000-4000-8000-000000000001',v,'ce000000-0000-4000-8003-000000000002','Köfte Classic',p_total,1,'[]',p_total,7);
  return v;
end $$;
-- Receipts of an order as 'kind:status' (sale first).
create function rc.receipts(p_order uuid) returns text language sql as $$
  select coalesce(string_agg(kind||':'||status, ',' order by kind desc), '') from public.order_receipts where order_id = p_order $$;
-- Jobs of an order as 'kind:status', ordered by kind and status (a check runs in one transaction, so created_at
-- does not order them).
create function rc.jobs(p_order uuid) returns text language sql as $$
  select coalesce(string_agg(kind||':'||status, ',' order by kind, status), '') from public.integration_jobs where subject_id = p_order $$;
create function rc.receipts_on(p_test boolean default true) returns void language sql as $$
  update public.tenant_integrations set configuration = configuration || jsonb_build_object('receipts_enabled', true, 'test_mode', p_test)
  where tenant_id = 'ce000000-0000-4000-8000-000000000001' and provider = 'hellocash' $$;
-- The operator's platform gate (off by default).
create function rc.gate(p_gate text) returns void language plpgsql as $$
begin
  assert rc.svc(format('select public.set_platform_receipt_gate_v1(%L,''sql'',''operator'')', p_gate)) = p_gate, 'gate not set';
end $$;
