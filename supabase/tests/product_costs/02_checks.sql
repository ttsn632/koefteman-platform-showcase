-- Product variable costs sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- C-01 grants: the two columns are not in the products column grant, the read RPC and both write RPCs are for
-- authenticated only, the guard for nobody; the settings table is read by authenticated (RLS) and written by no API role.
do $$ declare r text; f text; begin
 foreach r in array array['anon','authenticated'] loop
  assert not has_column_privilege(r,'public.products','food_cost_net_cents','select'),r||' selects food_cost_net_cents';
  assert not has_column_privilege(r,'public.products','packaging_cost_net_cents','select'),r||' selects packaging_cost_net_cents';
  assert not has_table_privilege(r,'public.tenant_calculation_settings','insert') and not has_table_privilege(r,'public.tenant_calculation_settings','update')
   and not has_table_privilege(r,'public.tenant_calculation_settings','delete'),r||' writes tenant_calculation_settings';
  assert not has_function_privilege(r,'public.guard_product_cost_columns()','execute'),r||' may execute the guard';
 end loop;
 assert not has_table_privilege('anon','public.tenant_calculation_settings','select'),'anon reads the settings';
 foreach f in array array['public.product_cost_fields_v1(uuid)','public.set_product_costs_v1(uuid,uuid,jsonb,text)','public.set_calculation_settings_v1(uuid,jsonb,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
 end loop;
 assert pc.run('anon',null,'select count(*)::text from (select * from public.products) s')='ERR:42501','anon select *';
 assert pc.run('authenticated',pc.u('owner'),'select count(*)::text from public.products where food_cost_net_cents is not null')='ERR:42501','owner selects the column';
 raise notice 'PASS C-01 grants: cost columns not selectable, RPCs for authenticated only, settings not writable by API roles';
end $$;

-- C-02 reading: owners and admins get every product of their tenant with both values; staff, cashier, kitchen, driver,
-- another tenant's owner and a customer without membership get no rows; anon may not call it.
do $$ declare k text; begin
 foreach k in array array['owner','admin'] loop
  assert pc.run('authenticated',pc.u(k),format('select string_agg(coalesce(food_cost_net_cents::text,''-'')||''/''||coalesce(packaging_cost_net_cents::text,''-''),'','' order by product_id) from public.product_cost_fields_v1(%L)',pc.t(1)))
   ='-/-,220/20',k||' reads';
 end loop;
 foreach k in array array['staff','cashier','kitchen','driver','owner2','suspended'] loop
  assert pc.run('authenticated',pc.u(k),format('select count(*)::text from public.product_cost_fields_v1(%L)',pc.t(1)))='0',k||' reads tenant one';
 end loop;
 assert pc.run('authenticated','c0570000-0000-4000-8001-0000000000ff',format('select count(*)::text from public.product_cost_fields_v1(%L)',pc.t(1)))='0','a stranger reads';
 assert pc.run('anon',null,format('select count(*)::text from public.product_cost_fields_v1(%L)',pc.t(1)))='ERR:42501','anon reads';
 -- The suspended tenant's owner still reads its own (read-only like every suspended tenant).
 assert pc.run('authenticated',pc.u('suspended'),format('select count(*)::text from public.product_cost_fields_v1(%L)',pc.t(3)))='1','suspended owner reads own';
 -- product_internal_fields_v1 is unchanged and returns no cost field to staff.
 assert pc.run('authenticated',pc.u('staff'),format('select count(*)::text from public.product_internal_fields_v1(%L) i where to_jsonb(i) ?| array[''food_cost_net_cents'',''packaging_cost_net_cents'']',pc.t(1)))='0','internal fields carry costs';
 assert pc.run('authenticated',pc.u('staff'),format('select string_agg(purchase_price_net_cents::text,'','') from public.product_internal_fields_v1(%L)',pc.t(1)))='70','internal fields changed';
 raise notice 'PASS C-02 cost fields only for owners and admins of the tenant; staff, cashier, kitchen, driver, other tenants and anon read nothing';
end $$;

-- C-03 writing: the owner and the admin set and clear the costs, audited as product.costs_updated with both values before
-- and after; the same values again write no audit row; the shop's product columns are not touched.
do $$ declare v text; n int; begin
 v := pc.costs(pc.u('owner'),pc.t(1),pc.p('01'),'{"foodCostNetCents": 70, "packagingCostNetCents": 5}');
 assert v::jsonb=jsonb_build_object('productId',pc.p('01'),'foodCostNetCents',70,'packagingCostNetCents',5),v;
 assert (select food_cost_net_cents||'/'||packaging_cost_net_cents||'/'||purchase_price_net_cents||'/'||selling_price_gross_cents||'/'||price_cents
   from public.products where id=pc.p('01'))='70/5/70/250/250','stored';
 select count(*) into n from public.tenant_admin_audit_events where tenant_id=pc.t(1) and action='product.costs_updated' and target=pc.p('01')::text
   and actor_user_id=pc.u('owner') and actor_role='owner' and source='admin_ui'
   and previous='{"foodCostNetCents": null, "packagingCostNetCents": null}' and next='{"foodCostNetCents": 70, "packagingCostNetCents": 5}';
 assert n=1,'audit '||n;
 perform pc.costs(pc.u('admin'),pc.t(1),pc.p('01'),'{"foodCostNetCents": 70, "packagingCostNetCents": 5}');
 assert (select count(*) from public.tenant_admin_audit_events where action='product.costs_updated')=1,'no change audited';
 v := pc.costs(pc.u('admin'),pc.t(1),pc.p('01'),'{"foodCostNetCents": null, "packagingCostNetCents": 0}');
 assert (select coalesce(food_cost_net_cents::text,'-')||'/'||packaging_cost_net_cents from public.products where id=pc.p('01'))='-/0','cleared';
 assert (select count(*) from public.tenant_admin_audit_events where action='product.costs_updated' and actor_role='admin'
   and next='{"foodCostNetCents": null, "packagingCostNetCents": 0}')=1,'admin audit';
 raise notice 'PASS C-03 owners and admins set and clear costs, audited once per change';
end $$;

-- C-04 refusals: other roles, other tenants, a suspended tenant, an unknown product, invalid payloads; nothing changes.
do $$ declare k text; c text; before text; begin
 select string_agg(id||':'||coalesce(food_cost_net_cents::text,'-')||'/'||coalesce(packaging_cost_net_cents::text,'-'),',' order by id) into before from public.products;
 foreach k in array array['staff','cashier','kitchen','driver','owner2'] loop
  assert pc.costs(pc.u(k),pc.t(1),pc.p('02'),'{"foodCostNetCents": 1, "packagingCostNetCents": 1}')='ERR:42501',k||' writes';
 end loop;
 assert pc.costs(pc.u('suspended'),pc.t(3),pc.p('21'),'{"foodCostNetCents": 1, "packagingCostNetCents": 1}')='ERR:42501','suspended writes';
 assert pc.costs(pc.u('owner'),pc.t(1),pc.p('11'),'{"foodCostNetCents": 1, "packagingCostNetCents": 1}')='ERR:P0002','other tenant''s product';
 assert pc.run('anon',null,format('select public.set_product_costs_v1(%L,%L,''{"foodCostNetCents": 1, "packagingCostNetCents": 1}'',''admin_ui'')::text',pc.t(1),pc.p('02')))='ERR:42501','anon writes';
 assert pc.run('authenticated',pc.u('owner'),format('select public.set_product_costs_v1(%L,%L,''{"foodCostNetCents": 1, "packagingCostNetCents": 1}'',''shop'')::text',pc.t(1),pc.p('02')))='ERR:22023','invalid source';
 foreach c in array array['{}','[]','null','{"foodCostNetCents": 1}','{"foodCostNetCents": 1, "packagingCostNetCents": 1, "x": 1}',
   '{"foodCostNetCents": -1, "packagingCostNetCents": 0}','{"foodCostNetCents": 1.5, "packagingCostNetCents": 0}',
   '{"foodCostNetCents": 1000001, "packagingCostNetCents": 0}','{"foodCostNetCents": "100", "packagingCostNetCents": 0}',
   '{"foodCostNetCents": 0, "packagingCostNetCents": true}'] loop
  assert pc.costs(pc.u('owner'),pc.t(1),pc.p('02'),c)='ERR:22023','accepted '||c;
 end loop;
 assert (select string_agg(id||':'||coalesce(food_cost_net_cents::text,'-')||'/'||coalesce(packaging_cost_net_cents::text,'-'),',' order by id) from public.products)=before,'changed';
 raise notice 'PASS C-04 other roles, other tenants, suspended tenant, anon and invalid payloads refused, nothing written';
end $$;

-- C-05 the guard: no API role writes the columns directly (update or insert), every other product field still is; the
-- service role is not affected.
do $$ begin
 assert pc.run('authenticated',pc.u('owner'),format('with x as (update public.products set food_cost_net_cents=1 where id=%L returning id) select count(*)::text from x',pc.p('02')))='ERR:42501','owner updates directly';
 assert pc.run('authenticated',pc.u('owner'),format('with x as (update public.products set packaging_cost_net_cents=null where id=%L returning id) select count(*)::text from x',pc.p('02')))='ERR:42501','owner clears directly';
 assert pc.run('authenticated',pc.u('owner'),format('with x as (insert into public.products(tenant_id,name,slug,price_cents,food_cost_net_cents) values(%L,''Neu'',''neu'',100,5) returning id) select count(*)::text from x',pc.t(1)))='ERR:42501','owner inserts with costs';
 assert pc.run('authenticated',pc.u('owner'),format('with x as (insert into public.products(tenant_id,name,slug,price_cents) values(%L,''Neu'',''neu'',100) returning id) select count(*)::text from x',pc.t(1)))='1','owner inserts without costs';
 assert pc.run('authenticated',pc.u('owner'),format('with x as (update public.products set name=''Köfte'',purchase_price_net_cents=200 where id=%L returning id) select count(*)::text from x',pc.p('02')))='1','owner updates other fields';
 assert pc.run('authenticated',pc.u('staff'),format('with x as (update public.products set is_sold_out=true where id=%L returning id) select count(*)::text from x',pc.p('02')))='1','staff sets sold out';
 assert pc.run('service_role',null,format('with x as (update public.products set food_cost_net_cents=5 where id=%L returning id) select count(*)::text from x',pc.p('02')))='1','service role';
 raise notice 'PASS C-05 direct API writes of the cost columns refused, other product writes unchanged';
end $$;

-- C-06 settings: owner and admin set the payment fee and the target margin, audited as calculation.settings_updated; the
-- same values again write nothing; staff and other tenants neither write nor read; invalid values refused.
do $$ declare v text; k text; c text; begin
 assert pc.run('authenticated',pc.u('owner'),format('select count(*)::text from public.tenant_calculation_settings where tenant_id=%L',pc.t(1)))='0','no row yet';
 -- Fee 0 and no target is the default: nothing is written.
 v := pc.settings(pc.u('owner'),pc.t(1),'{"paymentFeePercent": 0, "targetMarginPercent": null}');
 assert v::jsonb='{"paymentFeePercent": 0, "targetMarginPercent": null}','default '||v;
 assert (select count(*) from public.tenant_calculation_settings)=0 and (select count(*) from public.tenant_admin_audit_events where action='calculation.settings_updated')=0,'default wrote';
 v := pc.settings(pc.u('owner'),pc.t(1),'{"paymentFeePercent": 1.25, "targetMarginPercent": 65}');
 assert v::jsonb='{"paymentFeePercent": 1.25, "targetMarginPercent": 65}',v;
 assert (select payment_fee_percent||'/'||target_margin_percent||'/'||updated_by from public.tenant_calculation_settings where tenant_id=pc.t(1))='1.25/65.00/'||pc.u('owner'),'stored';
 assert (select count(*) from public.tenant_admin_audit_events where action='calculation.settings_updated' and target=pc.t(1)::text and actor_role='owner'
   and previous='{"paymentFeePercent": 0, "targetMarginPercent": null}' and next='{"paymentFeePercent": 1.25, "targetMarginPercent": 65}')=1,'audit';
 perform pc.settings(pc.u('admin'),pc.t(1),'{"paymentFeePercent": 1.25, "targetMarginPercent": 65.00}');
 assert (select count(*) from public.tenant_admin_audit_events where action='calculation.settings_updated')=1,'no change audited';
 perform pc.settings(pc.u('admin'),pc.t(1),'{"paymentFeePercent": 1.5, "targetMarginPercent": null}');
 assert (select payment_fee_percent||'/'||coalesce(target_margin_percent::text,'-') from public.tenant_calculation_settings where tenant_id=pc.t(1))='1.50/-','admin';
 foreach k in array array['owner','admin'] loop
  assert pc.run('authenticated',pc.u(k),format('select payment_fee_percent::text from public.tenant_calculation_settings where tenant_id=%L',pc.t(1)))='1.50',k||' reads';
 end loop;
 foreach k in array array['staff','cashier','kitchen','driver','owner2'] loop
  assert pc.run('authenticated',pc.u(k),'select count(*)::text from public.tenant_calculation_settings')='0',k||' reads settings';
  assert pc.settings(pc.u(k),pc.t(1),'{"paymentFeePercent": 2, "targetMarginPercent": null}')='ERR:42501',k||' writes settings';
 end loop;
 assert pc.settings(pc.u('suspended'),pc.t(3),'{"paymentFeePercent": 2, "targetMarginPercent": null}')='ERR:42501','suspended';
 assert pc.run('authenticated',pc.u('owner'),format('insert into public.tenant_calculation_settings(tenant_id) values(%L) returning 1',pc.t(2)))='ERR:42501','direct insert';
 foreach c in array array['{}','{"paymentFeePercent": 1}','{"paymentFeePercent": null, "targetMarginPercent": null}','{"paymentFeePercent": -1, "targetMarginPercent": null}',
   '{"paymentFeePercent": 20.01, "targetMarginPercent": null}','{"paymentFeePercent": 1.234, "targetMarginPercent": null}','{"paymentFeePercent": 1, "targetMarginPercent": 101}',
   '{"paymentFeePercent": 1, "targetMarginPercent": "60"}','{"paymentFeePercent": 1, "targetMarginPercent": 60, "x": 1}'] loop
  assert pc.settings(pc.u('owner'),pc.t(1),c)='ERR:22023','accepted '||c;
 end loop;
 assert (select payment_fee_percent||'/'||coalesce(target_margin_percent::text,'-') from public.tenant_calculation_settings where tenant_id=pc.t(1))='1.50/-','changed by refusals';
 raise notice 'PASS C-06 calculation settings for owners and admins only, audited per change, invalid values refused';
end $$;

-- C-07 no shop change: anon still reads the shop's product columns of every product as before.
do $$ begin
 assert pc.run('anon',null,format('select string_agg(name||'':''||coalesce(selling_price_gross_cents,price_cents),'','' order by name) from public.products where tenant_id=%L',pc.t(1)))
  ='Köfte im Brot:750,Softdrink:250','storefront columns';
 raise notice 'PASS C-07 the shop''s product columns read as before';
end $$;
