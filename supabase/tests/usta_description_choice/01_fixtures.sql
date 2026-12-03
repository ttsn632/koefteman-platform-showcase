-- Usta im Sortiment: a description with allergen information. Synthetic data only; disposable networkless DB.
-- A: owner and staff, one category and Lahmacun (no description). B: another restaurant with its own owner.
insert into public.tenants(id, name, slug, is_active) values
  ('d1e00000-0000-4000-8000-00000000000a', 'Beschreibung A', 'beschreibung-a', true),
  ('d1e00000-0000-4000-8000-00000000000b', 'Beschreibung B', 'beschreibung-b', true);
insert into auth.users(id, email, created_at) values
  ('d1e00000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('d1e00000-0000-4000-8001-000000000003', 'staff@example.invalid', now()),
  ('d1e00000-0000-4000-8001-000000000005', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('d1e00000-0000-4000-8000-00000000000a', 'd1e00000-0000-4000-8001-000000000001', 'owner'),
  ('d1e00000-0000-4000-8000-00000000000a', 'd1e00000-0000-4000-8001-000000000003', 'staff'),
  ('d1e00000-0000-4000-8000-00000000000b', 'd1e00000-0000-4000-8001-000000000005', 'owner');
insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('d1e00000-0000-4000-8002-000000000001', 'd1e00000-0000-4000-8000-00000000000a', 'Teller', 'teller', true, 0);
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, selling_price_gross_cents, selling_price_net_cents,
  tax_rate, is_available, is_sold_out, sort_order) values
  ('d1e00000-0000-4000-8003-000000000001', 'd1e00000-0000-4000-8000-00000000000a', 'd1e00000-0000-4000-8002-000000000001', 'Lahmacun', 'lahmacun', 400, 400, 374, 7, true, false, 1);

-- Runs p_sql as p_role with the JWT subject p_user; an error comes back as 'ERR:<sqlstate>:<hint or message>'.
create schema ud;
create function ud.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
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
create function ud.member(p_user uuid, p_sql text) returns text language sql as $$ select ud.run('authenticated', p_user, p_sql) $$;
-- Stores proposals as the Worker does (service role) for p_user.
create function ud.record(p_tenant uuid, p_user uuid, p_proposals jsonb) returns jsonb language plpgsql as $$
declare v text; begin
  v := ud.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, p_tenant, p_user, p_proposals));
  if v like 'ERR:%' then raise exception 'record failed: %', v; end if;
  return v::jsonb;
end $$;
-- A new product with a description and its allergenHint.
create function ud.create(p_name text, p_description text, p_hint jsonb) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', p_name, 'priceCents', 750, 'taxRate', 7,
    'categoryId', 'd1e00000-0000-4000-8002-000000000001', 'description', p_description, 'isAvailable', true, 'allergenHint', p_hint)) $$;
grant usage on schema ud to anon, authenticated, service_role;
grant execute on function ud.run(text, uuid, text), ud.member(uuid, text) to anon, authenticated, service_role;
