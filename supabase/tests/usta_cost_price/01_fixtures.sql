-- Usta in Sortiment: the price check on a changed purchase price. Synthetic data only; disposable networkless DB.
-- A: owner, admin and staff, Usta on with Sortiment released to owner and admin (set in 02_checks). B: another
-- restaurant with its own owner, Usta off. Products of A: Köfte (7 %, 6,90 €, EK netto 2,00 € = 2,14 € brutto, the
-- formula price of 2,14 € is 6,90 €: 2,14 × 3 = 6,42 + 7 % = 6,87 → 6,90, no VAT on top), Red Bull (19 %, 3,50 €, no EK), Archiv (archived), Teller (own food cost), Menü
-- (a bundle). B: Simit.
insert into public.tenants(id, name, slug, is_active) values
  ('c0e00000-0000-4000-8000-00000000000a', 'Kosten A', 'kosten-a', true),
  ('c0e00000-0000-4000-8000-00000000000b', 'Kosten B', 'kosten-b', true);
insert into auth.users(id, email, created_at) values
  ('c0e00000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('c0e00000-0000-4000-8001-000000000002', 'admin@example.invalid', now()),
  ('c0e00000-0000-4000-8001-000000000003', 'staff@example.invalid', now()),
  ('c0e00000-0000-4000-8001-000000000005', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8001-000000000001', 'owner'),
  ('c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8001-000000000002', 'admin'),
  ('c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8001-000000000003', 'staff'),
  ('c0e00000-0000-4000-8000-00000000000b', 'c0e00000-0000-4000-8001-000000000005', 'owner');
insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('c0e00000-0000-4000-8002-000000000001', 'c0e00000-0000-4000-8000-00000000000a', 'Teller', 'teller', true, 0),
  ('c0e00000-0000-4000-8002-000000000002', 'c0e00000-0000-4000-8000-00000000000b', 'Snacks', 'snacks', true, 0);
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, selling_price_gross_cents, selling_price_net_cents,
  tax_rate, is_available, is_sold_out, sort_order, purchase_price_net_cents) values
  ('c0e00000-0000-4000-8003-000000000001', 'c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8002-000000000001', 'Köfte', 'koefte', 690, 690, 645, 7, true, false, 1, 200),
  ('c0e00000-0000-4000-8003-000000000002', 'c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8002-000000000001', 'Red Bull', 'red-bull', 350, 350, 294, 19, true, false, 2, null),
  ('c0e00000-0000-4000-8003-000000000003', 'c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8002-000000000001', 'Archiv', 'archiv', 500, 500, 467, 7, false, false, 3, 100),
  ('c0e00000-0000-4000-8003-000000000004', 'c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8002-000000000001', 'Teller', 'teller', 1290, 1290, 1206, 7, true, false, 4, 300),
  ('c0e00000-0000-4000-8003-000000000005', 'c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8002-000000000001', 'Menü', 'menue', 1190, 1190, 1112, 7, false, false, 5, 300),
  ('c0e00000-0000-4000-8003-000000000011', 'c0e00000-0000-4000-8000-00000000000b', 'c0e00000-0000-4000-8002-000000000002', 'Simit', 'simit', 300, 300, 280, 7, true, false, 1, 50);
update public.products set archived_at = now(), is_available = false, is_sold_out = true where id = 'c0e00000-0000-4000-8003-000000000003';
update public.products set food_cost_net_cents = 250 where id = 'c0e00000-0000-4000-8003-000000000004';
insert into public.product_bundles(tenant_id, product_id) values ('c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8003-000000000005');

-- Runs p_sql as p_role with the JWT subject p_user; an error comes back as 'ERR:<sqlstate>:<hint or message>'.
create schema cp;
create function cp.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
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
create function cp.member(p_user uuid, p_sql text) returns text language sql as $$ select cp.run('authenticated', p_user, p_sql) $$;
-- The product form's save of the purchase price (Data API, the person's login): products.purchase_price_net_cents.
create function cp.set_cost(p_user uuid, p_product uuid, p_cost integer) returns text language sql as $$
  select cp.member(p_user, format($q$ with u as (update public.products set purchase_price_net_cents = %s where id = %L returning id) select count(*)::text from u $q$,
    coalesce(p_cost::text, 'null'), p_product)) $$;
-- The open EK proposals of a product.
create function cp.open(p_product uuid) returns setof public.agent_proposals language sql as $$
  select * from public.agent_proposals where target_id = p_product and status = 'proposed' and payload ? 'costChange' order by created_at $$;
grant usage on schema cp to anon, authenticated, service_role;
grant execute on function cp.run(text, uuid, text), cp.member(uuid, text) to anon, authenticated, service_role;
