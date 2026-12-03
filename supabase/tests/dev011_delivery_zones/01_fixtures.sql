-- DEV-011 delivery-zone fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenants A and L are open every day from now-3h to now+3h local time, so delivery orders can be placed whenever
-- the suite runs. Both start with the same two zones:
--   zone 1 "Mitte": 10115, 10117, fee 250, minimum 1500     zone 2 "Nord": 10119, 10178, fee 400, minimum 2000
-- L replays the old admin save (D-13); A is saved through save_delivery_settings_v1. B is another tenant, S is
-- suspended.
insert into public.tenants(id,name,slug,timezone,is_active) values
 ('d1100000-0000-4000-8000-00000000000a','DEV-011 A','dev011-a','Europe/Berlin',true),
 ('d1100000-0000-4000-8000-00000000000c','DEV-011 L','dev011-l','Europe/Berlin',true),
 ('d1100000-0000-4000-8000-00000000000b','DEV-011 B','dev011-b','Europe/London',true),
 ('d1100000-0000-4000-8000-00000000000e','DEV-011 S','dev011-s','Europe/Berlin',false);
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,((now() at time zone 'Europe/Berlin')-interval '3 hours')::time,((now() at time zone 'Europe/Berlin')+interval '3 hours')::time
from unnest(array['d1100000-0000-4000-8000-00000000000a','d1100000-0000-4000-8000-00000000000c']::uuid[]) t, generate_series(1,7) d;
-- Test orders pay with Stripe, which the order RPC accepts only for a connected integration.
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 ('d1100000-0000-4000-8000-00000000000a','stripe','connected','acct_dev011_a',now()),
 ('d1100000-0000-4000-8000-00000000000c','stripe','connected','acct_dev011_l',now());
insert into public.products(id,tenant_id,name,slug,price_cents) values
 ('d1100000-0000-4000-8000-0000000000fa','d1100000-0000-4000-8000-00000000000a','DEV-011 Köfte A','dev011-koefte-a',2500),
 ('d1100000-0000-4000-8000-0000000000fc','d1100000-0000-4000-8000-00000000000c','DEV-011 Köfte L','dev011-koefte-l',2500);
insert into public.tenant_delivery_settings(tenant_id,is_enabled) values
 ('d1100000-0000-4000-8000-00000000000a',true),('d1100000-0000-4000-8000-00000000000c',true),
 ('d1100000-0000-4000-8000-00000000000b',true),('d1100000-0000-4000-8000-00000000000e',true);
insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents,minimum_order_cents,sort_order) values
 ('d1100000-0000-4000-8000-0000000001a1','d1100000-0000-4000-8000-00000000000a','Mitte',250,1500,0),
 ('d1100000-0000-4000-8000-0000000001a2','d1100000-0000-4000-8000-00000000000a','Nord',400,2000,1),
 ('d1100000-0000-4000-8000-0000000001c1','d1100000-0000-4000-8000-00000000000c','Mitte',250,1500,0),
 ('d1100000-0000-4000-8000-0000000001c2','d1100000-0000-4000-8000-00000000000c','Nord',400,2000,1),
 ('d1100000-0000-4000-8000-0000000001b1','d1100000-0000-4000-8000-00000000000b','Soho',300,1000,0),
 ('d1100000-0000-4000-8000-0000000001e1','d1100000-0000-4000-8000-00000000000e','Zentrum',100,1000,0);
insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code) values
 ('d1100000-0000-4000-8000-0000000001a1','d1100000-0000-4000-8000-00000000000a','10115'),
 ('d1100000-0000-4000-8000-0000000001a1','d1100000-0000-4000-8000-00000000000a','10117'),
 ('d1100000-0000-4000-8000-0000000001a2','d1100000-0000-4000-8000-00000000000a','10119'),
 ('d1100000-0000-4000-8000-0000000001a2','d1100000-0000-4000-8000-00000000000a','10178'),
 ('d1100000-0000-4000-8000-0000000001c1','d1100000-0000-4000-8000-00000000000c','10115'),
 ('d1100000-0000-4000-8000-0000000001c1','d1100000-0000-4000-8000-00000000000c','10117'),
 ('d1100000-0000-4000-8000-0000000001c2','d1100000-0000-4000-8000-00000000000c','10119'),
 ('d1100000-0000-4000-8000-0000000001c2','d1100000-0000-4000-8000-00000000000c','10178'),
 ('d1100000-0000-4000-8000-0000000001b1','d1100000-0000-4000-8000-00000000000b','W1D 3QF'),
 ('d1100000-0000-4000-8000-0000000001e1','d1100000-0000-4000-8000-00000000000e','80331');

-- Members of A (every role), the owner of B and the owner of the suspended tenant S.
insert into auth.users(id,email) values
 ('d1100000-0000-4000-8000-0000000000a1','dev011-owner-a@example.invalid'),
 ('d1100000-0000-4000-8000-0000000000a2','dev011-admin-a@example.invalid'),
 ('d1100000-0000-4000-8000-0000000000a3','dev011-staff-a@example.invalid'),
 ('d1100000-0000-4000-8000-0000000000a4','dev011-kitchen-a@example.invalid'),
 ('d1100000-0000-4000-8000-0000000000a5','dev011-driver-a@example.invalid'),
 ('d1100000-0000-4000-8000-0000000000b1','dev011-owner-b@example.invalid'),
 ('d1100000-0000-4000-8000-0000000000e1','dev011-owner-s@example.invalid'),
 ('d1100000-0000-4000-8000-0000000000c1','dev011-owner-l@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('d1100000-0000-4000-8000-00000000000a','d1100000-0000-4000-8000-0000000000a1','owner'),
 ('d1100000-0000-4000-8000-00000000000a','d1100000-0000-4000-8000-0000000000a2','admin'),
 ('d1100000-0000-4000-8000-00000000000a','d1100000-0000-4000-8000-0000000000a3','staff'),
 ('d1100000-0000-4000-8000-00000000000a','d1100000-0000-4000-8000-0000000000a4','kitchen'),
 ('d1100000-0000-4000-8000-00000000000a','d1100000-0000-4000-8000-0000000000a5','driver'),
 ('d1100000-0000-4000-8000-00000000000b','d1100000-0000-4000-8000-0000000000b1','owner'),
 ('d1100000-0000-4000-8000-00000000000e','d1100000-0000-4000-8000-0000000000e1','owner'),
 ('d1100000-0000-4000-8000-00000000000c','d1100000-0000-4000-8000-0000000000c1','owner');

create schema dev011;
-- Places an anonymous online-payment delivery order of one 25 EUR product to p_postal_code through the public
-- secure RPC, like the storefront. Returns the delivery fee the server charged, or the error text.
create function dev011.try_delivery(p_postal_code text, p_tenant uuid default 'd1100000-0000-4000-8000-00000000000a') returns text
language plpgsql as $$ declare v_order jsonb; begin
 v_order := public.create_public_order_secure_v1(p_tenant,
   '{"name":"DEV-011 Gast","email":"dev011-guest@example.invalid","phone":"+49 30 000000"}'::jsonb,'delivery','stripe',null,
   jsonb_build_object('address_line1','Teststraße 1','postal_code',p_postal_code,'city','Berlin'),
   jsonb_build_array(jsonb_build_object('product_id',case when p_tenant='d1100000-0000-4000-8000-00000000000c'
     then 'd1100000-0000-4000-8000-0000000000fc' else 'd1100000-0000-4000-8000-0000000000fa' end,'quantity',1)));
 return (select delivery_fee_cents::text from public.orders where id=(v_order->>'orderId')::uuid);
exception when others then return 'ERROR: '||sqlerrm;
end $$;
-- Zone name -> sorted postal codes of a tenant, e.g. "Mitte:10115,10117|Nord:10119,10178".
create function dev011.layout(p_tenant uuid default 'd1100000-0000-4000-8000-00000000000a') returns text
language sql as $$
 select coalesce(string_agg(z.name||':'||coalesce((select string_agg(p.postal_code,',' order by p.postal_code)
   from public.tenant_delivery_zone_postal_codes p where p.zone_id=z.id),''),'|' order by z.sort_order,z.created_at),'')
 from public.tenant_delivery_zones z where z.tenant_id=p_tenant $$;
-- Runs save_delivery_settings_v1 and returns 'ok' or "<sqlstate> <detail reason>".
create function dev011.try_save(p_settings jsonb, p_tenant uuid default 'd1100000-0000-4000-8000-00000000000a', p_source text default 'admin_ui')
returns text language plpgsql as $$ declare v_detail text; begin
 perform public.save_delivery_settings_v1(p_tenant,p_settings,p_source);
 return 'ok';
exception when others then
 get stacked diagnostics v_detail = pg_exception_detail;
 return sqlstate||' '||coalesce(nullif(v_detail,'')::jsonb->>'reason',sqlerrm);
end $$;
-- Request claims of a signed-in user (null: none), as PostgREST sets them; auth.uid() reads them.
create function dev011.claims(p_sub uuid) returns void language sql as $$
 select set_config('request.jwt.claims',case when p_sub is null then '' else jsonb_build_object('sub',p_sub,'role','authenticated')::text end,false),
        set_config('request.jwt.claim.sub',coalesce(p_sub::text,''),false) $$;
grant usage on schema dev011 to anon, authenticated;
grant execute on all functions in schema dev011 to anon, authenticated;
-- Only declared products and option items are orderable (202610151432); empty means none of the 14 allergens.
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products on conflict do nothing;
insert into public.food_declarations(tenant_id,option_item_id)
 select tenant_id,id from public.product_option_group_items where linked_product_id is null on conflict do nothing;
