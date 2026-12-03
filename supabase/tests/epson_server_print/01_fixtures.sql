-- Epson server print fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, staff and kitchen, HelloCash connected (receipts off, test mode), one printer (not yet assigned).
insert into public.tenants(id,name,slug,is_active) values
 ('e7000000-0000-4000-8000-000000000001','Server Print One','server-print-one',true);
insert into auth.users(id,email,created_at) values
 ('e7000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('e7000000-0000-4000-8001-000000000002','staff-one@example.invalid',now()),
 ('e7000000-0000-4000-8001-000000000003','kitchen-one@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('e7000000-0000-4000-8000-000000000001','e7000000-0000-4000-8001-000000000001','owner'),
 ('e7000000-0000-4000-8000-000000000001','e7000000-0000-4000-8001-000000000002','staff'),
 ('e7000000-0000-4000-8000-000000000001','e7000000-0000-4000-8001-000000000003','kitchen');
insert into public.tenant_integrations(tenant_id,provider,external_account_id,status,configuration) values
 ('e7000000-0000-4000-8000-000000000001','hellocash','4711','connected','{"test_mode":true,"company_name":"Köfteman GmbH"}');

create schema es;
grant usage on schema es to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and keeps its effects; returns the
-- value or ERR:<sqlstate>.
create function es.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
  reset role;
  return v;
end $$;
grant execute on function es.run(text, uuid, text) to anon, authenticated, service_role;
create function es.svc(p_sql text) returns text language sql as $$ select es.run('service_role', null, p_sql) $$;
create function es.member(p_user uuid, p_sql text) returns text language sql as $$ select es.run('authenticated', p_user, p_sql) $$;
grant execute on function es.svc(text), es.member(uuid, text) to anon, authenticated, service_role;

-- A new order of tenant one on p_channel (status new, payment pending) with one line, as the order RPCs write it:
-- the order first, its line after it.
create function es.order(p_method text, p_channel text default 'online', p_type text default 'pickup') returns uuid language plpgsql as $$
declare v uuid; begin
  insert into public.orders(tenant_id,customer_name,customer_email,payment_method,order_type,subtotal_cents,total_cents,channel)
  values ('e7000000-0000-4000-8000-000000000001','Gast','gast@example.invalid',p_method::public.payment_method,p_type,750,750,
    p_channel::public.order_channel) returning id into v;
  insert into public.order_items(tenant_id,order_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate)
  values ('e7000000-0000-4000-8000-000000000001',v,'Köfte Classic',750,1,'[]',750,7);
  return v;
end $$;
-- Print jobs of an order as 'receipt_type:status' (ordered by type and status).
create function es.jobs(p_order uuid) returns text language sql as $$
  select coalesce(string_agg(receipt_type||':'||status, ',' order by receipt_type, status), '') from public.print_jobs where order_id = p_order $$;
-- HelloCash receipts on in test mode, and the operator's platform gate (off by default).
create function es.receipts(p_on boolean) returns void language plpgsql as $$
begin
  update public.tenant_integrations set configuration = configuration || jsonb_build_object('receipts_enabled', p_on)
  where tenant_id = 'e7000000-0000-4000-8000-000000000001' and provider = 'hellocash';
  assert es.svc(format('select public.set_platform_receipt_gate_v1(%L,''sql'',''operator'')', case when p_on then 'test' else 'off' end))
    = case when p_on then 'test' else 'off' end, 'gate not set';
end $$;
-- The order's HelloCash sale is booked (the receipt runner records it).
create function es.book(p_order uuid, p_invoice text) returns void language plpgsql as $$
begin
  assert es.svc(format('select public.record_order_receipt_v1(%L,''{pending,parked,sending,unknown}'',''issued'',%L)::text',
    (select id from public.order_receipts where order_id = p_order and kind = 'sale'), jsonb_build_object('externalId', p_invoice)::text)) = 'true',
    'sale not booked';
end $$;

create table es.printer(id uuid);
create table es.ids(name text primary key, id uuid not null);
grant select on es.printer, es.ids to authenticated, service_role;
do $$ declare r jsonb; begin
  r := es.member('e7000000-0000-4000-8001-000000000001',
    'select public.upsert_tenant_printer_v1(''e7000000-0000-4000-8000-000000000001'',null,''Theke'',80,''tm_m30ii_h'',false,null,''admin_ui'')::text')::jsonb;
  insert into es.printer values ((r->>'id')::uuid);
end $$;
create function es.assign(p_type text, p_on boolean default true) returns void language plpgsql as $$
begin
  perform es.member('e7000000-0000-4000-8001-000000000001', format(
    'select public.assign_printer_receipt_type_v1(''e7000000-0000-4000-8000-000000000001'',%L,%L,''admin_ui'')::text',
    p_type, case when p_on then (select id from es.printer) end));
end $$;
create function es.id(p_name text) returns uuid language sql stable as $$ select id from es.ids where name = p_name $$;
grant execute on function es.id(text) to authenticated, service_role;
