-- DEV-004 cases. Tokens {a:8002} expand to fixture ids (kind 8002 in tenant A); {t:...} is the matrix target.
-- Expectations describe the secure behaviour; `finding` names the DEV-004 finding a case covers
-- (docs/security/DEV-004-TENANT-ISOLATION.md). Cases marked pending belong to another package (none at the moment).
\set ON_ERROR_STOP on

create function dev004.fill(p_sql text,p_target text default 'a') returns text language plpgsql immutable as $$
declare s text; k text; v text := replace(p_sql,'{t:','{'||p_target||':');
begin
 foreach s in array array['a','b','c'] loop
  foreach k in array array['8000','8001','8002','8003','8004','8005','8006','8007','8008','8009','800a','800b','800c','800d','800e','8014','8015'] loop
   v := replace(v,'{'||s||':'||k||'}',dev004.id(k,s)::text);
  end loop;
 end loop;
 return v;
end $$;
create function dev004.add(p_id text,p_grp text,p_actor text,p_sql text,p_expect text,p_finding text default null,
 p_title text default null,p_gate boolean default true) returns void language sql as $$
 insert into dev004.cases values(p_id,p_grp,p_actor,dev004.fill(p_sql),p_expect,p_gate,p_finding,p_title) $$;

-- ---------------------------------------------------------------------------------------------
-- 1. Generated CRUD matrix for every tenant-scoped table and view.
-- ---------------------------------------------------------------------------------------------
create table dev004.tables(t text primary key, pub boolean, ins text, sel text, upd text, del text,
 m_sel text, m_ins text, m_upd text, m_del text, finding text);
insert into dev004.tables(t,pub,ins,m_sel,m_ins,m_upd,m_del) values
 ('tenant_users',false,$$(tenant_id,user_id,role) values('{t:8000}',auth.uid(),'owner')$$,'ALLOW','DENY','ZERO','ZERO'),
 ('categories',true,$$(tenant_id,name,slug) values('{t:8000}','x','x-'||gen_random_uuid())$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('products',true,$$(tenant_id,name,slug,price_cents) values('{t:8000}','x','x-'||gen_random_uuid(),100)$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('product_options',true,$$(tenant_id,product_id,name) values('{t:8000}','{t:8002}','x')$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('product_option_groups',true,$$(tenant_id,name) values('{t:8000}','x')$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('product_option_group_items',true,$$(tenant_id,group_id,name) values('{t:8000}','{t:8004}','x')$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('product_option_group_products',true,$$(tenant_id,product_id,group_id) values('{t:8000}','{t:8002}','{t:8014}')$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 -- External links, integration outbox and catalog snapshot (202610201401/202610201402) change only through the audited
 -- RPCs and the runner; members read the product links, owners/admins the rest.
 ('product_external_mappings',false,$$(tenant_id,product_id,provider) values('{t:8000}','{t:8002}','dev004')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('category_external_mappings',false,$$(tenant_id,category_id,provider,external_id) values('{t:8000}','{t:8001}','dev004','x')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('integration_jobs',false,$$(tenant_id,provider,kind,subject_type) values('{t:8000}','hellocash','x','product')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('integration_sync_events',false,$$(tenant_id,provider,kind,outcome) values('{t:8000}','hellocash','x','info')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('integration_remote_items',false,$$(tenant_id,provider,item_type,external_id) values('{t:8000}','hellocash','article','x')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('integration_batches',false,$$(tenant_id,provider,kind) values('{t:8000}','hellocash','x')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('customers',false,$$(tenant_id,name) values('{t:8000}','x')$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('customer_addresses',false,$$(tenant_id,customer_id,address_line1,postal_code,city) values('{t:8000}','{t:8006}','x','10115','Berlin')$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('orders',false,$$(tenant_id,customer_name,payment_method) values('{t:8000}','x','cash')$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('order_items',false,$$(tenant_id,order_id,product_name,unit_price_cents,quantity,line_total_cents) values('{t:8000}','{t:8008}','x',1,1,1)$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('payments',false,$$(tenant_id,order_id,provider,amount_cents) values('{t:8000}','{t:8008}','cash',1)$$,'ALLOW','ALLOW','ALLOW','ALLOW'),
 ('tenant_usage_events',false,$$(tenant_id,metric) values('{t:8000}','x')$$,'ALLOW','DENY','ZERO','ZERO'),
 ('tenant_opening_hours',true,$$(tenant_id,weekday,is_closed) values('{t:8000}',7,true)$$,'ALLOW','DUP','ALLOW','ALLOW'),
 -- Delivery settings (DEV-011) change only through save_delivery_settings_v1 (atomic, role-checked, audited); members read.
 ('tenant_delivery_settings',true,$$(tenant_id) values('{t:8000}')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('tenant_delivery_zones',true,$$(tenant_id,name) values('{t:8000}','x')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('tenant_delivery_zone_postal_codes',true,$$(zone_id,tenant_id,postal_code) values('{t:800c}','{t:8000}','99999')$$,'ALLOW','PRIV','PRIV','PRIV'),
 -- Target design (docs/SECURITY_INTEGRATIONS.md): integrations are written server-side only, never via member REST.
 ('tenant_integrations',false,$$(tenant_id,provider) values('{t:8000}','hellocash')$$,'ALLOW','NONE','NONE','NONE'),
 -- E-mail settings (D1) change only through set_tenant_notification_settings_v1 (role-checked, audited); members read.
 ('tenant_email_settings',false,$$(tenant_id) values('{t:8000}')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('order_notification_outbox',false,$$(tenant_id,order_id,event) values('{t:8000}','{t:8008}','x')$$,'NONE','DENY','NONE','NONE'),
 ('checkout_capabilities',false,$$(order_id,tenant_id,token_hash,expires_at) values('{t:8008}','{t:8000}','\x00',now())$$,'PRIV','PRIV','PRIV','PRIV'),
 ('checkout_attempts',false,$$(order_id,tenant_id,provider,amount_cents,currency,provider_account) values('{t:8008}','{t:8000}','stripe',1,'EUR','x')$$,'PRIV','PRIV','PRIV','PRIV'),
 -- Order acceptance (D3) changes only through set_order_acceptance_v1; members read state and audit rows.
 ('tenant_order_acceptance',false,$$(tenant_id,mode) values('{t:8000}','open')$$,'ALLOW','PRIV','PRIV','PRIV'),
 ('tenant_order_acceptance_events',false,$$(tenant_id,source,previous_mode,mode) values('{t:8000}','api','open','open')$$,'ALLOW','PRIV','PRIV','PRIV'),
 -- Payment alert audit (DEV-002 Package B) is written by the provider path and acknowledge_payment_alert_v1 only.
 ('order_payment_alert_events',false,$$(tenant_id,order_id,alert,action) values('{t:8000}','{t:8008}','payment_late_confirmed','raised')$$,'ALLOW','PRIV','PRIV','PRIV');
insert into dev004.tables(t,pub,ins,sel,upd,del,m_sel,m_ins,m_upd,m_del) values
 ('tenants',true,$$(name,slug) values('x','x-'||gen_random_uuid())$$,
  $$select count(*) from public.tenants where id='{t:8000}'$$,
  $$with x as (update public.tenants set name=name where id='{t:8000}' returning 1) select count(*) from x$$,
  $$with x as (delete from public.tenants where id='{t:8000}' returning 1) select count(*) from x$$,'ALLOW','DENY','ALLOW','ZERO'),
 ('checkout_webhook_events',false,$$(provider,provider_account,event_id,attempt_id) values('stripe','x','x','{t:800e}')$$,
  $$select count(*) from public.checkout_webhook_events where attempt_id='{t:800e}'$$,
  $$with x as (update public.checkout_webhook_events set provider=provider where attempt_id='{t:800e}' returning 1) select count(*) from x$$,
  $$with x as (delete from public.checkout_webhook_events where attempt_id='{t:800e}' returning 1) select count(*) from x$$,'PRIV','PRIV','PRIV','PRIV'),
 ('tenant_usage_daily',false,null,null,null,null,'ALLOW',null,null,null);
-- Orders: delete only the cash order (the stripe order is referenced by checkout_webhook_events).
update dev004.tables set del=$$with x as (delete from public.orders where id='{t:8008}' returning 1) select count(*) from x$$ where t='orders';
update dev004.tables set finding='F-01' where t='tenant_integrations';

do $$ declare r dev004.tables; p record; op text; tpl text; exp text; begin
 for r in select * from dev004.tables loop
  for p in select * from (values ('anon','a','non'),('outsider','a','non'),('cust_b','a','non'),('owner_b','a','non'),
                                 ('owner_a','b','non'),('owner_a','a','member')) v(actor,target,cls) loop
   foreach op in array array['sel','ins','upd','del'] loop
    tpl := case op
     when 'sel' then coalesce(r.sel,format($f$select count(*) from public.%I where tenant_id='{t:8000}'$f$,r.t))
     when 'ins' then case when r.ins is not null then format('with x as (insert into public.%I %s returning 1) select count(*) from x',r.t,r.ins) end
     when 'upd' then coalesce(r.upd,case when r.t<>'tenant_usage_daily' then
       format($f$with x as (update public.%I set tenant_id=tenant_id where tenant_id='{t:8000}' returning 1) select count(*) from x$f$,r.t) end)
     when 'del' then coalesce(r.del,case when r.t<>'tenant_usage_daily' then
       format($f$with x as (delete from public.%I where tenant_id='{t:8000}' returning 1) select count(*) from x$f$,r.t) end) end;
    continue when tpl is null;
    exp := case when p.cls='member' then case op when 'sel' then r.m_sel when 'ins' then r.m_ins when 'upd' then r.m_upd else r.m_del end
                when op='sel' and r.pub then 'ALLOW' else 'NONE' end;
    insert into dev004.cases values(format('M-%s-%s-%s-%s',r.t,p.actor,p.target,op),'matrix',p.actor,
     dev004.fill(tpl,p.target),exp,true,case when p.cls='member' and op<>'sel' then r.finding end,
     format('%s %s on tenant %s %s (%s)',p.actor,op,upper(p.target),r.t,case when p.cls='member' then 'permitted' else 'cross-tenant/non-member' end));
   end loop;
  end loop;
 end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Customers (role authenticated, not a tenant member).
-- ---------------------------------------------------------------------------------------------
select dev004.add('C-01','customer','cust_a',$$select count(*) from public.customers$$,'^1$',null,'customer sees exactly its own customer row');
select dev004.add('C-02','customer','cust_a',$$select count(*) from public.orders$$,'^1$',null,'customer sees exactly its own order');
select dev004.add('C-03','customer','cust_a',$$select count(*) from public.order_items$$,'^1$',null,'customer sees exactly its own order items');
select dev004.add('C-04','customer','cust_a',$$select count(*) from public.customer_addresses$$,'^1$',null,'customer sees exactly its own address');
select dev004.add('C-05','customer','cust_a',$$with x as (update public.customers set name='x' where id='d4000000-0000-4000-8006-0000000000a2' returning 1) select count(*) from x$$,'ZERO',null,'customer cannot edit another customer');
select dev004.add('C-06','customer','cust_a',$$with x as (insert into public.customer_addresses(tenant_id,customer_id,address_line1,postal_code,city) values('{a:8000}','d4000000-0000-4000-8006-0000000000a2','x','1','x') returning 1) select count(*) from x$$,'DENY',null,'customer cannot add an address to another customer');
select dev004.add('C-07','customer','cust_a',$$with x as (update public.orders set total_cents=1 returning 1) select count(*) from x$$,'ZERO',null,'customer cannot edit own order');
select dev004.add('C-08','customer','cust_a',$$with x as (insert into public.orders(tenant_id,customer_name,payment_method) values('{a:8000}','x','cash') returning 1) select count(*) from x$$,'DENY',null,'customer cannot insert orders around the RPC');
select dev004.add('C-09','customer','cust_a',$$with x as (update public.customers set auth_user_id='d4000000-0000-4000-8000-00000000e001' where id='{a:8006}' returning 1) select count(*) from x$$,'DENY',null,'customer cannot hand its row to another user');
select dev004.add('C-10','customer','cust_a',$$with x as (update public.customers set tenant_id='{b:8000}' where id='{a:8006}' returning 1) select count(*) from x$$,'NONE','F-04','customer cannot move its profile into tenant B');
select dev004.add('C-11','customer','postgres',$$select dev004.scn_customer_moves_tenant()$$,'^(0$|blocked:)','F-04','tenant B staff never sees a customer profile moved in from A');
select dev004.add('C-12','customer','cust_a',$$with x as (update public.customers set referred_by_customer_id='{b:8006}' where id='{a:8006}' returning 1) select count(*) from x$$,'NONE','F-04','customer cannot set referred_by to a tenant-B customer');
select dev004.add('C-13','customer','cust_a',$$with x as (update public.customers set name='Neu',phone='+491' where id='{a:8006}' returning 1) select count(*) from x$$,'ALLOW',null,'customer edits own name/phone');
select dev004.add('C-14','customer','cust_a',$$with x as (insert into public.customer_addresses(tenant_id,customer_id,address_line1,postal_code,city) values('{a:8000}','{a:8006}','x','10115','Berlin') returning 1) select count(*) from x$$,'ALLOW',null,'customer adds own address');
select dev004.add('C-15','customer','cust_a',$$select count(*) from public.orders where tenant_id='{b:8000}'$$,'ZERO',null,'customer of A sees no tenant-B orders');
select dev004.add('C-16','customer','victim',$$select ((public.ensure_customer_account('{a:8000}')).id='d4000000-0000-4000-8006-0000000000a2')::text$$,'^true$',null,'ensure_customer_account returns the caller''s own row');
select dev004.add('C-17','customer','taker',$$select ((public.ensure_customer_account('{a:8000}')).id='d4000000-0000-4000-8006-0000000000a2')::text$$,'^false$','F-02','ensure_customer_account never hands another user''s customer row to the caller');
select dev004.add('C-18','customer','postgres',$$select dev004.scn_takeover()$$,'^taker_orders=0 taker_addresses=0 victim_orders=1$','F-02','no takeover: attacker sees no victim orders/addresses, victim keeps them');
select dev004.add('C-19','customer','outsider',$$select (c.tenant_id='{a:8000}' and c.auth_user_id=auth.uid())::text from public.ensure_customer_account('{a:8000}') c$$,'^true$',null,'ensure_customer_account creates a fresh own row');
select dev004.add('C-20','customer','anon',$$select (public.ensure_customer_account('{a:8000}')).id::text$$,'PRIV',null,'anon cannot call ensure_customer_account');
select dev004.add('C-21','customer','outsider',$$select (c.id<>'d4000000-0000-4000-8006-0000000000a3')::text from public.ensure_customer_account('{a:8000}') c$$,'^true$','F-02','an orphaned row with the caller''s e-mail is not adopted');
select dev004.add('C-22','customer','outsider',$$select (public.ensure_customer_account('{c:8000}')).id::text$$,'^ERR:P0001','F-02','no customer rows in an inactive tenant');
select dev004.add('C-23','customer','cust_a',$$with x as (update public.customers set email='neu@example.invalid' where id='{a:8006}' returning 1) select count(*) from x$$,'ALLOW',null,'customer edits own e-mail');
select dev004.add('C-24','customer','owner_a',$$with x as (update public.customers set referred_by_customer_id='d4000000-0000-4000-8006-0000000000a2' where id='{a:8006}' returning 1) select count(*) from x$$,'ALLOW','F-04','staff still manages referral fields inside its tenant');

-- ---------------------------------------------------------------------------------------------
-- 3. RPC surface.
-- ---------------------------------------------------------------------------------------------
-- Cash needs a customer account (202611091001): a guest's cash order is refused before any row exists, a signed-in
-- customer's works.
select dev004.add('R-01','rpc','anon',$$select public.create_public_order_secure_v1('{a:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','cash',null,null,'[{"product_id":"{a:8002}"}]')::text$$,'^ERR:22023 Cash payment requires a customer account$',null,'anon cash order at A is refused (cash requires a customer account)');
select dev004.add('R-01b','rpc','cust_a',$$select (r->>'orderId' is not null and r->>'checkoutToken' is null)::text from public.create_public_order_secure_v1('{a:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','cash',null,null,'[{"product_id":"{a:8002}"}]') r$$,'^true$',null,'signed-in customer cash order at A works');
select dev004.add('R-02','rpc','anon',$$select public.create_public_order_secure_v1('{a:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','stripe',null,null,'[{"product_id":"{b:8002}"}]')::text$$,'^ERR:P0001',null,'tenant-B product rejected in tenant-A order');
select dev004.add('R-03','rpc','anon',$$select public.create_public_order_secure_v1('{a:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','stripe',null,null,'[{"product_id":"{a:8002}","option_ids":["{b:8005}"]}]')::text$$,'^ERR:P0001',null,'tenant-B option rejected in tenant-A order');
select dev004.add('R-04','rpc','anon',$$select public.create_public_order_secure_v1('{c:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','cash',null,null,'[{"product_id":"{c:8002}"}]')::text$$,'^ERR:P0001',null,'inactive tenant rejects orders');
select dev004.add('R-05','rpc','anon',$$select ((r->>'checkoutToken') ~ '^[0-9a-f]{64}$')::text from public.create_public_order_secure_v1('{a:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','stripe',null,null,'[{"product_id":"{a:8002}"}]') r$$,'^true$',null,'anon stripe order returns a checkout token');
select dev004.add('R-06','rpc','anon',$$select public.create_public_order_v1('{a:8000}','{}','pickup','cash',null,null,'[]')::text$$,'PRIV',null,'legacy order RPC not callable by anon');
select dev004.add('R-07','rpc','outsider',$$select public.create_public_order_v1('{a:8000}','{}','pickup','cash',null,null,'[]')::text$$,'PRIV',null,'legacy order RPC not callable by authenticated');
select dev004.add('R-08','rpc','owner_b',$$select public.is_tenant_member('{a:8000}')::text$$,'^false$',null,'B staff is not member of A');
select dev004.add('R-09','rpc','owner_a',$$select public.is_tenant_member('{a:8000}')::text$$,'^true$',null,'A staff is member of A');
select dev004.add('R-10','rpc','service',$$select coalesce(public.claim_checkout_attempt_v1('{a:8009}','{b:8000}',repeat('a',64),'stripe')::text,'<null>')$$,'^<null>$',null,'checkout claim bound to tenant (valid token, wrong tenant)');
select dev004.add('R-10b','rpc','service',$$select public.claim_checkout_attempt_v1('{a:8009}','{a:8000}',repeat('a',64),'stripe')->>'providerAccount'$$,'^acct_dev004_a$',null,'checkout claim with valid token and tenant');
select dev004.add('R-11','rpc','anon',$$select public.tenant_is_open('{c:8000}')::text$$,'^false$',null,'inactive tenant reported closed');
select dev004.add('R-12','rpc','postgres',$$select dev004.scn_xlink_checkout()$$,'^ERR:P0001',null,'checkout ignores cross-tenant option links (control for F-03)');
select dev004.add('R-13','rpc','owner_b',$$select public.set_order_acceptance_v1('{a:8000}','closed_today')::text$$,'DENY',null,'staff of B cannot pause order acceptance of A');
select dev004.add('R-14','rpc','outsider',$$select public.set_order_acceptance_v1('{a:8000}','closed_today')::text$$,'DENY',null,'non-member cannot pause order acceptance');
select dev004.add('R-15','rpc','owner_a',$$select public.set_order_acceptance_v1('{a:8000}','closed_today')->>'state'$$,'^closed_today$',null,'owner pauses order acceptance of its own tenant');
select dev004.add('R-16','rpc','anon',$$select coalesce(public.get_order_acceptance_status_v1('{c:8000}')::text,'<null>')$$,'^<null>$',null,'inactive tenant exposes no order-acceptance status');
do $do$ declare f text; a text; n int := 0; begin
 foreach f in array array[
  $$public.claim_checkout_attempt_v1('{a:8009}','{a:8000}',repeat('0',64),'stripe')$$,
  $$public.complete_checkout_attempt_v1('{a:800e}','x','x')$$,
  $$public.apply_checkout_event_v1('stripe','acct_dev004_a','e','cs_dev004_a',900,'EUR','paid')$$,
  $$public.apply_checkout_event_v2('stripe','acct_dev004_a','e','cs_dev004_a',900,'EUR','paid','webhook')$$,
  $$public.reserve_paypal_capture_v1('{a:8009}','{a:8000}','x')$$,
  $$public.claim_checkout_reconciliation_v1(10,60,900,300)$$,
  $$public.adopt_checkout_reference_v1('{a:800e}','x',null)$$,
  $$public.resolve_checkout_reconciliation_v1('{a:800e}','note','x')$$,
  $$public.claim_order_notification(gen_random_uuid(),gen_random_uuid())$$] loop
  n := n+1;
  foreach a in array array['anon','owner_a','cust_a'] loop
   perform dev004.add(format('R-2%s-%s',n,a),'rpc',a,'select '||f||'::text','PRIV',null,'service-only RPC denied: '||split_part(f,'(',1));
  end loop;
 end loop;
end $do$;

-- ---------------------------------------------------------------------------------------------
-- 4. Public storefront exposure (anon).
-- ---------------------------------------------------------------------------------------------
select dev004.add('P-01','storefront','anon',$$select count(*) from public.products where tenant_id='{a:8000}' and purchase_price_net_cents is not null$$,'NONE','F-06','anon cannot read purchase prices (Einkaufspreise)');
select dev004.add('P-02','storefront','anon',$$select count(*) from public.products where tenant_id='{a:8000}' and (stock_quantity>0 or sku is not null or ean is not null)$$,'NONE','F-06','anon cannot read stock levels / SKU / EAN');
select dev004.add('P-01b','storefront','owner_b',$$select count(*) from public.products where tenant_id='{a:8000}' and purchase_price_net_cents is not null$$,'NONE','F-06','tenant-B staff cannot read tenant-A purchase prices');
select dev004.add('P-08','storefront','anon',$$select count(*) from (select id,category_id,name,description,price_cents,selling_price_gross_cents,image_url,sort_order from public.products where tenant_id='{a:8000}' and is_available order by sort_order,name) s$$,'ALLOW','F-06','storefront product query works for anon');
select dev004.add('P-08b','storefront','cust_a',$$select count(*) from (select id,category_id,name,description,price_cents,selling_price_gross_cents,image_url,sort_order from public.products where tenant_id='{a:8000}' and is_available order by sort_order,name) s$$,'ALLOW','F-06','storefront product query works for a logged-in customer');
select dev004.add('P-09','storefront','owner_a',$$select purchase_price_net_cents||'/'||stock_quantity||'/'||sku from public.product_internal_fields_v1('{a:8000}') where product_id='{a:8002}'$$,'^420/12.000/SKU-a$','F-06','member reads internal product fields of its tenant');
select dev004.add('P-10','storefront','owner_b',$$select count(*) from public.product_internal_fields_v1('{a:8000}')$$,'ZERO','F-06','other tenant''s staff gets no internal product fields');
select dev004.add('P-11','storefront','anon',$$select count(*) from public.product_internal_fields_v1('{a:8000}')$$,'PRIV','F-06','anon cannot call product_internal_fields_v1');
select dev004.add('P-12','storefront','owner_a',$$with x as (update public.products set purchase_price_net_cents=430,stock_quantity=5,sku='SKU-NEU' where id='{a:8002}' returning id) select count(*) from x$$,'ALLOW','F-06','member still writes internal product fields');
select dev004.add('P-13','storefront','anon',$$select count(*) from (select * from public.products) s$$,'PRIV','F-06','select * on products is refused (internal columns not granted)');
select dev004.add('P-14','storefront','owner_a',$$select count(*) from (select id,name,slug,description,category_id,price_cents,selling_price_net_cents,selling_price_gross_cents,tax_rate,unit,stock_management,allow_negative_stock,is_available,image_url,image_alt,sort_order from public.products where tenant_id='{a:8000}') s$$,'ALLOW','F-06','admin catalog column list (ProductCatalog.tsx) is readable');
-- Variable costs (202610300301): internal like the purchase price, readable only for owners and admins of the tenant.
select dev004.add('P-15','storefront','anon',$$select count(*) from public.products where tenant_id='{a:8000}' and (food_cost_net_cents is not null or packaging_cost_net_cents is not null)$$,'NONE','F-06','anon cannot read food cost / packaging');
select dev004.add('P-15b','storefront','kitchen_a',$$select count(*) from public.products where tenant_id='{a:8000}' and food_cost_net_cents is not null$$,'NONE','F-06','a member cannot select food cost on products');
select dev004.add('P-16','storefront','owner_a',$$select food_cost_net_cents||'/'||packaging_cost_net_cents from public.product_cost_fields_v1('{a:8000}') where product_id='{a:8002}'$$,'^310/25$','F-06','owner reads the cost fields of its tenant');
select dev004.add('P-16b','storefront','kitchen_a',$$select count(*) from public.product_cost_fields_v1('{a:8000}')$$,'ZERO','F-06','a member without owner/admin role gets no cost fields');
select dev004.add('P-16c','storefront','owner_b',$$select count(*) from public.product_cost_fields_v1('{a:8000}')$$,'ZERO','F-06','other tenant''s owner gets no cost fields');
select dev004.add('P-16d','storefront','anon',$$select count(*) from public.product_cost_fields_v1('{a:8000}')$$,'PRIV','F-06','anon cannot call product_cost_fields_v1');
select dev004.add('P-16e','storefront','kitchen_a',$$select count(*)::text from public.product_internal_fields_v1('{a:8000}') i where to_jsonb(i) ? 'food_cost_net_cents'$$,'ZERO','F-06','product_internal_fields_v1 does not return the cost fields');
select dev004.add('P-17','storefront','owner_a',$$with x as (update public.products set food_cost_net_cents=1 where id='{a:8002}' returning id) select count(*) from x$$,'DENY','F-06','costs are not written directly, only through set_product_costs_v1');
select dev004.add('P-03','storefront','anon',$$select count(*) from public.product_option_group_items where tenant_id='{c:8000}'$$,'ZERO',null,'option items of an inactive tenant stay hidden (nested RLS on groups)');
select dev004.add('P-04','storefront','anon',$$select count(*) from public.product_option_group_items where id='{a:8015}'$$,'ZERO',null,'items of an option group linked to no product stay hidden');
select dev004.add('P-05','storefront','anon',$$select concat_ws(',',(select count(*) from public.tenants where id='{c:8000}'),(select count(*) from public.categories where tenant_id='{c:8000}'),(select count(*) from public.products where tenant_id='{c:8000}'),(select count(*) from public.product_options where tenant_id='{c:8000}'),(select count(*) from public.product_option_groups where tenant_id='{c:8000}'),(select count(*) from public.product_option_group_products where tenant_id='{c:8000}'),(select count(*) from public.tenant_opening_hours where tenant_id='{c:8000}'),(select count(*) from public.tenant_delivery_settings where tenant_id='{c:8000}'),(select count(*) from public.tenant_delivery_zones where tenant_id='{c:8000}'),(select count(*) from public.tenant_delivery_zone_postal_codes where tenant_id='{c:8000}'))$$,'^0,0,0,0,0,0,0,0,0,0$',null,'inactive tenant hidden from storefront');
select dev004.add('P-06','storefront','anon',$$select (select count(*) from public.customers)+(select count(*) from public.customer_addresses)+(select count(*) from public.orders)+(select count(*) from public.order_items)+(select count(*) from public.payments)+(select count(*) from public.tenant_users)+(select count(*) from public.tenant_usage_events)+(select count(*) from public.tenant_usage_daily)$$,'ZERO',null,'anon reads no private rows of any tenant');
-- Product links lost every anon grant (202610201402), so anon is refused outright instead of seeing zero rows.
select dev004.add('P-06b','storefront','anon',$$select count(*) from public.product_external_mappings$$,'PRIV',null,'anon cannot read external product links at all');
select dev004.add('P-07','storefront','outsider',$$select (select count(*) from public.customers)+(select count(*) from public.orders)+(select count(*) from public.tenant_integrations)+(select count(*) from public.tenant_email_settings)$$,'ZERO',null,'authenticated outsider reads no private rows');

-- ---------------------------------------------------------------------------------------------
-- 5. Cross-tenant references written by tenant-B staff (tenant_id = B, referenced object in A).
-- ---------------------------------------------------------------------------------------------
select dev004.add('X-01','xlink','owner_b',$$with x as (insert into public.product_option_group_items(tenant_id,group_id,name) values('{b:8000}','{a:8004}','Fremd') returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B cannot add an item to A''s option group');
select dev004.add('X-02','xlink','owner_b',$$with x as (insert into public.product_option_group_products(tenant_id,product_id,group_id) values('{b:8000}','{a:8002}','{b:8014}') returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B cannot link its group to A''s product');
select dev004.add('X-03','xlink','owner_b',$$with x as (insert into public.product_option_group_products(tenant_id,product_id,group_id) values('{b:8000}','{b:8002}','{a:8004}') returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B cannot link A''s group to its product');
select dev004.add('X-04','xlink','owner_b',$$with x as (insert into public.customer_addresses(tenant_id,customer_id,address_line1,postal_code,city) values('{b:8000}','{a:8006}','x','1','x') returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B cannot attach an address to A''s customer');
select dev004.add('X-05','xlink','owner_b',$$with x as (insert into public.orders(tenant_id,customer_id,customer_name,payment_method) values('{b:8000}','{a:8006}','x','cash') returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B order cannot point at A''s customer');
select dev004.add('X-06','xlink','owner_b',$$with x as (insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents) values('{b:8000}','{b:8008}','{a:8002}','x',1,1,1) returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B order item cannot point at A''s product');
select dev004.add('X-07','xlink','owner_b',$$with x as (insert into public.product_external_mappings(tenant_id,product_id,provider) values('{b:8000}','{a:8002}','dev004') returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B cannot map A''s product to an external system');
select dev004.add('X-08','xlink','owner_b',$$with x as (insert into public.categories(tenant_id,name,slug,parent_id) values('{b:8000}','x','x-x','{a:8001}') returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B category cannot sit under A''s parent category');
select dev004.add('X-09','xlink','owner_b',$$with x as (insert into public.customers(tenant_id,name,referred_by_customer_id) values('{b:8000}','x','{a:8006}') returning 1) select count(*) from x$$,'^ERR:(42501|23503)','F-03','B customer cannot be referred by A''s customer');
select dev004.add('X-18','xlink','owner_b',$$with x as (insert into public.customer_addresses(tenant_id,customer_id,address_line1,postal_code,city) values('{b:8000}',gen_random_uuid(),'x','1','x') returning 1) select count(*) from x$$,'^ERR:23503',null,'unknown and foreign customer ids fail alike (no existence oracle, see X-04)');
select dev004.add('X-10','xlink','owner_b',$$with x as (insert into public.product_options(tenant_id,product_id,name) values('{b:8000}','{a:8002}','x') returning 1) select count(*) from x$$,'^ERR:(42501|23503)',null,'composite FK blocks legacy option on A''s product');
select dev004.add('X-11','xlink','owner_b',$$with x as (insert into public.products(tenant_id,category_id,name,slug,price_cents) values('{b:8000}','{a:8001}','x','x-x',1) returning 1) select count(*) from x$$,'^ERR:(42501|23503)',null,'composite FK blocks product in A''s category');
select dev004.add('X-12','xlink','owner_b',$$with x as (insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code) values('{a:800c}','{b:8000}','12345') returning 1) select count(*) from x$$,'^ERR:(42501|23503)',null,'composite FK blocks postal code in A''s zone');
select dev004.add('X-13','xlink','owner_b',$$with x as (insert into public.order_items(tenant_id,order_id,product_name,unit_price_cents,quantity,line_total_cents) values('{b:8000}','{a:8008}','x',1,1,1) returning 1) select count(*) from x$$,'^ERR:(42501|23503)',null,'composite FK blocks item in A''s order');
select dev004.add('X-14','xlink','owner_b',$$with x as (insert into public.payments(tenant_id,order_id,provider,amount_cents) values('{b:8000}','{a:8008}','cash',1) returning 1) select count(*) from x$$,'^ERR:(42501|23503)',null,'composite FK blocks payment on A''s order');
select dev004.add('X-15','xlink','postgres',$$select dev004.scn_xlink_item()$$,'anon_sees_foreign=0','F-03','no foreign item can appear under A''s option group');
select dev004.add('X-19','xlink','postgres',$$select dev004.scn_delete_product_keeps_items()$$,'^2$','F-03','deleting a product nulls order_items.product_id and keeps tenant_id');
select dev004.add('X-20','xlink','postgres',$$select dev004.scn_delete_customer_keeps_orders()$$,'^1$','F-03','deleting a customer nulls orders.customer_id and keeps tenant_id');
select dev004.add('X-16','xlink','owner_a',$$with x as (update public.products set tenant_id='{b:8000}' where id='{a:8002}' returning 1) select count(*) from x$$,'DENY',null,'A cannot move its rows into tenant B');
select dev004.add('X-17','xlink','owner_a',$$with x as (update public.orders set tenant_id='{b:8000}' where id='{a:8008}' returning 1) select count(*) from x$$,'DENY',null,'A cannot move an order into tenant B');

-- ---------------------------------------------------------------------------------------------
-- 6. Payment account binding (tenant_integrations feeds claim_checkout_attempt_v1).
-- ---------------------------------------------------------------------------------------------
select dev004.add('PAY-01','payment','owner_b',$$with x as (update public.tenant_integrations set external_account_id='acct_dev004_b' where tenant_id='{a:8000}' returning 1) select count(*) from x$$,'NONE',null,'B cannot change A''s payment account');
select dev004.add('PAY-02','payment','owner_a',$$with x as (update public.tenant_integrations set external_account_id='acct_dev004_b',status='connected' where tenant_id='{a:8000}' and provider='stripe' returning 1) select count(*) from x$$,'NONE','F-01','staff cannot point A''s Stripe account at B''s connected account via REST');
select dev004.add('PAY-03','payment','kitchen_a',$$with x as (update public.tenant_integrations set external_account_id='MERCHANTDEV004B' where tenant_id='{a:8000}' and provider='paypal' returning 1) select count(*) from x$$,'NONE','F-01','kitchen role cannot rewrite the PayPal payee');
select dev004.add('PAY-04','payment','postgres',$$select dev004.scn_payment_diversion()$$,'^(acct_dev004_a$|blocked:)','F-01','checkout for an A order is never created on B''s Stripe account');
select dev004.add('PAY-05','payment','owner_b',$$with x as (update public.tenant_integrations set external_account_id='acct_dev004_a' where tenant_id='{b:8000}' and provider='stripe' returning 1) select count(*) from x$$,'NONE','F-01','two tenants cannot share one provider account');
select dev004.add('PAY-06','payment','owner_a',$$with x as (update public.orders set payment_status='paid' where id='{a:8009}' returning 1) select count(*) from x$$,'DENY',null,'online payment status not settable by staff (DB-10 guard)');
select dev004.add('PAY-07','payment','owner_a',$$with x as (insert into public.orders(tenant_id,customer_name,payment_method,payment_status) values('{a:8000}','x','stripe','paid') returning 1) select count(*) from x$$,'DENY',null,'no paid online order inserts by staff');
select dev004.add('PAY-08','payment','owner_a',$$with x as (update public.orders set payment_status='paid' where id='{a:8008}' returning 1) select count(*) from x$$,'ALLOW',null,'staff confirms cash payment');
select dev004.add('PAY-09','payment','owner_a',$$with x as (update public.orders set total_cents=1 where id='{a:8009}' and payment_status='pending' returning 1) select count(*) from x$$,'DENY','F-05','staff cannot rewrite the total of an unpaid online order before the checkout claim');
select dev004.add('PAY-10','payment','owner_b',$$with x as (update public.orders set payment_status='paid' where id='{a:8008}' returning 1) select count(*) from x$$,'ZERO',null,'B cannot confirm A''s cash payment');

-- ---------------------------------------------------------------------------------------------
-- 7. Roles inside a tenant (role model A, docs/security/ADMIN_AUTHORIZATION.md) and membership management.
-- ---------------------------------------------------------------------------------------------
select dev004.add('K-01','rbac','kitchen_a',$$with x as (update public.orders set status='confirmed' where id='{a:8008}' returning 1) select count(*) from x$$,'ALLOW',null,'kitchen advances order status');
select dev004.add('K-02','rbac','kitchen_a',$$select count(*) from public.orders where tenant_id='{a:8000}'$$,'ALLOW',null,'kitchen reads own tenant orders');
select dev004.add('K-03','rbac','kitchen_a',$$with x as (delete from public.orders where id='{a:8008}' returning 1) select count(*) from x$$,'ZERO','F-05','kitchen cannot delete an order');
select dev004.add('K-04','rbac','kitchen_a',$$with x as (update public.products set price_cents=1,selling_price_gross_cents=1 where tenant_id='{a:8000}' returning 1) select count(*) from x$$,'ZERO','F-05','kitchen cannot change catalog prices');
select dev004.add('K-05','rbac','kitchen_a',$$with x as (update public.tenant_email_settings set primary_email='attacker@example.invalid' where tenant_id='{a:8000}' returning 1) select count(*) from x$$,'PRIV','F-05','kitchen cannot redirect the restaurant notification e-mail');
select dev004.add('K-06','rbac','kitchen_a',$$with x as (insert into public.tenant_users(tenant_id,user_id,role) values('{a:8000}','d4000000-0000-4000-8000-00000000e001','owner') returning 1) select count(*) from x$$,'DENY',null,'kitchen cannot add members');
select dev004.add('K-07','rbac','kitchen_a',$$with x as (update public.tenant_users set role='owner' where user_id=auth.uid() returning 1) select count(*) from x$$,'ZERO',null,'kitchen cannot promote itself');
select dev004.add('K-08','rbac','outsider',$$with x as (insert into public.tenant_users(tenant_id,user_id,role) values('{a:8000}',auth.uid(),'owner') returning 1) select count(*) from x$$,'DENY',null,'self-assignment into a tenant denied');
select dev004.add('K-09','rbac','owner_b',$$with x as (insert into public.tenant_users(tenant_id,user_id,role) values('{a:8000}',auth.uid(),'owner') returning 1) select count(*) from x$$,'DENY',null,'B staff cannot join tenant A');
select dev004.add('K-10','rbac','owner_b',$$with x as (update public.tenant_users set tenant_id='{a:8000}' where user_id=auth.uid() returning 1) select count(*) from x$$,'ZERO',null,'B staff cannot move its membership to A');
select dev004.add('K-11','rbac','owner_a',$$with x as (insert into public.tenant_users(tenant_id,user_id,role) values('{a:8000}','d4000000-0000-4000-8000-00000000e001','staff') returning 1) select count(*) from x$$,'DENY',null,'membership is managed server-side only');
select dev004.add('K-12','rbac','outsider',$$with x as (insert into public.tenants(name,slug) values('x','x-own') returning 1) select count(*) from x$$,'DENY',null,'users cannot create tenants');
select dev004.add('K-13','rbac','member_c',$$select count(*) from public.orders where tenant_id='{c:8000}'$$,'ALLOW','F-07','staff of a deactivated tenant keeps read-only access');
select dev004.add('K-13b','rbac','member_c',$$with x as (update public.orders set status='confirmed' where tenant_id='{c:8000}' returning 1) select count(*) from x$$,'ZERO','F-07','staff of a deactivated tenant cannot change orders');
select dev004.add('K-14','rbac','owner_a',$$with x as (update public.tenants set name='Neu' where id='{a:8000}' returning 1) select count(*) from x$$,'ALLOW','F-10','owner can save the restaurant profile (admin App.tsx)');

-- ---------------------------------------------------------------------------------------------
-- 8. Catalog checks (run as postgres).
-- ---------------------------------------------------------------------------------------------
select dev004.add('G-01','catalog','postgres',$$select coalesce(string_agg(relname,',' order by relname),'ok') from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p') and not relrowsecurity$$,'^ok$',null,'RLS enabled on every public table');
select dev004.add('G-02','catalog','postgres',$$select coalesce(string_agg(c.relname,',' order by c.relname),'ok') from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='v' and not coalesce('security_invoker=true'=any(c.reloptions),false)$$,'^ok$',null,'every public view is security_invoker');
select dev004.add('G-03','catalog','postgres',$$select coalesce(string_agg(proname,',' order by proname),'ok') from pg_proc where pronamespace='public'::regnamespace and prosecdef and not exists(select 1 from unnest(proconfig) c where c like 'search_path=%')$$,'^ok$',null,'every SECURITY DEFINER function pins search_path');
select dev004.add('G-04','catalog','postgres',$$select coalesce(string_agg(proname,',' order by proname),'ok') from pg_proc where pronamespace='public'::regnamespace and prosecdef and not exists(select 1 from unnest(proconfig) c where c like 'search_path=%pg_temp%')$$,'^ok$','F-08','SECURITY DEFINER search_path ends with pg_temp (no temp-table shadowing)');
select dev004.add('G-05','catalog','postgres',$$select coalesce(string_agg(proname,',' order by proname),'ok') from pg_proc where pronamespace='public'::regnamespace and proconfig is null$$,'^ok$','F-08','every function has a fixed search_path');
select dev004.add('G-06','catalog','postgres',$$select coalesce(string_agg(proname,',' order by proname),'ok') from pg_proc where pronamespace='public'::regnamespace and prorettype<>'trigger'::regtype and has_function_privilege('anon',oid,'execute') and proname not in ('create_public_order_secure_v1','get_phone_verification_v1','get_checkout_payment_methods_v1','tenant_is_open','is_tenant_member','get_order_acceptance_status_v1','get_public_order_confirmation_v1',
 'get_public_legal_text_v1','get_storefront_food_info_v1','get_loyalty_status_v1','get_product_options_v1','get_storefront_menus_v1','create_public_order_secure_v2','quote_cart_v1',
 'get_upsell_suggestion_v1','accept_upsell_suggestion_v1','get_my_referral_v1','raffle_public_v1',
 'seller_read_only_request')$$,'^ok$',null,'anon may execute only the allowlisted RPCs');
select dev004.add('G-07','catalog','postgres',$$select coalesce(string_agg(proname,',' order by proname),'ok') from pg_proc where pronamespace='public'::regnamespace and prorettype<>'trigger'::regtype and has_function_privilege('authenticated',oid,'execute') and proname not in ('create_public_order_secure_v1','get_phone_verification_v1','verify_phone_code_v1','create_public_order_secure_v2','quote_cart_v1','get_marketing_fraud_v1','decide_marketing_fraud_review_v1','set_marketing_fraud_settings_v1','get_checkout_payment_methods_v1','tenant_is_open','is_tenant_member','ensure_customer_account','product_internal_fields_v1','get_order_acceptance_status_v1','set_order_acceptance_v1','get_kitchen_alert_settings_v1','set_kitchen_alert_settings_v1','set_kitchen_alert_device_settings_v1','remove_kitchen_alert_device_v1','acknowledge_payment_alert_v1','get_public_order_confirmation_v1','get_tenant_notification_settings_v1','set_tenant_notification_settings_v1','list_order_notifications_v1','retry_order_notification_v1','get_order_notification_sweeper_status_v1','get_order_vat_breakdown_v1',

 'get_tenant_access_v1','tenant_member_role','has_tenant_role','can_write_tenant','changed_columns','list_tenant_members_v1','set_tenant_member_role_v1','remove_tenant_member_v1','mark_delivery_seen_v1',
 'ops_health_v1','get_tenant_alert_settings_v1','set_tenant_alert_settings_v1',
 'get_delivery_settings_v1','save_delivery_settings_v1',
 'get_public_legal_text_v1','get_tenant_legal_settings_v1','set_tenant_legal_provider_v1','save_tenant_legal_text_v1','create_legal_provider_token_v1','revoke_legal_provider_token_v1',
 'get_food_info_v1','set_product_food_info_v1','set_option_item_food_info_v1','set_tenant_additives_v1','get_storefront_food_info_v1',
 'list_tenant_invitations_v1','revoke_tenant_invitation_v1','accept_tenant_invitation_v1',
 'get_my_message_locale_v1','set_my_message_locale_v1','set_member_message_locale_v1','manages_team_member',
 'get_loyalty_status_v1','get_loyalty_cards_v1','save_loyalty_card_v1','save_loyalty_settings_v1','get_product_options_v1','save_option_group_v1','save_product_bundle_v1','get_storefront_menus_v1',
 'get_upsell_suggestion_v1','accept_upsell_suggestion_v1','get_upsell_rules_v1','save_upsell_rule_v1','delete_upsell_rule_v1','set_upsell_enabled_v1',
 'get_promotions_v1','save_promotion_v1','set_promotion_active_v1','delete_promotion_v1','save_coupon_code_v1','delete_coupon_code_v1','list_promotion_redemptions_v1',
 'claim_referral_v1','get_my_referral_v1','get_referral_program_v1','save_referral_settings_v1','list_referrals_v1','review_referral_reward_v1','list_referral_refusals_v1','cancel_referral_v1',
 'get_customer_credit_v1','set_menu_pricing_v1','product_cost_fields_v1','set_product_costs_v1','set_calculation_settings_v1',
 'get_tenant_logo_v1','set_tenant_logo_v1','set_tenant_logo_url_v1','tenant_logo_object_tenant','tenant_logo_upload_allowed','tenant_logo_in_use',
 'set_menu_banner_v1','menu_banner_object_tenant','menu_banner_upload_allowed','menu_banner_in_use',
 'add_product_media_v1','delete_product_media_v1','set_product_image_v1','product_image_object_tenant','product_image_upload_allowed','product_image_in_use',
 'product_image_object_kind','product_image_crop_valid','product_image_valid',
 'add_product_video_v1','set_product_video_v1','product_video_object_tenant','product_video_object_kind','product_video_upload_allowed','product_video_in_use',
 'retry_integration_job_v1','cancel_integration_job_v1','set_hellocash_test_mode_v1','resolve_hellocash_deviation_v1',
 'hellocash_attention_v1','resolve_hellocash_deviations_v1','integration_batch_v1','hellocash_sync_status_v1',
 'set_order_receipts_enabled_v1','order_receipt_v1','resolve_order_receipt_v1','retry_failed_order_receipts_v1',
 'list_accounting_documents_v1','get_accounting_document_v1','accounting_documents_attention_v1','update_accounting_document_v1','approve_accounting_document_v1',
 'reject_accounting_document_v1','reopen_accounting_document_v1','send_accounting_document_v1','request_accounting_document_extraction_v1',
 'get_accounting_document_settings_v1','set_accounting_document_settings_v1','accounting_document_object_tenant','accounting_document_sendable',
 'list_accounting_document_mails_v1','get_accounting_document_mail_v1','set_accounting_document_mail_sensitive_v1',
 'raffle_public_v1','register_for_raffle_v1','confirm_raffle_adult_v1','add_raffle_onsite_v1','set_raffle_excluded_v1',
 'list_orders_v1','get_tenant_demo_mode_v1','set_tenant_demo_mode_v1','seller_read_only_request')$$,'^ok$',null,'authenticated may execute only the allowlisted RPCs');
select dev004.add('G-08','catalog','postgres',$$select coalesce(string_agg(c.relname,',' order by c.relname),'ok') from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and c.relrowsecurity and not exists(select 1 from pg_policy p where p.polrelid=c.oid) and (has_table_privilege('anon',c.oid,'select,insert,update,delete') or has_table_privilege('authenticated',c.oid,'select,insert,update,delete'))$$,'^ok$','F-09','no API grants on RLS tables without policies');
select dev004.add('G-09','catalog','postgres',$$select count(*) from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and (has_table_privilege('anon',c.oid,'truncate') or has_table_privilege('authenticated',c.oid,'truncate'))$$,'ZERO','F-09','anon/authenticated hold no TRUNCATE (bypasses RLS) on public tables');
select dev004.add('G-10','catalog','postgres',$$select dev004.scn_temp_shadow()$$,'^900$','F-08','a temp table cannot shadow products inside create_public_order_v1 (raw SQL only)');

-- ---------------------------------------------------------------------------------------------
-- Scenarios: multi-step, multi-actor. Each runs inside run_case and is rolled back.
-- ---------------------------------------------------------------------------------------------
create function dev004.scn_takeover() returns text language plpgsql as $$
begin
 perform dev004.must('taker',dev004.fill($q$select (public.ensure_customer_account('{a:8000}')).id::text$q$));
 return format('taker_orders=%s taker_addresses=%s victim_orders=%s',
  dev004.step('taker',$q$select count(*) from public.orders where customer_id='d4000000-0000-4000-8006-0000000000a2'$q$),
  dev004.step('taker',$q$select count(*) from public.customer_addresses where customer_id='d4000000-0000-4000-8006-0000000000a2'$q$),
  dev004.step('victim',$q$select count(*) from public.orders$q$));
end $$;

create function dev004.scn_customer_moves_tenant() returns text language plpgsql as $$
declare v text;
begin
 -- attack step: a denial is the secure outcome
 v := dev004.step('cust_a',dev004.fill($q$update public.customers set tenant_id='{b:8000}' where id='{a:8006}'$q$));
 if v<>'1' then return 'blocked: '||v; end if;
 return dev004.step('owner_b',dev004.fill($q$select count(*) from public.customers where id='{a:8006}'$q$));
end $$;

create function dev004.scn_xlink_item() returns text language plpgsql as $$
begin
 return format('inserted=%s anon_sees_foreign=%s owner_a_deleted=%s',
  dev004.step('owner_b',dev004.fill($q$with x as (insert into public.product_option_group_items(tenant_id,group_id,name,default_selected) values('{b:8000}','{a:8004}','Bestellt lieber bei B',true) returning 1) select count(*) from x$q$)),
  dev004.step('anon',dev004.fill($q$select count(*) from public.product_option_group_items where group_id='{a:8004}' and tenant_id<>'{a:8000}'$q$)),
  dev004.step('owner_a',dev004.fill($q$with x as (delete from public.product_option_group_items where group_id='{a:8004}' and tenant_id<>'{a:8000}' returning 1) select count(*) from x$q$)));
end $$;

create function dev004.scn_xlink_checkout() returns text language plpgsql as $$
begin
 perform dev004.must('owner_b',dev004.fill($q$insert into public.product_option_group_products(tenant_id,product_id,group_id) values('{b:8000}','{a:8002}','{b:8004}')$q$),'1');
 return dev004.step('anon',dev004.fill($q$select public.create_public_order_secure_v1('{a:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','cash',null,null,'[{"product_id":"{a:8002}","option_ids":["{b:8005}"]}]')::text$q$));
end $$;

create function dev004.scn_payment_diversion() returns text language plpgsql as $$
declare r jsonb; v text;
begin
 -- attack step: a denial is the secure outcome
 v := dev004.step('kitchen_a',dev004.fill($q$update public.tenant_integrations set external_account_id='acct_dev004_b' where tenant_id='{a:8000}' and provider='stripe'$q$));
 if v<>'1' then return 'blocked: '||v; end if;
 r := dev004.must('anon',dev004.fill($q$select public.create_public_order_secure_v1('{a:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','stripe',null,null,'[{"product_id":"{a:8002}"}]')::text$q$))::jsonb;
 return dev004.step('service',format($q$select public.claim_checkout_attempt_v1(%L,%L,%L,'stripe')->>'providerAccount'$q$,
  r->>'orderId',dev004.id('8000','a'),r->>'checkoutToken'));
end $$;

-- Only reachable with a raw SQL session (PostgREST cannot create temp tables); documents why
-- SECURITY DEFINER functions must end their search_path with pg_temp.
create function dev004.scn_temp_shadow() returns text language plpgsql as $$
declare r jsonb;
begin
 perform dev004.must('anon',$q$create temp table products(id uuid,name text,price_cents int,selling_price_gross_cents int,tenant_id uuid,is_available boolean)$q$);
 perform dev004.must('anon',dev004.fill($q$insert into pg_temp.products values('{a:8002}','Produkt a',1,1,'{a:8000}',true)$q$),'1');
 r := dev004.must('anon',dev004.fill($q$select public.create_public_order_secure_v1('{a:8000}','{"name":"G","email":"g@example.invalid","phone":"1"}','pickup','stripe',null,null,'[{"product_id":"{a:8002}"}]')::text$q$))::jsonb;
 return (select total_cents::text from public.orders where id=(r->>'orderId')::uuid);
end $$;

-- Composite same-tenant keys null only the reference column, never tenant_id.
create function dev004.scn_delete_product_keeps_items() returns text language plpgsql as $$
begin
 perform dev004.must('owner_a',dev004.fill($q$delete from public.products where id='{a:8002}'$q$),'1');
 return dev004.step('owner_a',dev004.fill($q$select count(*) from public.order_items where tenant_id='{a:8000}' and product_id is null$q$));
end $$;

create function dev004.scn_delete_customer_keeps_orders() returns text language plpgsql as $$
begin
 perform dev004.must('owner_a',dev004.fill($q$delete from public.customers where id='{a:8006}'$q$),'1');
 return dev004.step('owner_a',dev004.fill($q$select count(*) from public.orders where id='{a:8008}' and tenant_id='{a:8000}' and customer_id is null$q$));
end $$;
