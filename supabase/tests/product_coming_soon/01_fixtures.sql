-- "Bald verfügbar" (202611032001) fixtures. Synthetic data only; disposable networkless DB.
-- Tenant A (active, open all week, Europe/Berlin): owner, staff, kitchen. Category Haupt.
--   Köfte (orderable, with the option group Soße: Knoblauch and Scharf, Scharf's product coming soon tomorrow),
--   Spießbraten (coming soon, from tomorrow), Lahmacun (coming soon without a day), Ayran (coming soon from today: orderable),
--   Gestern (coming soon from yesterday: orderable), Versteckt (not in the shop, coming soon), Alt (archived).
--   Every product has an allergen declaration; Spießbraten is linked to HelloCash (article 4711, synced).
-- Tenant B: another restaurant with its own owner. Kunde (u 6) is a shop customer without membership.
\set ON_ERROR_STOP on
create schema cs;
grant usage on schema cs to anon, authenticated, service_role;
create function cs.t(text) returns uuid language sql immutable as $$ select ('c5000000-0000-4000-8000-00000000000' || $1)::uuid $$;
create function cs.u(text) returns uuid language sql immutable as $$ select ('c5000000-0000-4000-8001-00000000000' || $1)::uuid $$;
create function cs.p(text) returns uuid language sql immutable as $$ select ('c5000000-0000-4000-8003-0000000000' || $1)::uuid $$;
create function cs.i(text) returns uuid language sql immutable as $$ select ('c5000000-0000-4000-8005-0000000000' || $1)::uuid $$;
-- Today in Berlin, the day the rule compares with.
create function cs.today() returns date language sql stable as $$ select (now() at time zone 'Europe/Berlin')::date $$;

insert into public.tenants(id, name, slug, is_active, timezone) values
  (cs.t('a'), 'Bald A', 'bald-a', true, 'Europe/Berlin'),
  (cs.t('b'), 'Bald B', 'bald-b', true, 'Europe/Berlin');
insert into public.tenant_opening_hours(tenant_id, weekday, is_closed, opens_at, closes_at)
select t, d, false, time '00:00', time '23:59:59' from generate_series(1, 7) d, unnest(array[cs.t('a'), cs.t('b')]) t
on conflict (tenant_id, weekday) do update set is_closed = excluded.is_closed, opens_at = excluded.opens_at, closes_at = excluded.closes_at;
insert into auth.users(id, email, created_at) values
  (cs.u('1'), 'owner@example.invalid', now()),
  (cs.u('2'), 'staff@example.invalid', now()),
  (cs.u('3'), 'kitchen@example.invalid', now()),
  (cs.u('4'), 'owner-b@example.invalid', now()),
  (cs.u('5'), 'admin@example.invalid', now()),
  (cs.u('6'), 'kunde@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  (cs.t('a'), cs.u('1'), 'owner'), (cs.t('a'), cs.u('2'), 'staff'), (cs.t('a'), cs.u('3'), 'kitchen'),
  (cs.t('a'), cs.u('5'), 'admin'), (cs.t('b'), cs.u('4'), 'owner');
insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('c5000000-0000-4000-8002-000000000001', cs.t('a'), 'Haupt', 'haupt', true, 1);
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, selling_price_gross_cents, tax_rate,
  is_available, is_sold_out, coming_soon, available_from, sort_order) values
  (cs.p('01'), cs.t('a'), 'c5000000-0000-4000-8002-000000000001', 'Köfte', 'koefte', 900, 900, 7, true, false, false, null, 1),
  (cs.p('02'), cs.t('a'), 'c5000000-0000-4000-8002-000000000001', 'Spießbraten', 'spiessbraten', 1290, 1290, 7, true, false, true, cs.today() + 1, 2),
  (cs.p('03'), cs.t('a'), 'c5000000-0000-4000-8002-000000000001', 'Lahmacun', 'lahmacun', 450, 450, 7, true, false, true, null, 3),
  (cs.p('04'), cs.t('a'), 'c5000000-0000-4000-8002-000000000001', 'Ayran', 'ayran', 200, 200, 7, true, false, true, cs.today(), 4),
  (cs.p('05'), cs.t('a'), 'c5000000-0000-4000-8002-000000000001', 'Gestern', 'gestern', 300, 300, 7, true, false, true, cs.today() - 1, 5),
  (cs.p('06'), cs.t('a'), 'c5000000-0000-4000-8002-000000000001', 'Versteckt', 'versteckt', 300, 300, 7, false, false, true, null, 6),
  (cs.p('07'), cs.t('a'), null, 'Knoblauch', 'knoblauch', 50, 50, 7, false, false, false, null, 7),
  (cs.p('08'), cs.t('a'), null, 'Scharf', 'scharf', 80, 80, 7, false, false, true, cs.today() + 1, 8),
  (cs.p('09'), cs.t('a'), 'c5000000-0000-4000-8002-000000000001', 'Alt', 'alt', 500, 500, 7, false, true, false, null, 9);
update public.products set archived_at = now() where id = cs.p('09');
insert into public.food_declarations(tenant_id, product_id) select tenant_id, id from public.products where tenant_id = cs.t('a');
insert into public.product_option_groups(id, tenant_id, name, min_selections, max_selections, is_required, is_active, sort_order) values
  ('c5000000-0000-4000-8004-000000000001', cs.t('a'), 'Soße', 0, 2, false, true, 1);
insert into public.product_option_group_items(id, tenant_id, group_id, name, linked_product_id, price_delta_cents, is_active, sort_order) values
  (cs.i('01'), cs.t('a'), 'c5000000-0000-4000-8004-000000000001', 'Knoblauch', cs.p('07'), 50, true, 1),
  (cs.i('02'), cs.t('a'), 'c5000000-0000-4000-8004-000000000001', 'Scharf', cs.p('08'), 80, true, 2);
insert into public.product_option_group_products(tenant_id, group_id, product_id, sort_order) values
  (cs.t('a'), 'c5000000-0000-4000-8004-000000000001', cs.p('01'), 1);
insert into public.food_declarations(tenant_id, option_item_id) select tenant_id, id from public.product_option_group_items where tenant_id = cs.t('a')
  on conflict do nothing;
insert into public.product_external_mappings(tenant_id, product_id, provider, external_id, sync_status, metadata) values
  (cs.t('a'), cs.p('02'), 'hellocash', '4711', 'synced', '{"baseline": {"name": "Spießbraten", "status": "inactive"}}');

-- Runs p_sql as p_role with the JWT subject p_user; an error comes back as 'ERR:<sqlstate>:<hint or message>'.
create function cs.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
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
create function cs.member(p_user uuid, p_sql text) returns text language sql as $$ select cs.run('authenticated', p_user, p_sql) $$;
create function cs.anon(p_sql text) returns text language sql as $$ select cs.run('anon', null, p_sql) $$;
-- A shop cash order as the checkout places it (create_public_order_secure_v2), by the signed-in shop customer Kunde
-- (guests may not pay cash since 202611091001): 'OK' or the error.
create function cs.shop(p_items jsonb) returns text language sql as $$
  select case when v like 'ERR:%' then v else 'OK' end from cs.member(cs.u('6'), format($q$
    select public.create_public_order_secure_v2(%L, '{"name":"Kunde","email":"kunde@example.invalid","phone":"0151 5550000"}',
      'pickup', 'cash', null, null, %L::jsonb, '{}'::jsonb)::text $q$, cs.t('a'), p_items)) v $$;
-- A counter order of the owner (create_counter_order_v1): 'OK' or the error.
create function cs.counter(p_items jsonb) returns text language sql as $$
  select case when v like 'ERR:%' then v else 'OK' end from cs.member(cs.u('1'), format($q$
    select public.create_counter_order_v1(%L, 'counter', 'cash', 'Gast', null, null, %L::jsonb, '[]'::jsonb, '{"orderType":"pickup"}'::jsonb,
      false, 'admin_ui')::text $q$, cs.t('a'), p_items)) v $$;
create function cs.line(p_product uuid, p_options jsonb default '[]') returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product_id', p_product, 'quantity', 1, 'option_ids', p_options)) $$;
-- Stores proposals as the Worker does (service role) for p_user.
create function cs.record(p_tenant uuid, p_user uuid, p_proposals jsonb) returns jsonb language plpgsql as $$
declare v text; begin
  v := cs.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, p_tenant, p_user, p_proposals));
  if v like 'ERR:%' then raise exception 'record failed: %', v; end if;
  return v::jsonb;
end $$;
create function cs.soon(p_product uuid, p_on boolean, p_from text default null) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'product.coming_soon', 'payload',
    jsonb_build_object('productId', p_product, 'comingSoon', p_on) || case when p_from is null then '{}'::jsonb else jsonb_build_object('availableFrom', p_from) end) $$;
grant execute on all functions in schema cs to anon, authenticated, service_role;
