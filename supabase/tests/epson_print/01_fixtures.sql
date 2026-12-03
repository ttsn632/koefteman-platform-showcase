-- Epson Server Direct Print fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, admin, staff and cashier; a Theke order, an online order and a cancelled online order, each with
-- one line. Tenant two: its own owner and one order. Nobody has a printer yet.
insert into public.tenants(id,name,slug,is_active) values
 ('e5000000-0000-4000-8000-000000000001','Print One','print-one',true),
 ('e5000000-0000-4000-8000-000000000002','Print Two','print-two',true);
insert into auth.users(id,email,created_at) values
 ('e5000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('e5000000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('e5000000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('e5000000-0000-4000-8001-000000000004','cashier-one@example.invalid',now()),
 ('e5000000-0000-4000-8001-000000000005','owner-two@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('e5000000-0000-4000-8000-000000000001','e5000000-0000-4000-8001-000000000001','owner'),
 ('e5000000-0000-4000-8000-000000000001','e5000000-0000-4000-8001-000000000002','admin'),
 ('e5000000-0000-4000-8000-000000000001','e5000000-0000-4000-8001-000000000003','staff'),
 ('e5000000-0000-4000-8000-000000000001','e5000000-0000-4000-8001-000000000004','cashier'),
 ('e5000000-0000-4000-8000-000000000002','e5000000-0000-4000-8001-000000000005','owner');

create schema ep;
grant usage on schema ep to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and keeps its effects; returns the
-- value or ERR:<sqlstate>.
create function ep.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
  reset role;
  return v;
end $$;
grant execute on function ep.run(text, uuid, text) to anon, authenticated, service_role;
create function ep.svc(p_sql text) returns text language sql as $$ select ep.run('service_role', null, p_sql) $$;
create function ep.member(p_user uuid, p_sql text) returns text language sql as $$ select ep.run('authenticated', p_user, p_sql) $$;
grant execute on function ep.svc(text), ep.member(uuid, text) to anon, authenticated, service_role;

-- An order of p_tenant on p_channel with one line.
create function ep.order(p_tenant uuid, p_channel text, p_status text default 'new') returns uuid language plpgsql as $$
declare v uuid; begin
  insert into public.orders(tenant_id,customer_name,payment_method,order_type,subtotal_cents,total_cents,channel,status,notes)
  values (p_tenant,'Gast','cash','pickup',750,750,p_channel::public.order_channel,p_status::public.order_status,'Ohne Zwiebeln') returning id into v;
  insert into public.order_items(tenant_id,order_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate,preparation_note)
  values (p_tenant,v,'Köfte Classic',750,1,'[{"id":"o1","name":"Knoblauch","price_delta_cents":0}]',750,7,'scharf');
  return v;
end $$;
create table ep.ids(name text primary key, id uuid not null);
insert into ep.ids values
 ('theke', ep.order('e5000000-0000-4000-8000-000000000001','counter')),
 ('online', ep.order('e5000000-0000-4000-8000-000000000001','online')),
 ('cancelled', ep.order('e5000000-0000-4000-8000-000000000001','online','cancelled')),
 ('foreign', ep.order('e5000000-0000-4000-8000-000000000002','counter'));
create function ep.id(p_name text) returns uuid language sql stable as $$ select id from ep.ids where name = p_name $$;
grant select on ep.ids to anon, authenticated, service_role;
grant execute on function ep.id(text) to anon, authenticated, service_role;
