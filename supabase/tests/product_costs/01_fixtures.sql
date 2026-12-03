-- Product variable costs fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, admin, staff, cashier, kitchen, driver; two products (one with a purchase price only, one with both
-- costs). Tenant two: an owner and a product with costs. Tenant three: suspended, an owner.
insert into public.tenants(id,name,slug,is_active,currency) values
 ('c0570000-0000-4000-8000-000000000001','Costs Test One','costs-test-one',true,'EUR'),
 ('c0570000-0000-4000-8000-000000000002','Costs Test Two','costs-test-two',true,'EUR'),
 ('c0570000-0000-4000-8000-000000000003','Costs Test Suspended','costs-test-suspended',false,'EUR');
insert into auth.users(id,email,created_at) values
 ('c0570000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('c0570000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('c0570000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('c0570000-0000-4000-8001-000000000004','cashier-one@example.invalid',now()),
 ('c0570000-0000-4000-8001-000000000005','kitchen-one@example.invalid',now()),
 ('c0570000-0000-4000-8001-000000000006','driver-one@example.invalid',now()),
 ('c0570000-0000-4000-8001-000000000011','owner-two@example.invalid',now()),
 ('c0570000-0000-4000-8001-000000000021','owner-suspended@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('c0570000-0000-4000-8000-000000000001','c0570000-0000-4000-8001-000000000001','owner'),
 ('c0570000-0000-4000-8000-000000000001','c0570000-0000-4000-8001-000000000002','admin'),
 ('c0570000-0000-4000-8000-000000000001','c0570000-0000-4000-8001-000000000003','staff'),
 ('c0570000-0000-4000-8000-000000000001','c0570000-0000-4000-8001-000000000004','cashier'),
 ('c0570000-0000-4000-8000-000000000001','c0570000-0000-4000-8001-000000000005','kitchen'),
 ('c0570000-0000-4000-8000-000000000001','c0570000-0000-4000-8001-000000000006','driver'),
 ('c0570000-0000-4000-8000-000000000002','c0570000-0000-4000-8001-000000000011','owner'),
 ('c0570000-0000-4000-8000-000000000003','c0570000-0000-4000-8001-000000000021','owner');
insert into public.products(id,tenant_id,name,slug,price_cents,selling_price_gross_cents,selling_price_net_cents,tax_rate,
  purchase_price_net_cents,food_cost_net_cents,packaging_cost_net_cents) values
 ('c0570000-0000-4000-8002-000000000001','c0570000-0000-4000-8000-000000000001','Softdrink','softdrink',250,250,210,19,70,null,null),
 ('c0570000-0000-4000-8002-000000000002','c0570000-0000-4000-8000-000000000001','Köfte im Brot','koefte-im-brot',750,750,701,7,null,220,20),
 ('c0570000-0000-4000-8002-000000000011','c0570000-0000-4000-8000-000000000002','Teller','teller',1290,1290,1206,7,null,380,45),
 ('c0570000-0000-4000-8002-000000000021','c0570000-0000-4000-8000-000000000003','Pommes','pommes',350,350,327,7,null,null,null);

create schema pc;
grant usage on schema pc to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and rolls its effects back unless
-- p_keep; returns the value or ERR:<sqlstate>.
create function pc.run(p_role text, p_user uuid, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    reset role;
    if not p_keep then raise exception using errcode = 'PC000', message = coalesce(v, '<null>'); end if;
  exception when sqlstate 'PC000' then v := sqlerrm;
  end;
  reset role;
  return v;
end $$;
grant execute on function pc.run(text, uuid, text, boolean) to anon, authenticated, service_role;
-- The user of a fixture: 'owner', 'admin', 'staff', 'cashier', 'kitchen', 'driver' (tenant one), 'owner2', 'suspended'.
create function pc.u(p_key text) returns uuid language sql immutable as $$
  select ('c0570000-0000-4000-8001-0000000000' || case p_key when 'owner' then '01' when 'admin' then '02' when 'staff' then '03'
    when 'cashier' then '04' when 'kitchen' then '05' when 'driver' then '06' when 'owner2' then '11' when 'suspended' then '21' end)::uuid $$;
create function pc.t(p_n int) returns uuid language sql immutable as $$ select ('c0570000-0000-4000-8000-00000000000' || p_n)::uuid $$;
create function pc.p(p_key text) returns uuid language sql immutable as $$ select ('c0570000-0000-4000-8002-0000000000' || p_key)::uuid $$;
-- set_product_costs_v1 as p_user (kept unless p_keep is false).
create function pc.costs(p_user uuid, p_tenant uuid, p_product uuid, p_costs text, p_keep boolean default true) returns text language sql as $$
  select pc.run('authenticated', p_user, format('select public.set_product_costs_v1(%L,%L,%L::jsonb,''admin_ui'')::text', p_tenant, p_product, p_costs), p_keep) $$;
create function pc.settings(p_user uuid, p_tenant uuid, p_settings text, p_keep boolean default true) returns text language sql as $$
  select pc.run('authenticated', p_user, format('select public.set_calculation_settings_v1(%L,%L::jsonb,''admin_ui'')::text', p_tenant, p_settings), p_keep) $$;
