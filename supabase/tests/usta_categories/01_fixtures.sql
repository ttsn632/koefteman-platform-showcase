-- Usta im Sortiment: category proposals fixtures. Synthetic data only; disposable networkless DB.
-- A: owner, admin and staff; categories in this order: Vorspeisen, K2 (to be renamed), Leer (empty), Desserts (one
-- product in the shop, one archived), Suppen (one product), Beilagen (one product), Eltern with its subcategory Kind.
-- B: another restaurant with its own owner and category.
insert into public.tenants(id, name, slug, is_active) values
  ('c4700000-0000-4000-8000-00000000000a', 'Kategorien A', 'kategorien-a', true),
  ('c4700000-0000-4000-8000-00000000000b', 'Kategorien B', 'kategorien-b', true);
insert into auth.users(id, email, created_at) values
  ('c4700000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('c4700000-0000-4000-8001-000000000002', 'admin@example.invalid', now()),
  ('c4700000-0000-4000-8001-000000000003', 'staff@example.invalid', now()),
  ('c4700000-0000-4000-8001-000000000005', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('c4700000-0000-4000-8000-00000000000a', 'c4700000-0000-4000-8001-000000000001', 'owner'),
  ('c4700000-0000-4000-8000-00000000000a', 'c4700000-0000-4000-8001-000000000002', 'admin'),
  ('c4700000-0000-4000-8000-00000000000a', 'c4700000-0000-4000-8001-000000000003', 'staff'),
  ('c4700000-0000-4000-8000-00000000000b', 'c4700000-0000-4000-8001-000000000005', 'owner');

insert into public.categories(id, tenant_id, name, slug, is_active, sort_order, parent_id) values
  ('c4700000-0000-4000-8002-000000000001', 'c4700000-0000-4000-8000-00000000000a', 'Vorspeisen', 'vorspeisen', true, 0, null),
  ('c4700000-0000-4000-8002-000000000002', 'c4700000-0000-4000-8000-00000000000a', 'K2', 'k2', true, 1, null),
  ('c4700000-0000-4000-8002-000000000003', 'c4700000-0000-4000-8000-00000000000a', 'Leer', 'leer', true, 2, null),
  ('c4700000-0000-4000-8002-000000000004', 'c4700000-0000-4000-8000-00000000000a', 'Desserts', 'desserts', true, 3, null),
  ('c4700000-0000-4000-8002-000000000005', 'c4700000-0000-4000-8000-00000000000a', 'Suppen', 'suppen', true, 4, null),
  ('c4700000-0000-4000-8002-000000000006', 'c4700000-0000-4000-8000-00000000000a', 'Beilagen', 'beilagen', true, 5, null),
  ('c4700000-0000-4000-8002-000000000007', 'c4700000-0000-4000-8000-00000000000a', 'Eltern', 'eltern', true, 6, null),
  ('c4700000-0000-4000-8002-000000000009', 'c4700000-0000-4000-8000-00000000000b', 'Fremd', 'fremd', true, 0, null);
insert into public.categories(id, tenant_id, name, slug, is_active, sort_order, parent_id) values
  ('c4700000-0000-4000-8002-000000000008', 'c4700000-0000-4000-8000-00000000000a', 'Kind', 'kind', true, 7, 'c4700000-0000-4000-8002-000000000007');
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, selling_price_gross_cents, selling_price_net_cents,
  tax_rate, is_available, is_sold_out, sort_order) values
  ('c4700000-0000-4000-8003-000000000001', 'c4700000-0000-4000-8000-00000000000a', 'c4700000-0000-4000-8002-000000000004',
   'Baklava', 'baklava', 450, 450, 421, 7, true, false, 1),
  ('c4700000-0000-4000-8003-000000000002', 'c4700000-0000-4000-8000-00000000000a', 'c4700000-0000-4000-8002-000000000004',
   'Alter Kuchen', 'alter-kuchen', 300, 300, 280, 7, false, true, 2),
  ('c4700000-0000-4000-8003-000000000003', 'c4700000-0000-4000-8000-00000000000a', 'c4700000-0000-4000-8002-000000000005',
   'Linsensuppe', 'linsensuppe', 550, 550, 514, 7, true, false, 3),
  ('c4700000-0000-4000-8003-000000000004', 'c4700000-0000-4000-8000-00000000000a', 'c4700000-0000-4000-8002-000000000006',
   'Pommes', 'pommes', 350, 350, 327, 7, true, false, 4),
  ('c4700000-0000-4000-8003-000000000009', 'c4700000-0000-4000-8000-00000000000b', 'c4700000-0000-4000-8002-000000000009',
   'Fremdes Produkt', 'fremdes-produkt', 900, 900, 841, 7, true, false, 1);
-- Alter Kuchen is archived already (as set_products_archived_v1 leaves it).
update public.products set archived_at = now() where id = 'c4700000-0000-4000-8003-000000000002';

-- Runs p_sql as p_role with the JWT subject p_user; an error comes back as 'ERR:<sqlstate>:<message>' (subtransaction).
create schema uc;
create function uc.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
create function uc.member(p_user uuid, p_sql text) returns text language sql as $$
  select uc.run('authenticated', p_user, p_sql) $$;
-- The proposals stored by uc.record, by a name of the test.
create table uc.ids(name text primary key, id uuid);
-- Stores proposals as the Worker does (service role) for p_user; keeps each id under the given names (one per
-- proposal, in order; null skips a dropped one). Returns the answer of record_agent_proposals_v1.
create function uc.record(p_tenant uuid, p_user uuid, p_proposals jsonb, p_names text[]) returns jsonb language plpgsql as $$
declare v text; r jsonb; i integer := 0; p jsonb; begin
  v := uc.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, p_tenant, p_user, p_proposals));
  if v like 'ERR:%' then raise exception 'record failed: %', v; end if;
  r := v::jsonb;
  for p in select value from jsonb_array_elements(r->'proposals') loop
    i := i + 1;
    insert into uc.ids values (p_names[i], (p->>'id')::uuid);
  end loop;
  return r;
end $$;
create function uc.id(p_name text) returns uuid language sql as $$ select id from uc.ids where name = p_name $$;
grant usage on schema uc to anon, authenticated, service_role;
grant execute on function uc.run(text, uuid, text), uc.member(uuid, text) to anon, authenticated, service_role;
