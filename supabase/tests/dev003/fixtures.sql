-- DEV-003 fixtures. Synthetic data only; disposable networkless database.
create schema dev003;
insert into public.tenants(id,name,slug) values
 ('dddddddd-0000-4000-8000-00000000000a','DEV003 Victim','dev003-victim'),
 ('dddddddd-0000-4000-8000-00000000000b','DEV003 Other','dev003-other');
insert into auth.users(id,email) values
 ('d0000000-0000-4000-8000-0000000000a1','owner-a@example.invalid'),
 ('d0000000-0000-4000-8000-0000000000a2','driver-a@example.invalid'),
 ('d0000000-0000-4000-8000-0000000000b1','owner-b@example.invalid'),
 ('d0000000-0000-4000-8000-0000000000c1','customer@example.invalid'),
 -- victim changed the login e-mail; the customer row still carries the old address
 ('d0000000-0000-4000-8000-0000000000c2','victim-new@example.invalid'),
 -- attacker registered the victim's old address (unconfirmed sign-up or reused mailbox)
 ('d0000000-0000-4000-8000-0000000000c3','victim-old@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('dddddddd-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-0000000000a1','owner'),
 ('dddddddd-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-0000000000a2','driver'),
 ('dddddddd-0000-4000-8000-00000000000b','d0000000-0000-4000-8000-0000000000b1','owner');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values
 ('dddddddd-0000-4000-8000-00000000000a','stripe','connected','acct_victim'),
 ('dddddddd-0000-4000-8000-00000000000a','paypal','connected','MERCHANT_VICTIM');
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone) values
 ('cccccccc-0000-4000-8000-0000000000c2','dddddddd-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-0000000000c2','Victim Customer','victim-old@example.invalid','+49 000 0000');
insert into public.orders(tenant_id,customer_id,customer_name,customer_email,payment_method,subtotal_cents,total_cents,delivery_address,order_type)
 values('dddddddd-0000-4000-8000-00000000000a','cccccccc-0000-4000-8000-0000000000c2','Victim Customer','victim-old@example.invalid','cash',1500,1500,
  '{"address_line1":"Synthetic 1","postal_code":"00000","city":"Nowhere"}','delivery');
-- Online order plus guest capability, as create_public_order_secure_v1 would leave them.
create function dev003.new_order(p_tenant uuid,p_provider text) returns record language plpgsql as $$
declare v_order uuid; v_token text := md5(random()::text)||md5(random()::text); begin
 insert into public.orders(tenant_id,customer_name,customer_email,payment_method,subtotal_cents,total_cents)
 values(p_tenant,'DEV003 Guest','guest@example.invalid',p_provider::public.payment_method,1500,1500) returning id into v_order;
 insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
 values(v_order,p_tenant,extensions.digest(v_token,'sha256'),now()+interval '15 minutes');
 return (v_order,v_token);
end $$;
