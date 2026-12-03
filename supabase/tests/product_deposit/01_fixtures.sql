-- Pfand (deposit) fixtures (202611032301, 202611032302; docs/PFAND.md). Synthetic data only, invented rows; run in a
-- disposable, networkless database after all migrations.
-- Tenant A (open all week, Stripe connected, delivery to 10115 for 2,50 € with a minimum order of 12,60 €):
--   Köfte 7,50 € (7 %), Cola 2,50 € (19 %, Pfand 0,25 €), Ayran Flasche 2,00 € (7 %, Pfand 0,15 €), Köfte Menü 11,50 €
--   (7 %; slots Hauptgericht = Köfte, Getränk = Cola), Option group "Getränk dazu" on the Köfte: Cola (linked, +2,50 €).
--   Members: owner, staff.
-- Tenant B: another restaurant with its own owner (Usta).
\set ON_ERROR_STOP on
create schema pd;
grant usage on schema pd to anon, authenticated, service_role;
create function pd.t(text) returns uuid language sql immutable as $$ select ('d3000000-0000-4000-8000-00000000000' || $1)::uuid $$;
create function pd.p(text) returns uuid language sql immutable as $$ select ('d3000000-0000-4000-8001-0000000000' || $1)::uuid $$;
create function pd.g(text) returns uuid language sql immutable as $$ select ('d3000000-0000-4000-8003-0000000000' || $1)::uuid $$;
create function pd.i(text) returns uuid language sql immutable as $$ select ('d3000000-0000-4000-8004-00000000' || $1)::uuid $$;
create function pd.u(text) returns uuid language sql immutable as $$ select ('d3000000-0000-4000-8005-0000000000' || $1)::uuid $$;

insert into public.tenants(id,name,slug,is_active) values (pd.t('a'),'Pfand A','pfand-a',true),(pd.t('b'),'Pfand B','pfand-b',true);
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59' from generate_series(1,7) d, unnest(array[pd.t('a'),pd.t('b')]) t
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 (pd.t('a'),'stripe','connected','acct_pfand_a',now());
insert into public.tenant_delivery_settings(tenant_id,is_enabled) values (pd.t('a'),true);
insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents,minimum_order_cents,is_active,sort_order) values
 ('d3000000-0000-4000-8008-000000000001',pd.t('a'),'Mitte',250,1260,true,1);
insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code) values ('d3000000-0000-4000-8008-000000000001',pd.t('a'),'10115');
insert into public.categories(id,tenant_id,name,slug) values
 ('d3000000-0000-4000-8002-000000000001',pd.t('a'),'Haupt','haupt'),('d3000000-0000-4000-8002-000000000002',pd.t('a'),'Getränke','getraenke');
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,selling_price_gross_cents,tax_rate,is_available,is_sold_out,sort_order,deposit_cents) values
 (pd.p('01'),pd.t('a'),'d3000000-0000-4000-8002-000000000001','Köfte','koefte',750,null,7,true,false,1,0),
 (pd.p('02'),pd.t('a'),'d3000000-0000-4000-8002-000000000002','Cola','cola',250,null,19,true,false,2,25),
 (pd.p('03'),pd.t('a'),'d3000000-0000-4000-8002-000000000002','Ayran Flasche','ayran-flasche',200,null,7,true,false,3,15),
 (pd.p('20'),pd.t('a'),'d3000000-0000-4000-8002-000000000001','Köfte Menü','koefte-menue',1150,null,7,true,false,20,0);
insert into public.product_bundles(tenant_id,product_id) values (pd.t('a'),pd.p('20'));
insert into public.product_option_groups(id,tenant_id,name,kind,min_selections,max_selections,is_required,free_selection_count,is_active,charge_additional_from_product,sort_order) values
 (pd.g('01'),pd.t('a'),'Getränk dazu','options',0,2,false,0,true,true,1),
 (pd.g('11'),pd.t('a'),'Hauptgericht','bundle_slot',1,1,true,0,true,true,11),
 (pd.g('12'),pd.t('a'),'Getränk','bundle_slot',1,1,true,0,true,true,12);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order) values
 (pd.i('0101'),pd.t('a'),pd.g('01'),'Cola',0,pd.p('02'),null,2,1),
 (pd.i('1101'),pd.t('a'),pd.g('11'),'Köfte',0,pd.p('01'),null,1,1),
 (pd.i('1201'),pd.t('a'),pd.g('12'),'Cola',0,pd.p('02'),null,1,1);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
 (pd.t('a'),pd.p('01'),pd.g('01'),1),(pd.t('a'),pd.p('20'),pd.g('11'),1),(pd.t('a'),pd.p('20'),pd.g('12'),2);
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products where tenant_id = pd.t('a') and id <> pd.p('20');
insert into public.food_declarations(tenant_id,option_item_id) values (pd.t('a'),pd.i('0101'));

insert into auth.users(id,email,created_at) values
 (pd.u('01'),'u1@example.invalid',now()),(pd.u('91'),'owner-a@example.invalid',now()),(pd.u('92'),'staff-a@example.invalid',now()),
 (pd.u('94'),'owner-b@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values (pd.t('a'),pd.u('91'),'owner'),(pd.t('a'),pd.u('92'),'staff'),(pd.t('b'),pd.u('94'),'owner');

-- ---------------------------------------------------------------------------------------------
-- Harness
-- pd.run(role, user, sql) / pd.member(user, sql): the sql as that role and person; an error comes back as
-- 'ERR:<sqlstate>:<hint or message>'.
-- pd.l(product, options, quantity, extra): a cart line; pd.menu(): the Köfte Menü with Köfte and Cola.
-- pd.quote(context, items): quote_cart_v1 for A. pd.place(items, context, type): create_public_order_secure_v2 like the
-- shop, with cash as the signed-in shop customer u1 (guests may not pay cash, 202611091001).
-- ---------------------------------------------------------------------------------------------
create function pd.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v;
  exception when others then get stacked diagnostics v_hint = pg_exception_hint; v := 'ERR:' || sqlstate || ':' || coalesce(nullif(v_hint, ''), sqlerrm);
  end;
  reset role;
  return v;
end $$;
create function pd.member(p_user uuid, p_sql text) returns text language sql as $$ select pd.run('authenticated', p_user, p_sql) $$;
create function pd.l(p_product text, p_options text[] default '{}', p_quantity integer default 1, p_extra jsonb default '{}') returns jsonb
language sql immutable as $$
 select jsonb_build_object('product_id', pd.p(p_product), 'quantity', p_quantity,
   'option_ids', (select coalesce(jsonb_agg(pd.i(o)), '[]'::jsonb) from unnest(p_options) o)) || p_extra $$;
create function pd.menu(p_quantity integer default 1) returns jsonb language sql immutable as $$
 select pd.l('20', array['1101','1201'], p_quantity, jsonb_build_object('component_options', '[[],[]]'::jsonb)) $$;
create function pd.quote(p_context jsonb, p_items jsonb) returns jsonb language sql as $$
 select public.quote_cart_v1(pd.t('a'), p_context, p_items) $$;
create function pd.place(p_items jsonb, p_context jsonb default '{}', p_type text default 'pickup') returns jsonb language plpgsql as $$
declare v text; begin
 v := pd.run('authenticated', pd.u('01'), format($q$ select public.create_public_order_secure_v2(%L, '{"name":"Gast","email":"gast@example.invalid","phone":"0151 5550000"}'::jsonb,
   %L, 'cash', null, %L, %L, %L)::text $q$, pd.t('a'), p_type,
   case when p_type = 'delivery' then '{"address_line1":"Straße 1","postal_code":"10115","city":"Berlin"}'::jsonb end, p_items, p_context));
 if v like 'ERR:%' then return jsonb_build_object('error', v); end if;
 return v::jsonb;
end $$;
-- Stores Usta proposals as the Worker does (service role) for p_user.
create function pd.record(p_tenant uuid, p_user uuid, p_proposals jsonb) returns jsonb language plpgsql as $$
declare v text; begin
  v := pd.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, p_tenant, p_user, p_proposals));
  if v like 'ERR:%' then raise exception 'record failed: %', v; end if;
  return v::jsonb;
end $$;
grant execute on all functions in schema pd to anon, authenticated, service_role;
