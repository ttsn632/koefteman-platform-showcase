-- Usta's price formula (202611030801, docs/USTA_SORTIMENT.md "Preis aus dem Einkaufspreis") sequential SQL checks.
-- Runs after 02_checks.sql on the same fixtures. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- A known starting point: Softdrink with a purchase price only, Köfte im Brot with its own food cost, Teller (tenant two)
-- with a food cost; a menu of tenant one with a purchase price only (no own food cost) and a product without any cost.
update public.products set purchase_price_net_cents = 70, food_cost_net_cents = null where id = pc.p('01');
update public.products set purchase_price_net_cents = 150, food_cost_net_cents = 220 where id = pc.p('02');
insert into public.products(id,tenant_id,name,slug,price_cents,selling_price_gross_cents,selling_price_net_cents,tax_rate,purchase_price_net_cents) values
 ('c0570000-0000-4000-8002-000000000003','c0570000-0000-4000-8000-000000000001','Menü Klein','menue-klein',990,990,925,7,400),
 ('c0570000-0000-4000-8002-000000000004','c0570000-0000-4000-8000-000000000001','Salat','salat',500,500,467,7,null);
insert into public.product_bundles(tenant_id,product_id) values ('c0570000-0000-4000-8000-000000000001','c0570000-0000-4000-8002-000000000003');
create function pc.formula(p_user uuid, p_tenant uuid, p_settings text, p_keep boolean default true) returns text language sql as $$
  select pc.run('authenticated', p_user, format('select public.set_price_formula_v1(%L,%L::jsonb,''admin_ui'')::text', p_tenant, p_settings), p_keep) $$;
create function pc.basis(p_user uuid, p_tenant uuid) returns text language sql as $$
  select pc.run('authenticated', p_user, format('select public.usta_price_basis_v1(%L)::text', p_tenant)) $$;

-- F-01 grants: both RPCs for authenticated only; the new columns are not writable by API roles (the table stays read-only).
do $$ declare r text; f text; begin
 foreach f in array array['public.set_price_formula_v1(uuid,jsonb,text)','public.usta_price_basis_v1(uuid)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
 end loop;
 foreach r in array array['anon','authenticated'] loop
  assert not has_column_privilege(r,'public.tenant_calculation_settings','price_factor','update'),r||' updates price_factor';
  assert not has_column_privilege(r,'public.tenant_calculation_settings','price_fee_percent','insert'),r||' inserts price_fee_percent';
 end loop;
 assert pc.run('anon',null,format('select public.usta_price_basis_v1(%L)::text',pc.t(1)))='ERR:42501','anon basis';
 raise notice 'PASS F-01 grants: set_price_formula_v1 and usta_price_basis_v1 for authenticated only, columns not writable by API roles';
end $$;

-- F-02 basis: owners and admins get the formula (defaults 3 and 7 % without a setting) and the net cost per product:
-- the food cost, else the purchase price; a menu only with its own food cost; a product without a cost is left out.
-- Staff, cashier, kitchen, driver and other tenants are refused; no amounts leak across tenants.
do $$ declare v jsonb; k text; begin
 update public.tenant_calculation_settings set price_factor = 3, price_fee_percent = 7 where tenant_id = pc.t(1);
 foreach k in array array['owner','admin'] loop
  v := pc.basis(pc.u(k),pc.t(1))::jsonb;
  assert v->'priceFactor' = '3' or (v->>'priceFactor')::numeric = 3,k||' factor '||v;
  assert (v->>'priceFeePercent')::numeric = 7,k||' fee '||v;
  assert v->'costs' = jsonb_build_array(
    jsonb_build_object('productId',pc.p('01'),'costNetCents',70,'source','purchase','costGrossCents',null),
    jsonb_build_object('productId',pc.p('02'),'costNetCents',220,'source','food','costGrossCents',null)),k||' costs '||v;
 end loop;
 v := pc.basis(pc.u('owner2'),pc.t(2))::jsonb;
 assert (v->>'priceFactor')::numeric = 3 and (v->>'priceFeePercent')::numeric = 7,'defaults without a row '||v;
 assert jsonb_array_length(v->'costs') = 1 and v->'costs'->0->>'productId' = pc.p('11')::text,'tenant two only '||v;
 foreach k in array array['staff','cashier','kitchen','driver','owner2'] loop
  assert pc.basis(pc.u(k),pc.t(1))='ERR:42501',k||' reads the basis of tenant one';
 end loop;
 -- With its own food cost the menu counts.
 update public.products set food_cost_net_cents = 380 where id = pc.p('03');
 v := pc.basis(pc.u('owner'),pc.t(1))::jsonb;
 assert v->'costs' @> jsonb_build_array(jsonb_build_object('productId',pc.p('03'),'costNetCents',380,'source','food')),'menu with own food cost '||v;
 assert not (v->'costs' @> jsonb_build_array(jsonb_build_object('productId',pc.p('04')))),'no cost, no row';
 update public.products set food_cost_net_cents = null where id = pc.p('03');
 raise notice 'PASS F-02 basis: formula with defaults, food cost else purchase price, menus only with own food cost, owners and admins only';
end $$;

-- F-03 set_price_formula_v1: owner and admin set factor and fee, audited as calculation.price_formula_updated with the
-- defaults as the previous value; the same values again write nothing; a new row keeps the payment fee and target of
-- the calculation view (and set_calculation_settings_v1 keeps the formula); other roles, other tenants, a suspended
-- tenant and invalid values are refused.
do $$ declare v text; c text; k text; begin
 delete from public.tenant_calculation_settings where tenant_id = pc.t(2);
 -- The defaults: nothing written.
 v := pc.formula(pc.u('owner2'),pc.t(2),'{"priceFactor": 3, "priceFeePercent": 7}');
 assert v::jsonb='{"priceFactor": 3, "priceFeePercent": 7}','defaults '||v;
 assert not exists (select 1 from public.tenant_calculation_settings where tenant_id=pc.t(2)),'defaults wrote a row';
 v := pc.formula(pc.u('owner2'),pc.t(2),'{"priceFactor": 3.5, "priceFeePercent": 5.25}');
 assert (select price_factor||'/'||price_fee_percent||'/'||payment_fee_percent||'/'||coalesce(target_margin_percent::text,'-') from public.tenant_calculation_settings where tenant_id=pc.t(2))
  ='3.50/5.25/0.00/-','stored with the calculation defaults';
 assert (select count(*) from public.tenant_admin_audit_events where action='calculation.price_formula_updated' and target=pc.t(2)::text and actor_role='owner'
   and previous='{"priceFactor": 3, "priceFeePercent": 7}' and next='{"priceFactor": 3.5, "priceFeePercent": 5.25}')=1,'audit';
 perform pc.formula(pc.u('owner2'),pc.t(2),'{"priceFactor": 3.50, "priceFeePercent": 5.25}');
 assert (select count(*) from public.tenant_admin_audit_events where action='calculation.price_formula_updated' and target=pc.t(2)::text)=1,'no change audited';
 -- Tenant one has a row from C-06 (payment fee 1,50 %): the formula leaves it, and the settings leave the formula.
 perform pc.formula(pc.u('admin'),pc.t(1),'{"priceFactor": 2.8, "priceFeePercent": 0}');
 assert (select price_factor||'/'||price_fee_percent||'/'||payment_fee_percent from public.tenant_calculation_settings where tenant_id=pc.t(1))='2.80/0.00/1.50','admin, payment fee kept';
 perform pc.settings(pc.u('owner'),pc.t(1),'{"paymentFeePercent": 1.2, "targetMarginPercent": 60}');
 assert (select price_factor||'/'||price_fee_percent||'/'||payment_fee_percent from public.tenant_calculation_settings where tenant_id=pc.t(1))='2.80/0.00/1.20','formula kept';
 assert (pc.basis(pc.u('owner'),pc.t(1))::jsonb->>'priceFactor')::numeric = 2.8,'basis follows the setting';
 foreach k in array array['staff','cashier','kitchen','driver','owner2'] loop
  assert pc.formula(pc.u(k),pc.t(1),'{"priceFactor": 4, "priceFeePercent": 7}')='ERR:42501',k||' writes the formula';
 end loop;
 assert pc.formula(pc.u('suspended'),pc.t(3),'{"priceFactor": 4, "priceFeePercent": 7}')='ERR:42501','suspended';
 foreach c in array array['{}','{"priceFactor": 3}','{"priceFactor": null, "priceFeePercent": 7}','{"priceFactor": 0.99, "priceFeePercent": 7}',
   '{"priceFactor": 20.01, "priceFeePercent": 7}','{"priceFactor": 3.333, "priceFeePercent": 7}','{"priceFactor": 3, "priceFeePercent": -1}',
   '{"priceFactor": 3, "priceFeePercent": 30.01}','{"priceFactor": 3, "priceFeePercent": "7"}','{"priceFactor": 3, "priceFeePercent": 7, "x": 1}'] loop
  assert pc.formula(pc.u('owner'),pc.t(1),c)='ERR:22023','accepted '||c;
 end loop;
 assert (select price_factor||'/'||price_fee_percent from public.tenant_calculation_settings where tenant_id=pc.t(1))='2.80/0.00','changed by refusals';
 raise notice 'PASS F-03 price formula for owners and admins only, audited per change, independent of the payment fee, invalid values refused';
end $$;
