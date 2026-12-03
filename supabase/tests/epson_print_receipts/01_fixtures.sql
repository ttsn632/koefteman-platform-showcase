-- Epson receipt fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, staff, cashier, kitchen and driver; a Theke order, an online pickup order, an online delivery
-- order and a cancelled online order, each with one line, and one printer (not yet assigned). Tenant two: its own owner
-- and one order.
insert into public.tenants(id,name,slug,is_active) values
 ('e6000000-0000-4000-8000-000000000001','Receipts One','receipts-one',true),
 ('e6000000-0000-4000-8000-000000000002','Receipts Two','receipts-two',true);
insert into auth.users(id,email,created_at) values
 ('e6000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('e6000000-0000-4000-8001-000000000002','staff-one@example.invalid',now()),
 ('e6000000-0000-4000-8001-000000000003','cashier-one@example.invalid',now()),
 ('e6000000-0000-4000-8001-000000000004','kitchen-one@example.invalid',now()),
 ('e6000000-0000-4000-8001-000000000005','driver-one@example.invalid',now()),
 ('e6000000-0000-4000-8001-000000000006','owner-two@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('e6000000-0000-4000-8000-000000000001','e6000000-0000-4000-8001-000000000001','owner'),
 ('e6000000-0000-4000-8000-000000000001','e6000000-0000-4000-8001-000000000002','staff'),
 ('e6000000-0000-4000-8000-000000000001','e6000000-0000-4000-8001-000000000003','cashier'),
 ('e6000000-0000-4000-8000-000000000001','e6000000-0000-4000-8001-000000000004','kitchen'),
 ('e6000000-0000-4000-8000-000000000001','e6000000-0000-4000-8001-000000000005','driver'),
 ('e6000000-0000-4000-8000-000000000002','e6000000-0000-4000-8001-000000000006','owner');

create schema er;
grant usage on schema er to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and keeps its effects; returns the
-- value or ERR:<sqlstate>.
create function er.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
  reset role;
  return v;
end $$;
grant execute on function er.run(text, uuid, text) to anon, authenticated, service_role;
create function er.svc(p_sql text) returns text language sql as $$ select er.run('service_role', null, p_sql) $$;
create function er.member(p_user uuid, p_sql text) returns text language sql as $$ select er.run('authenticated', p_user, p_sql) $$;
grant execute on function er.svc(text), er.member(uuid, text) to anon, authenticated, service_role;

-- An order of p_tenant on p_channel with one line.
create function er.order(p_tenant uuid, p_channel text, p_type text default 'pickup', p_status text default 'new') returns uuid language plpgsql as $$
declare v uuid; begin
  insert into public.orders(tenant_id,customer_name,payment_method,order_type,subtotal_cents,total_cents,channel,status)
  values (p_tenant,'Gast','cash',p_type,750,750,p_channel::public.order_channel,p_status::public.order_status) returning id into v;
  insert into public.order_items(tenant_id,order_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate)
  values (p_tenant,v,'Köfte Classic',750,1,'[]',750,7);
  return v;
end $$;
create table er.ids(name text primary key, id uuid not null);
insert into er.ids values
 ('theke', er.order('e6000000-0000-4000-8000-000000000001','counter')),
 ('online', er.order('e6000000-0000-4000-8000-000000000001','online')),
 ('delivery', er.order('e6000000-0000-4000-8000-000000000001','online','delivery')),
 ('cancelled', er.order('e6000000-0000-4000-8000-000000000001','online','pickup','cancelled')),
 ('foreign', er.order('e6000000-0000-4000-8000-000000000002','counter'));
create function er.id(p_name text) returns uuid language sql stable as $$ select id from er.ids where name = p_name $$;
grant select on er.ids to anon, authenticated, service_role;
grant execute on function er.id(text) to anon, authenticated, service_role;
