-- Allergen and additive SQL fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one (f1..01) exists before the food-info migration (run.sh); two and the suspended three come later.
insert into public.tenants(id,name,slug) values
 ('f1000000-0000-4000-8000-000000000002','Food Test Two','food-test-two'),
 ('f1000000-0000-4000-8000-000000000003','Food Test Suspended','food-test-suspended');
insert into auth.users(id,email) values
 ('f1000000-0000-4000-8000-0000000000a1','food-owner@example.invalid'),
 ('f1000000-0000-4000-8000-0000000000a2','food-admin@example.invalid'),
 ('f1000000-0000-4000-8000-0000000000a3','food-staff@example.invalid'),
 ('f1000000-0000-4000-8000-0000000000a4','food-kitchen@example.invalid'),
 ('f1000000-0000-4000-8000-0000000000b1','food-admin-two@example.invalid'),
 ('f1000000-0000-4000-8000-0000000000c1','food-owner-suspended@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-0000000000a1','owner'),
 ('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-0000000000a2','admin'),
 ('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-0000000000a3','staff'),
 ('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-0000000000a4','kitchen'),
 ('f1000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-0000000000b1','admin'),
 ('f1000000-0000-4000-8000-000000000003','f1000000-0000-4000-8000-0000000000c1','owner');
-- Tenant one: two available products, one sold-out product. Tenant two and the suspended tenant: one each.
insert into public.products(id,tenant_id,name,slug,price_cents,is_available) values
 ('f1000000-0000-4000-8001-000000000001','f1000000-0000-4000-8000-000000000001','Köfte Teller','koefte-teller',1290,true),
 ('f1000000-0000-4000-8001-000000000002','f1000000-0000-4000-8000-000000000001','Ayran','ayran',250,true),
 ('f1000000-0000-4000-8001-000000000003','f1000000-0000-4000-8000-000000000001','Ausverkauft','ausverkauft',500,false),
 ('f1000000-0000-4000-8001-000000000004','f1000000-0000-4000-8000-000000000002','Pide','pide',900,true),
 ('f1000000-0000-4000-8001-000000000005','f1000000-0000-4000-8000-000000000003','Lahmacun','lahmacun',700,true);
-- Option items: a free-text sauce (declared on the item), a linked drink (uses the Ayran declaration) and an
-- inactive free-text item. Tenant two has one free-text item.
insert into public.product_option_groups(id,tenant_id,name) values
 ('f1000000-0000-4000-8002-000000000001','f1000000-0000-4000-8000-000000000001','Saucen'),
 ('f1000000-0000-4000-8002-000000000002','f1000000-0000-4000-8000-000000000002','Extras');
insert into public.product_option_group_items(id,tenant_id,group_id,name,linked_product_id,is_active,sort_order) values
 ('f1000000-0000-4000-8003-000000000001','f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8002-000000000001','Knoblauchsauce',null,true,1),
 ('f1000000-0000-4000-8003-000000000002','f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8002-000000000001','Ayran',
  'f1000000-0000-4000-8001-000000000002',true,2),
 ('f1000000-0000-4000-8003-000000000003','f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8002-000000000001','Alte Sauce',null,false,3),
 ('f1000000-0000-4000-8003-000000000004','f1000000-0000-4000-8000-000000000002','f1000000-0000-4000-8002-000000000002','Käse',null,true,1);
update public.tenants set is_active=false where id='f1000000-0000-4000-8000-000000000003';
-- Acts as a user the way PostgREST does: role authenticated plus the JWT subject.
create function public.fi_test_as(p_user uuid) returns void language sql as $$
 select set_config('role','authenticated',false),set_config('request.jwt.claim.sub',p_user::text,false),
  set_config('request.jwt.claims',json_build_object('sub',p_user,'role','authenticated')::text,false) $$;
grant execute on function public.fi_test_as(uuid) to authenticated;
-- Runs p_sql as the current role and asserts it fails with p_state.
create function public.fi_test_fails(p_sql text, p_state text) returns void language plpgsql as $$
begin
 execute p_sql;
 raise exception 'expected % from: %', p_state, p_sql;
exception when others then
 if sqlstate<>p_state then raise exception 'expected % but got % (%) from: %', p_state, sqlstate, sqlerrm, p_sql; end if;
end $$;
grant execute on function public.fi_test_fails(text,text) to anon, authenticated;
