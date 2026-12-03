-- Phone delivery fixtures (202611281601), on top of ../epson_server_print/01_fixtures.sql (tenant ...8000-01, owner
-- ...8001-01, staff -02, kitchen -03, one printer). Synthetic data only; disposable, networkless database.
-- Catalogue: Köfte Teller 10,00 € (declared, so the allergen check passes). Delivery on, zone "Mitte" 10115 / 10117 with
-- a fee of 2,50 € and a minimum order of 15,00 €. An automatic 10 % promotion for pickup and delivery that the desk drops.
insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('e7000000-0000-4000-8002-000000000001', 'e7000000-0000-4000-8000-000000000001', 'Teller', 'teller', true, 1);
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, tax_rate, is_available, is_sold_out, sort_order) values
  ('e7000000-0000-4000-8003-000000000001', 'e7000000-0000-4000-8000-000000000001',
   'e7000000-0000-4000-8002-000000000001', 'Köfte Teller', 'koefte-teller', 1000, 7, true, false, 1);
insert into public.food_declarations(tenant_id, product_id) values
  ('e7000000-0000-4000-8000-000000000001', 'e7000000-0000-4000-8003-000000000001');
insert into public.tenant_delivery_settings(tenant_id, is_enabled) values ('e7000000-0000-4000-8000-000000000001', true)
  on conflict (tenant_id) do update set is_enabled = true;
insert into public.tenant_delivery_zones(id, tenant_id, name, delivery_fee_cents, minimum_order_cents, sort_order) values
  ('e7000000-0000-4000-8005-000000000001', 'e7000000-0000-4000-8000-000000000001', 'Mitte', 250, 1500, 0);
insert into public.tenant_delivery_zone_postal_codes(zone_id, tenant_id, postal_code) values
  ('e7000000-0000-4000-8005-000000000001', 'e7000000-0000-4000-8000-000000000001', '10115'),
  ('e7000000-0000-4000-8005-000000000001', 'e7000000-0000-4000-8000-000000000001', '10117');
insert into public.promotions(id, tenant_id, name, public_label, trigger, type, percent, amount_cents,
  min_order_cents, order_types, audience, bundle_rule, is_combinable, is_active, priority, repeatable) values
  ('e7000000-0000-4000-8004-000000000001', 'e7000000-0000-4000-8000-000000000001',
   'Shop 10%', '10 % auf alles', 'automatic', 'percent_off', 10, null, 0, '{pickup,delivery}', 'all',
   'exclude', false, true, 0, false);

create schema pd;
grant usage on schema pd to anon, authenticated, service_role;
-- Like es.run, but an error comes back as ERR:<sqlstate>:<message>, so the delivery refusals can be told apart.
create function pd.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
grant execute on function pd.run(text, uuid, text) to anon, authenticated, service_role;
-- A Theke order as the Theke screen places it (create_counter_order_v1 as the staff member), payment open, n Köfte
-- Teller, the given context, phone and channel. Returns the RPC's answer or ERR:<sqlstate>:<message>.
create function pd.desk(p_context jsonb, p_quantity integer default 2, p_channel text default 'phone',
  p_phone text default '0170 0000000', p_free jsonb default '[]'::jsonb, p_user uuid default 'e7000000-0000-4000-8001-000000000002')
returns text language sql as $$
  select pd.run('authenticated', p_user, format(
    'select public.create_counter_order_v1(''e7000000-0000-4000-8000-000000000001'',%L,''cash''::public.payment_method,''Frau Test'',%L,''bitte klingeln'','
    '%L::jsonb,%L::jsonb,%L::jsonb,false,''admin_ui'')::text',
    p_channel, p_phone,
    jsonb_build_array(jsonb_build_object('product_id', 'e7000000-0000-4000-8003-000000000001', 'quantity', p_quantity))::text,
    p_free::text, p_context::text)) $$;
-- The context of a delivery to the given postal code.
create function pd.delivery(p_postal text, p_expected integer default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('orderType', 'delivery', 'expectedTotalCents', p_expected,
    'deliveryAddress', jsonb_build_object('address_line1', 'Teststraße 1', 'postal_code', p_postal, 'city', 'Teststadt')))
$$;
create function pd.set_status(p_user uuid, p_order uuid, p_status text) returns text language sql as $$
  select es.member(p_user, format('update public.orders set status=%L where id=%L returning status::text', p_status, p_order)) $$;
