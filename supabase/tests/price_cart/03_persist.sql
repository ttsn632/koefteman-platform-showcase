-- Orders that stay, placed before the price_cart migration: the guest cases that succeeded (no loyalty, so no stamps
-- are used up) through the old RPC, and stored rows the RPC never writes (a line without a recorded rate, a total
-- edited by hand, a delivery fee without lines). Their VAT breakdown is recorded here; 04_checks.sql compares it
-- with order_vat_breakdown after the migration (now read through cart_vat_breakdown).
\set ON_ERROR_STOP on
create table pc.persisted(name text primary key, order_id uuid not null);
grant select, insert on pc.persisted to anon;

set role anon;
select set_config('request.jwt.claims', '', false), set_config('request.jwt.claim.sub', '', false);
do $$ declare c pc.cases; v jsonb; begin
  for c in select k.* from pc.cases k join pc.results r on r.phase = 'before' and r.name = k.name
      where k.uid is null and (r.result ->> 'ok')::boolean and k.items is not null and k.items::text not like '%stamp_card_id%' order by k.n loop
    v := public.create_public_order_secure_v1(c.tenant, c.customer, c.order_type, c.payment::public.payment_method, c.notes, c.address, c.items);
    insert into pc.persisted values (c.name, (v ->> 'orderId')::uuid);
  end loop;
end $$;
reset role;

insert into public.orders(id,tenant_id,customer_name,customer_email,customer_phone,order_type,status,payment_method,payment_status,
  subtotal_cents,delivery_fee_cents,discount_cents,total_cents) values
 ('c0a30000-0000-4000-8009-000000000011',pc.t('a'),'Alt','alt@example.invalid','0','pickup','new','cash','pending',750,0,0,750),
 ('c0a30000-0000-4000-8009-000000000012',pc.t('a'),'Hand','hand@example.invalid','0','pickup','new','cash','pending',750,0,0,700),
 ('c0a30000-0000-4000-8009-000000000013',pc.t('a'),'Leer','leer@example.invalid','0','delivery','new','cash','pending',0,250,0,250),
 ('c0a30000-0000-4000-8009-000000000014',pc.t('a'),'Menü','menue@example.invalid','0','pickup','new','cash','pending',1250,0,0,1250);
insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate) values
 (pc.t('a'),'c0a30000-0000-4000-8009-000000000011',pc.p('01'),'Köfte',750,1,'[]',750,null),
 (pc.t('a'),'c0a30000-0000-4000-8009-000000000012',pc.p('01'),'Köfte',750,1,'[]',750,7),
 (pc.t('a'),'c0a30000-0000-4000-8009-000000000014',pc.p('20'),'Köfte Menü',1250,1,
  '[{"id":"x1","name":"Köfte","price_delta_cents":0,"tax_rate":7,"product_id":"p1","included_cents":862},
    {"id":"x2","name":"Knoblauch","price_delta_cents":0,"tax_rate":7,"parent_id":"x1"},
    {"id":"x3","name":"Cola","price_delta_cents":0,"tax_rate":19,"product_id":"p3","included_cents":288},
    {"id":"x4","name":"Käse","price_delta_cents":100,"tax_rate":"19","product_id":"p5","included_cents":0},
    {"id":"x5","name":"Ohne Zwiebeln","price_delta_cents":0,"tax_rate":null}]',1250,7);

create table pc.vat_before as
  select o.id order_id, public.order_vat_breakdown(o.id) vat from public.orders o where o.tenant_id = pc.t('a');
do $$ begin
  assert (select count(*) from pc.persisted) >= 25, 'too few persisted orders: ' || (select count(*) from pc.persisted);
  assert (select count(*) from pc.vat_before where vat is not null) >= 25, 'too few orders with a VAT breakdown';
  assert (select count(*) from pc.vat_before where vat is null) = 3, 'expected 3 orders without a breakdown (no rate, edited total, fee only)';
  raise notice 'PASS P-02 % orders placed before the migration recorded with their VAT breakdown (% of them stored by hand)',
    (select count(*) from pc.vat_before), 4;
end $$;
-- Every order's updated_at before the later migrations: 202610231501 fills the orders' contact keys without changing it.
create table pc.updated_before as select id, updated_at from public.orders;
