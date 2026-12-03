-- Usta im Sortiment: allergens from the restaurant's list. Synthetic data only; disposable networkless DB.
-- A: owner, admin and staff; the owner's 37 products of the new menu (names and categories as in the owner's list of
-- 03.11.2026; prices made up), the six sauces are option products ("nur als Option") offered as "Soße nach Wahl" at
-- Köfte Classic and Chicken Nuggets (6 Stück); plus a menu, an archived product and Ayran, declared already.
-- B: another restaurant with its own owner and product.
insert into public.tenants(id, name, slug, is_active) values
  ('a1e00000-0000-4000-8000-00000000000a', 'Allergene A', 'allergene-a', true),
  ('a1e00000-0000-4000-8000-00000000000b', 'Allergene B', 'allergene-b', true);
insert into auth.users(id, email, created_at) values
  ('a1e00000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('a1e00000-0000-4000-8001-000000000002', 'admin@example.invalid', now()),
  ('a1e00000-0000-4000-8001-000000000003', 'staff@example.invalid', now()),
  ('a1e00000-0000-4000-8001-000000000005', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8001-000000000001', 'owner'),
  ('a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8001-000000000002', 'admin'),
  ('a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8001-000000000003', 'staff'),
  ('a1e00000-0000-4000-8000-00000000000b', 'a1e00000-0000-4000-8001-000000000005', 'owner');

insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('a1e00000-0000-4000-8002-000000000001', 'a1e00000-0000-4000-8000-00000000000a', 'Köfte im Brot', 'kofte-im-brot', true, 0),
  ('a1e00000-0000-4000-8002-000000000002', 'a1e00000-0000-4000-8000-00000000000a', 'Falafel im Brot', 'falafel-im-brot', true, 1),
  ('a1e00000-0000-4000-8002-000000000003', 'a1e00000-0000-4000-8000-00000000000a', 'Spießbraten im Brot', 'spiesbraten-im-brot', true, 2),
  ('a1e00000-0000-4000-8002-000000000004', 'a1e00000-0000-4000-8000-00000000000a', 'Chicken im Brot', 'chicken-im-brot', true, 3),
  ('a1e00000-0000-4000-8002-000000000005', 'a1e00000-0000-4000-8000-00000000000a', 'Brötchen', 'brotchen', true, 4),
  ('a1e00000-0000-4000-8002-000000000006', 'a1e00000-0000-4000-8000-00000000000a', 'Pommesbrötchen', 'pommesbrotchen', true, 5),
  ('a1e00000-0000-4000-8002-000000000007', 'a1e00000-0000-4000-8000-00000000000a', 'Beilagen', 'beilagen', true, 6),
  ('a1e00000-0000-4000-8002-000000000008', 'a1e00000-0000-4000-8000-00000000000a', 'Soßen', 'sosen', true, 7);
-- The owner's 37 products, in the order of the list (ids …8003-000000000001 … 037).
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, selling_price_gross_cents, selling_price_net_cents,
  tax_rate, is_available, is_sold_out, sort_order) values
  ('a1e00000-0000-4000-8003-000000000001', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000001', 'Köfte Classic', 'kofte-classic', 790, 790, 738, 7, true, false, 1),
  ('a1e00000-0000-4000-8003-000000000002', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000001', 'Köfte Röstzwiebel', 'kofte-rostzwiebel', 790, 790, 738, 7, true, false, 2),
  ('a1e00000-0000-4000-8003-000000000003', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000001', 'Köfte Chili Cheese', 'kofte-chili-cheese', 790, 790, 738, 7, true, false, 3),
  ('a1e00000-0000-4000-8003-000000000004', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000001', 'Köfte Crunch', 'kofte-crunch', 790, 790, 738, 7, true, false, 4),
  ('a1e00000-0000-4000-8003-000000000005', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000001', 'Köfte Spezial', 'kofte-spezial', 790, 790, 738, 7, true, false, 5),
  ('a1e00000-0000-4000-8003-000000000006', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000002', 'Falafel Classic', 'falafel-classic', 790, 790, 738, 7, true, false, 6),
  ('a1e00000-0000-4000-8003-000000000007', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000002', 'Falafel Orient', 'falafel-orient', 790, 790, 738, 7, true, false, 7),
  ('a1e00000-0000-4000-8003-000000000008', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000002', 'Falafel Chili', 'falafel-chili', 790, 790, 738, 7, true, false, 8),
  ('a1e00000-0000-4000-8003-000000000009', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000002', 'Falafel Crunch', 'falafel-crunch', 790, 790, 738, 7, true, false, 9),
  ('a1e00000-0000-4000-8003-000000000010', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000002', 'Falafel Spezial', 'falafel-spezial', 790, 790, 738, 7, true, false, 10),
  ('a1e00000-0000-4000-8003-000000000011', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000003', 'Spießbraten Classic', 'spiesbraten-classic', 790, 790, 738, 7, true, false, 11),
  ('a1e00000-0000-4000-8003-000000000012', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000003', 'Spießbraten Röstzwiebel', 'spiesbraten-rostzwiebel', 790, 790, 738, 7, true, false, 12),
  ('a1e00000-0000-4000-8003-000000000013', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000003', 'Spießbraten BBQ', 'spiesbraten-bbq', 790, 790, 738, 7, true, false, 13),
  ('a1e00000-0000-4000-8003-000000000014', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000003', 'Spießbraten Cheese', 'spiesbraten-cheese', 790, 790, 738, 7, true, false, 14),
  ('a1e00000-0000-4000-8003-000000000015', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000003', 'Spießbraten Spezial', 'spiesbraten-spezial', 790, 790, 738, 7, true, false, 15),
  ('a1e00000-0000-4000-8003-000000000016', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000004', 'Chicken Classic', 'chicken-classic', 790, 790, 738, 7, true, false, 16),
  ('a1e00000-0000-4000-8003-000000000017', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000004', 'Chicken Chili Cheese', 'chicken-chili-cheese', 790, 790, 738, 7, true, false, 17),
  ('a1e00000-0000-4000-8003-000000000018', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000004', 'Chicken BBQ', 'chicken-bbq', 790, 790, 738, 7, true, false, 18),
  ('a1e00000-0000-4000-8003-000000000019', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000004', 'Chicken Crunch', 'chicken-crunch', 790, 790, 738, 7, true, false, 19),
  ('a1e00000-0000-4000-8003-000000000020', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000004', 'Chicken Spezial', 'chicken-spezial', 790, 790, 738, 7, true, false, 20),
  ('a1e00000-0000-4000-8003-000000000021', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000005', 'Köfte im Brötchen', 'kofte-im-brotchen', 790, 790, 738, 7, true, false, 21),
  ('a1e00000-0000-4000-8003-000000000022', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000005', 'Falafel im Brötchen', 'falafel-im-brotchen', 790, 790, 738, 7, true, false, 22),
  ('a1e00000-0000-4000-8003-000000000023', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000005', 'Spießbraten im Brötchen', 'spiesbraten-im-brotchen', 790, 790, 738, 7, true, false, 23),
  ('a1e00000-0000-4000-8003-000000000024', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000005', 'Chicken Nuggets im Brötchen', 'chicken-nuggets-im-brotchen', 790, 790, 738, 7, true, false, 24),
  ('a1e00000-0000-4000-8003-000000000025', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000005', 'Brötchen Spezial', 'brotchen-spezial', 790, 790, 738, 7, true, false, 25),
  ('a1e00000-0000-4000-8003-000000000026', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000006', 'Pommesbrötchen mit Fleisch', 'pommesbrotchen-mit-fleisch', 790, 790, 738, 7, true, false, 26),
  ('a1e00000-0000-4000-8003-000000000027', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000006', 'Pommesbrötchen ohne Fleisch', 'pommesbrotchen-ohne-fleisch', 790, 790, 738, 7, true, false, 27),
  ('a1e00000-0000-4000-8003-000000000028', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000006', 'Pommesbrötchen Spezial', 'pommesbrotchen-spezial', 790, 790, 738, 7, true, false, 28),
  ('a1e00000-0000-4000-8003-000000000029', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000007', 'Pommes', 'pommes', 790, 790, 738, 7, true, false, 29),
  ('a1e00000-0000-4000-8003-000000000030', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000007', 'Chicken Nuggets (6 Stück)', 'chicken-nuggets-6-stuck', 790, 790, 738, 7, true, false, 30),
  ('a1e00000-0000-4000-8003-000000000031', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000007', 'Krautsalat', 'krautsalat', 790, 790, 738, 7, true, false, 31),
  ('a1e00000-0000-4000-8003-000000000032', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000008', 'Knoblauchsoße', 'knoblauchsose', 50, 50, 47, 7, false, false, 32),
  ('a1e00000-0000-4000-8003-000000000033', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000008', 'Joghurtsoße', 'joghurtsose', 50, 50, 47, 7, false, false, 33),
  ('a1e00000-0000-4000-8003-000000000034', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000008', 'Scharfe Soße', 'scharfe-sose', 50, 50, 47, 7, false, false, 34),
  ('a1e00000-0000-4000-8003-000000000035', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000008', 'BBQ-Soße', 'bbq-sose', 50, 50, 47, 7, false, false, 35),
  ('a1e00000-0000-4000-8003-000000000036', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000008', 'Käsesoße', 'kasesose', 50, 50, 47, 7, false, false, 36),
  ('a1e00000-0000-4000-8003-000000000037', 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8002-000000000008', 'Honig-Senf-Soße', 'honig-senf-sose', 50, 50, 47, 7, false, false, 37);
-- Extra products: a menu (needs no declaration), an archived product, Ayran (declared: G, additive 1), B's product.
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, selling_price_gross_cents, selling_price_net_cents,
  tax_rate, is_available, is_sold_out, sort_order) values
  ('a1e00000-0000-4000-8003-000000000101', 'a1e00000-0000-4000-8000-00000000000a', null, 'Köfte Menü', 'koefte-menue', 1290, 1290, 1206, 7, true, false, 101),
  ('a1e00000-0000-4000-8003-000000000102', 'a1e00000-0000-4000-8000-00000000000a', null, 'Alte Pide', 'alte-pide', 900, 900, 841, 7, false, true, 102),
  ('a1e00000-0000-4000-8003-000000000103', 'a1e00000-0000-4000-8000-00000000000a', null, 'Ayran', 'ayran', 250, 250, 234, 7, true, false, 103),
  ('a1e00000-0000-4000-8003-000000000109', 'a1e00000-0000-4000-8000-00000000000b', null, 'Fremdes Produkt', 'fremdes-produkt', 900, 900, 841, 7, true, false, 1);
insert into public.product_bundles(tenant_id, product_id) values ('a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8003-000000000101');
update public.products set archived_at = now() where id = 'a1e00000-0000-4000-8003-000000000102';
insert into public.food_declarations(tenant_id, product_id, allergens, declared_at)
  values ('a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8003-000000000103', '{milk}', now());
insert into public.food_declaration_additives(tenant_id, declaration_id, additive_id)
  select 'a1e00000-0000-4000-8000-00000000000a', d.id, a.id from public.food_declarations d, public.tenant_additives a
  where d.product_id = 'a1e00000-0000-4000-8003-000000000103' and a.tenant_id = 'a1e00000-0000-4000-8000-00000000000a' and a.code = '1';
-- "Soße nach Wahl": the six sauces, offered at Köfte Classic and Chicken Nuggets (6 Stück).
insert into public.product_option_groups(id, tenant_id, name, is_required, min_selections, max_selections)
  values ('a1e00000-0000-4000-8004-000000000001', 'a1e00000-0000-4000-8000-00000000000a', 'Soße nach Wahl', true, 1, 1);
insert into public.product_option_group_items(tenant_id, group_id, name, linked_product_id, is_active, sort_order)
  select 'a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8004-000000000001', p.name, p.id, true, p.sort_order
  from public.products p where p.tenant_id = 'a1e00000-0000-4000-8000-00000000000a' and p.sort_order between 32 and 37;
insert into public.product_option_group_products(tenant_id, product_id, group_id, sort_order) values
  ('a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8003-000000000001', 'a1e00000-0000-4000-8004-000000000001', 1),
  ('a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8003-000000000030', 'a1e00000-0000-4000-8004-000000000001', 1);

-- Runs p_sql as p_role with the JWT subject p_user; an error comes back as 'ERR:<sqlstate>:<hint or message>'.
create schema ua;
create function ua.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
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
create function ua.member(p_user uuid, p_sql text) returns text language sql as $$ select ua.run('authenticated', p_user, p_sql) $$;
create table ua.ids(name text primary key, id uuid);
-- Stores proposals as the Worker does (service role) for p_user; keeps each stored id under the given names.
create function ua.record(p_tenant uuid, p_user uuid, p_proposals jsonb, p_names text[]) returns jsonb language plpgsql as $$
declare v text; r jsonb; i integer := 0; p jsonb; begin
  v := ua.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, p_tenant, p_user, p_proposals));
  if v like 'ERR:%' then raise exception 'record failed: %', v; end if;
  r := v::jsonb;
  for p in select value from jsonb_array_elements(r->'proposals') loop
    i := i + 1;
    insert into ua.ids values (p_names[i], (p->>'id')::uuid);
  end loop;
  return r;
end $$;
create function ua.id(p_name text) returns uuid language sql as $$ select id from ua.ids where name = p_name $$;
-- A proposal of the kind as the Worker builds it from a line (packages/agents/src/allergenList.ts): the owner's legend
-- A–N for its letters unless p_extra brings another legend.
create function ua.prop(p_product uuid, p_line text, p_letters text[], p_uncertain jsonb default '[]', p_extra jsonb default '{}') returns jsonb
language sql as $$ select jsonb_build_object('kind', 'product.allergens', 'payload', jsonb_build_object('productId', p_product,
  'letters', to_jsonb(p_letters), 'uncertain', p_uncertain, 'sourceLine', p_line,
  'legend', coalesce((select jsonb_object_agg(x, public.agent_list_allergen_code(x)) from (select unnest(p_letters) x
    union select jsonb_array_elements_text(u->'letters') from jsonb_array_elements(p_uncertain) u) l), '{}'::jsonb)) || p_extra) $$;
-- The allergen codes of a product's declaration (null: none).
create function ua.codes(p_product uuid) returns text[] language sql as $$
  select allergens from public.food_declarations where product_id = p_product $$;
grant usage on schema ua to anon, authenticated, service_role;
grant execute on function ua.run(text, uuid, text), ua.member(uuid, text) to anon, authenticated, service_role;
