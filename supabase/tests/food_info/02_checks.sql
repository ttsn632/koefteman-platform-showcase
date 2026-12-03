-- Allergen and additive sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- F-01 grants: the shop RPC is public, the admin RPCs need a member JWT, helpers and direct writes are closed.
do $$ declare f text; t text; begin
 assert has_function_privilege('anon','public.get_storefront_food_info_v1(uuid)','execute'),'anon may not read the storefront info';
 foreach f in array array['public.get_food_info_v1(uuid)','public.set_product_food_info_v1(uuid,uuid,jsonb,text)',
  'public.set_option_item_food_info_v1(uuid,uuid,jsonb,text)','public.set_tenant_additives_v1(uuid,jsonb,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
 end loop;
 foreach f in array array['public.food_allergen_codes_valid(text[])','public.food_allergen_legend()','public.food_declaration_json(uuid)',
  'public.food_option_item_declaration_id(uuid)','public.food_tenant_additives_json(uuid)','public.food_write_declaration(uuid,uuid,uuid,jsonb)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute helper '||f;
 end loop;
 foreach t in array array['public.tenant_additives','public.food_declarations','public.food_declaration_additives'] loop
  assert not has_table_privilege('anon',t,'select'),'anon may read '||t;
  assert has_table_privilege('authenticated',t,'select'),'authenticated may not read '||t;
  assert not has_table_privilege('authenticated',t,'insert') and not has_table_privilege('authenticated',t,'update')
   and not has_table_privilege('authenticated',t,'delete'),'authenticated may write '||t;
 end loop;
 assert has_table_privilege('anon','public.food_allergens','select') and not has_table_privilege('authenticated','public.food_allergens','insert'),'allergen reference grants';
 assert not has_table_privilege('anon','public.food_additive_defaults','select') and not has_table_privilege('authenticated','public.food_additive_defaults','select'),'defaults are platform-internal';
 raise notice 'PASS F-01 grants: shop RPC public, admin RPCs for members, writes only through the RPCs';
end $$;

-- F-02 reference data: the 14 LMIV allergens match the constraint list; every tenant has the default additives.
do $$ begin
 assert (select count(*) from public.food_allergens)=14,'14 allergens';
 assert public.food_allergen_codes_valid((select array_agg(code) from public.food_allergens)),'reference codes pass the constraint';
 assert not public.food_allergen_codes_valid(array['gluten','gluten']) and not public.food_allergen_codes_valid(array['peanut'])
  and not public.food_allergen_codes_valid(array[null]::text[]),'duplicates, unknown codes and nulls fail';
 assert (select string_agg(label,'' order by sort_order) from public.food_allergens)='ABCDEFGHLMNOPR','labels';
 assert (select count(*) from public.tenant_additives where tenant_id='f1000000-0000-4000-8000-000000000001')=12,'backfilled tenant';
 assert (select count(*) from public.tenant_additives where tenant_id='f1000000-0000-4000-8000-000000000002')=12,'tenant created later';
 assert (select name from public.tenant_additives where tenant_id='f1000000-0000-4000-8000-000000000002' and code='1')='mit Farbstoff','default names';
 raise notice 'PASS F-02 14 allergens; default additives seeded for existing and new tenants';
end $$;

-- F-03 nothing declared yet: any member reads the go-live counts; only managers may edit; non-members are refused.
set role anon;
select public.fi_test_fails($$select public.get_food_info_v1('f1000000-0000-4000-8000-000000000001')$$,'42501') \g /dev/null
select public.fi_test_fails($$select count(*) from public.food_declarations$$,'42501') \g /dev/null
reset role;
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a4') \g /dev/null
do $$ declare v jsonb; begin
 v := public.get_food_info_v1('f1000000-0000-4000-8000-000000000001');
 assert v->'missing'='{"products":2,"optionItems":2}'::jsonb,'missing '||(v->'missing')::text;
 assert v->>'canEdit'='false' and jsonb_array_length(v->'allergens')=14 and jsonb_array_length(v->'additives')=12
  and jsonb_array_length(v->'products')=3 and jsonb_array_length(v->'optionItems')=3,v::text;
 assert (select e->>'name' from jsonb_array_elements(v->'optionItems') e where e->>'itemId'='f1000000-0000-4000-8003-000000000002')='Ayran','linked item named after its product';
 raise notice 'PASS F-03 kitchen reads: 2 available products and 2 active option items without information, cannot edit';
end $$;
select public.fi_test_as('f1000000-0000-4000-8000-0000000000b1') \g /dev/null
select public.fi_test_fails($$select public.get_food_info_v1('f1000000-0000-4000-8000-000000000001')$$,'42501') \g /dev/null
reset role;

-- F-04 owner declares a product; codes are deduplicated and ordered (allergens by law order, additives by number).
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; begin
 assert public.get_food_info_v1('f1000000-0000-4000-8000-000000000001')->>'canEdit'='true','owner can edit';
 v := public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000001',
  '{"allergens":["milk","gluten","gluten"],"additives":["2","1"]}','admin_ui');
 assert v->'declaration'->'allergens'='["gluten","milk"]'::jsonb and v->'declaration'->'additives'='["1","2"]'::jsonb
  and v->'declaration'->>'declaredAt' is not null,v::text;
 assert (select declared_by from public.food_declarations where product_id='f1000000-0000-4000-8001-000000000001')='f1000000-0000-4000-8000-0000000000a1','declared_by';
 v := public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000001',
  '{"allergens":["gluten","milk","sesame"],"additives":["1"]}','api');
 assert v->'declaration'->'allergens'='["gluten","milk","sesame"]'::jsonb and v->'declaration'->'additives'='["1"]'::jsonb,v::text;
 assert (select count(*) from public.food_declaration_additives)=1,'replaced additive links';
 raise notice 'PASS F-04 owner declares and re-declares a product; codes normalized';
end $$;

-- F-05 malformed declarations, wrong tenant's product and an unknown source are refused.
do $$ begin
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','{"allergens":["peanut"],"additives":[]}')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','{"allergens":[],"additives":["99"]}')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','{"allergens":[]}')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','{"allergens":[],"additives":[],"traces":[]}')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','{"allergens":[1],"additives":[]}')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','["gluten"]')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','{"allergens":[],"additives":[]}','bogus')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000004','{"allergens":[],"additives":[]}')$q$,'22023');
 assert not exists(select 1 from public.food_declarations where product_id='f1000000-0000-4000-8001-000000000002'),'nothing stored';
 raise notice 'PASS F-05 unknown allergen/additive codes, missing or extra keys, wrong types, unknown source and foreign products refused';
end $$;

-- F-06 direct table writes are refused even for the owner.
do $$ begin
 perform public.fi_test_fails($q$insert into public.food_declarations(tenant_id,product_id) values('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002')$q$,'42501');
 perform public.fi_test_fails($q$update public.food_declarations set allergens='{}'$q$,'42501');
 perform public.fi_test_fails($q$delete from public.food_declaration_additives$q$,'42501');
 perform public.fi_test_fails($q$update public.tenant_additives set name='x'$q$,'42501');
 raise notice 'PASS F-06 declarations and additives are written through the RPCs only';
end $$;
reset role;

-- F-07 staff, kitchen, other tenants' admins and suspended tenants cannot declare or edit additives.
do $$ declare u text; begin
 foreach u in array array['f1000000-0000-4000-8000-0000000000a3','f1000000-0000-4000-8000-0000000000a4','f1000000-0000-4000-8000-0000000000b1'] loop
  perform public.fi_test_as(u::uuid);
  perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','{"allergens":[],"additives":[]}')$q$,'42501');
  perform public.fi_test_fails($q$select public.set_option_item_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8003-000000000001','{"allergens":[],"additives":[]}')$q$,'42501');
  perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[{"code":"1","name":"x"}]')$q$,'42501');
  reset role;
 end loop;
 perform public.fi_test_as('f1000000-0000-4000-8000-0000000000b1');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000002','f1000000-0000-4000-8001-000000000001','{"allergens":[],"additives":[]}')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_option_item_food_info_v1('f1000000-0000-4000-8000-000000000002','f1000000-0000-4000-8003-000000000001','{"allergens":[],"additives":[]}')$q$,'22023');
 assert (select count(*) from public.food_declarations)=0,'admin of tenant two sees no declarations of tenant one';
 assert (select count(*) from public.tenant_additives)=12 and not exists(select 1 from public.tenant_additives where tenant_id<>'f1000000-0000-4000-8000-000000000002'),'only own additives visible';
 reset role;
 perform public.fi_test_as('f1000000-0000-4000-8000-0000000000c1');
 perform public.fi_test_fails($q$select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000003','f1000000-0000-4000-8001-000000000005','{"allergens":[],"additives":[]}')$q$,'42501');
 perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000003','[{"code":"1","name":"x"}]')$q$,'42501');
 assert public.get_food_info_v1('f1000000-0000-4000-8000-000000000003')->>'canEdit'='false','suspended tenant stays readable, not editable';
 reset role;
 raise notice 'PASS F-07 staff, kitchen, foreign admins and suspended tenants are refused; RLS keeps tenants apart';
end $$;

-- F-08 option items: a free-text item has its own declaration, a linked item uses its product's declaration.
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a2') \g /dev/null
do $$ declare v jsonb; begin
 perform public.fi_test_fails($q$select public.set_option_item_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8003-000000000002','{"allergens":[],"additives":[]}')$q$,'22023');
 v := public.set_option_item_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8003-000000000001',
  '{"allergens":["mustard","eggs"],"additives":[]}','ai');
 assert v->'declaration'->'allergens'='["eggs","mustard"]'::jsonb,v::text;
 assert public.get_food_info_v1('f1000000-0000-4000-8000-000000000001')->'missing'='{"products":1,"optionItems":1}'::jsonb,'Ayran and its linked item still missing';
 v := public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002',
  '{"allergens":["milk"],"additives":[]}','admin_ui');
 v := public.get_food_info_v1('f1000000-0000-4000-8000-000000000001');
 assert v->'missing'='{"products":0,"optionItems":0}'::jsonb,'go-live counts '||(v->'missing')::text;
 assert (select e->'declaration'->'allergens' from jsonb_array_elements(v->'optionItems') e
  where e->>'itemId'='f1000000-0000-4000-8003-000000000002')='["milk"]'::jsonb,'linked item shows the product declaration';
 raise notice 'PASS F-08 free-text option item declared (source ai); linked item follows its product; go-live counts reach zero';
end $$;
reset role;

-- F-09 every change is audited with actor, role, source and before/after.
do $$ declare a record; begin
 assert (select count(*) from public.tenant_admin_audit_events where action like 'food_info.%')=4,'four audited declarations';
 select * into strict a from public.tenant_admin_audit_events where action='food_info.product_declared' and source='admin_ui'
  and target='f1000000-0000-4000-8001-000000000001';
 assert a.actor_user_id='f1000000-0000-4000-8000-0000000000a1' and a.actor_role='owner' and a.previous is null
  and a.next='{"allergens":["gluten","milk"],"additives":["1","2"]}'::jsonb,row_to_json(a)::text;
 select * into strict a from public.tenant_admin_audit_events where action='food_info.product_declared' and source='api';
 assert a.previous='{"allergens":["gluten","milk"],"additives":["1","2"]}'::jsonb and a.next='{"allergens":["gluten","milk","sesame"],"additives":["1"]}'::jsonb,row_to_json(a)::text;
 select * into strict a from public.tenant_admin_audit_events where action='food_info.option_item_declared';
 assert a.actor_role='admin' and a.source='ai' and a.target='f1000000-0000-4000-8003-000000000001',row_to_json(a)::text;
 raise notice 'PASS F-09 declarations audited with actor, role, source, previous and next';
end $$;

-- F-10 additive list: add, rename, deactivate, remove unused; an additive in use cannot be removed.
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; begin
 v := public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001',
  '[{"code":"13","name":"  mit Nitritpökelsalz "},{"code":"1","name":"mit Farbstoffen"},{"code":"12","active":false},{"code":"11","remove":true}]','admin_ui');
 assert jsonb_array_length(v)=12,v::text;
 assert (select e->>'name' from jsonb_array_elements(v) e where e->>'code'='13')='mit Nitritpökelsalz','added and trimmed';
 assert (select e->>'name' from jsonb_array_elements(v) e where e->>'code'='1')='mit Farbstoffen','renamed';
 assert (select e->>'active' from jsonb_array_elements(v) e where e->>'code'='12')='false','deactivated';
 assert not exists(select 1 from jsonb_array_elements(v) e where e->>'code'='11'),'removed';
 assert (select e->>'inUse' from jsonb_array_elements(v) e where e->>'code'='1')='true','in use flag';
 perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[{"code":"1","remove":true}]')$q$,'23503');
 perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[{"code":"14"}]')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[{"code":"A","name":"x"}]')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[{"code":"2","name":" "}]')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[{"code":"2","active":"no"}]')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[]')$q$,'22023');
 perform public.fi_test_fails($q$select public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[{"code":"77","remove":true}]')$q$,'22023');
 -- an additive deactivated while in use stays on its declarations
 v := public.set_tenant_additives_v1('f1000000-0000-4000-8000-000000000001','[{"code":"1","active":false}]','api');
 raise notice 'PASS F-10 additives added, renamed, deactivated and removed; in-use removal and invalid changes refused';
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.tenant_admin_audit_events where action='food_info.additives_updated')=2,'two audited additive edits';
 assert (select count(*) from public.tenant_additives where tenant_id='f1000000-0000-4000-8000-000000000002')=12,'tenant two untouched';
 assert (select jsonb_array_length(previous->'additives') from public.tenant_admin_audit_events where action='food_info.additives_updated' and source='admin_ui')=12,'previous list kept';
 raise notice 'PASS F-11 additive edits audited with the previous and next list';
end $$;

-- F-12 shop: available products and active option items only, keyed by id; inactive additives only while used.
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a1') \g /dev/null
select public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000003','{"allergens":["fish"],"additives":[]}') \g /dev/null
select public.set_option_item_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8003-000000000003','{"allergens":["fish"],"additives":[]}') \g /dev/null
reset role;
set role anon;
do $$ declare v jsonb; begin
 v := public.get_storefront_food_info_v1('f1000000-0000-4000-8000-000000000001');
 assert v->'products'='{"f1000000-0000-4000-8001-000000000001":{"allergens":["gluten","milk","sesame"],"additives":["1"]},"f1000000-0000-4000-8001-000000000002":{"allergens":["milk"],"additives":[]}}'::jsonb,(v->'products')::text;
 assert v->'optionItems'='{"f1000000-0000-4000-8003-000000000001":{"allergens":["eggs","mustard"],"additives":[]},"f1000000-0000-4000-8003-000000000002":{"allergens":["milk"],"additives":[]}}'::jsonb,(v->'optionItems')::text;
 assert jsonb_array_length(v->'allergens')=14 and v->'allergens'->0='{"code":"gluten","label":"A","name":"Glutenhaltiges Getreide","description":"Weizen (wie Dinkel und Khorasan-Weizen), Roggen, Gerste, Hafer sowie daraus hergestellte Erzeugnisse"}'::jsonb,(v->'allergens')::text;
 assert (select string_agg(e->>'code',',' order by ord) from jsonb_array_elements(v->'additives') with ordinality x(e,ord))='1,2,3,4,5,6,7,8,9,10,13',(v->'additives')::text;
 assert (select e->>'name' from jsonb_array_elements(v->'additives') e where e->>'code'='1')='mit Farbstoffen','inactive but used additive shown';
 assert public.get_storefront_food_info_v1('f1000000-0000-4000-8000-000000000003') is null,'suspended tenant';
 assert public.get_storefront_food_info_v1('f1000000-0000-4000-8000-0000000000ff') is null,'unknown tenant';
 assert public.get_storefront_food_info_v1('f1000000-0000-4000-8000-000000000002')->'products'='{}'::jsonb,'tenant two has none yet';
 raise notice 'PASS F-12 anon shop read: sold-out products and inactive items hidden, linked item resolved, suspended tenant null';
end $$;
reset role;

-- F-13 clearing a declaration makes it missing again; deleting a product or tenant removes its declarations.
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; begin
 v := public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000001',null,'admin_ui');
 assert v->'declaration'='null'::jsonb,v::text;
 assert public.get_food_info_v1('f1000000-0000-4000-8000-000000000001')->'missing'->>'products'='1','missing again';
 assert not (public.get_storefront_food_info_v1('f1000000-0000-4000-8000-000000000001')->'products' ? 'f1000000-0000-4000-8001-000000000001'),'shop no longer has it';
 delete from public.products where id='f1000000-0000-4000-8001-000000000003';
 assert not exists(select 1 from public.food_declarations where product_id='f1000000-0000-4000-8001-000000000003'),'cascade on product delete';
 raise notice 'PASS F-13 cleared declaration is missing again; product delete cascades';
end $$;
reset role;
do $$ begin
 assert exists(select 1 from public.tenant_admin_audit_events where action='food_info.product_cleared'
  and previous='{"allergens":["gluten","milk","sesame"],"additives":["1"]}'::jsonb and next is null),'clear audited';
 perform public.fi_test_as('f1000000-0000-4000-8000-0000000000b1');
 perform public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000002','f1000000-0000-4000-8001-000000000004','{"allergens":["gluten"],"additives":["2"]}');
 reset role;
 delete from public.tenants where id='f1000000-0000-4000-8000-000000000002';
 assert not exists(select 1 from public.tenant_additives where tenant_id='f1000000-0000-4000-8000-000000000002')
  and not exists(select 1 from public.food_declarations where tenant_id='f1000000-0000-4000-8000-000000000002'),'tenant delete cascades';
 raise notice 'PASS F-14 clear audited; deleting a tenant removes its additives and declarations';
end $$;

-- F-15 the database itself refuses to delete an additive that a declaration still uses.
do $$ begin
 perform public.fi_test_as('f1000000-0000-4000-8000-0000000000a1');
 perform public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000001','{"allergens":[],"additives":["2"]}');
 reset role;
 set constraints all immediate;
 perform public.fi_test_fails($q$delete from public.tenant_additives where tenant_id='f1000000-0000-4000-8000-000000000001' and code='2'$q$,'23503');
 raise notice 'PASS F-15 an additive in use cannot be deleted directly either';
end $$;

-- F-16 order path (202610151432): an order whose product or any selected option item has no effective declaration
-- is refused with 22023 and leaves no order behind; an empty declaration counts as declared; a linked option item
-- follows its product's declaration. The orders are cash pickup orders of a signed-in shop customer (a0, no
-- membership; guests may not pay cash since 202611091001).
insert into auth.users(id,email) values ('f1000000-0000-4000-8000-0000000000a0','food-customer@example.invalid');
delete from public.tenant_opening_hours where tenant_id='f1000000-0000-4000-8000-000000000001';
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'f1000000-0000-4000-8000-000000000001',d,false,time '00:00',time '23:59:59' from generate_series(1,7) d;
insert into public.products(id,tenant_id,name,slug,price_cents,is_available) values
 ('f1000000-0000-4000-8001-000000000006','f1000000-0000-4000-8000-000000000001','Neues Gericht','neues-gericht',800,true);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
 ('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000001','f1000000-0000-4000-8002-000000000001',1);
create function public.fi_test_order(p_items jsonb) returns jsonb language sql as $$
 select public.create_public_order_secure_v1('f1000000-0000-4000-8000-000000000001',
  '{"name":"Food Customer","email":"food-customer@example.invalid","phone":"0"}','pickup','cash',null,null,p_items) $$;
grant execute on function public.fi_test_order(jsonb) to authenticated;
create function public.fi_test_order_refused(p_items jsonb, p_message text) returns void language plpgsql as $$
begin
 perform public.fi_test_order(p_items);
 raise exception 'expected the order to be refused: %', p_items;
exception when sqlstate '22023' then
 if sqlerrm<>p_message then raise exception 'expected "%" but got "%"', p_message, sqlerrm; end if;
end $$;
grant execute on function public.fi_test_order_refused(jsonb,text) to authenticated;
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ begin
 perform public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002','{"allergens":[],"additives":[]}');
 perform public.set_option_item_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8003-000000000001',null);
end $$;
reset role;
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a0') \g /dev/null
do $$ begin
 perform public.fi_test_order_refused('[{"product_id":"f1000000-0000-4000-8001-000000000006"}]','allergen information missing: Neues Gericht');
 perform public.fi_test_order_refused('[{"product_id":"f1000000-0000-4000-8001-000000000001","option_ids":["f1000000-0000-4000-8003-000000000001"]}]',
  'allergen information missing: Knoblauchsauce');
 perform public.fi_test_order_refused('[{"product_id":"f1000000-0000-4000-8001-000000000002"},{"product_id":"f1000000-0000-4000-8001-000000000006"}]',
  'allergen information missing: Neues Gericht');
 assert public.fi_test_order('[{"product_id":"f1000000-0000-4000-8001-000000000001"}]')->>'orderId' is not null,'declared product accepted';
 assert public.fi_test_order('[{"product_id":"f1000000-0000-4000-8001-000000000002"}]')->>'orderId' is not null,'empty declaration accepted';
 assert public.fi_test_order('[{"product_id":"f1000000-0000-4000-8001-000000000001","option_ids":["f1000000-0000-4000-8003-000000000002"]}]')->>'orderId' is not null,
  'linked option follows its declared product';
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.orders where tenant_id='f1000000-0000-4000-8000-000000000001')=3,'refused orders leave no order behind';
 perform public.fi_test_as('f1000000-0000-4000-8000-0000000000a1');
 perform public.set_product_food_info_v1('f1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8001-000000000002',null);
 reset role;
end $$;
select public.fi_test_as('f1000000-0000-4000-8000-0000000000a0') \g /dev/null
do $$ begin
 perform public.fi_test_order_refused('[{"product_id":"f1000000-0000-4000-8001-000000000001","option_ids":["f1000000-0000-4000-8003-000000000002"]}]',
  'allergen information missing: Ayran');
 raise notice 'PASS F-16 orders with an undeclared product or option are refused (22023), empty declarations accepted, linked options follow their product';
end $$;
reset role;
select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','',false) \g /dev/null
