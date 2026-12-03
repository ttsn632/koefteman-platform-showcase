-- HelloCash fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, admin and staff, two categories, three products. Tenant two: its own owner and product.
-- Tenant three: suspended, connected, with a queued job (must never be claimed). Nobody has HelloCash yet.
insert into public.tenants(id,name,slug,is_active) values
 ('cc000000-0000-4000-8000-000000000001','HelloCash One','hc-one',true),
 ('cc000000-0000-4000-8000-000000000002','HelloCash Two','hc-two',true),
 ('cc000000-0000-4000-8000-000000000003','HelloCash Suspended','hc-three',true);
insert into auth.users(id,email,created_at) values
 ('cc000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('cc000000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('cc000000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('cc000000-0000-4000-8001-000000000004','owner-two@example.invalid',now()),
 ('cc000000-0000-4000-8001-000000000005','owner-three@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8001-000000000001','owner'),
 ('cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8001-000000000002','admin'),
 ('cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8001-000000000003','staff'),
 ('cc000000-0000-4000-8000-000000000002','cc000000-0000-4000-8001-000000000004','owner'),
 ('cc000000-0000-4000-8000-000000000003','cc000000-0000-4000-8001-000000000005','owner');
insert into public.categories(id,tenant_id,name,slug) values
 ('cc000000-0000-4000-8002-000000000001','cc000000-0000-4000-8000-000000000001','Köfte','koefte'),
 ('cc000000-0000-4000-8002-000000000002','cc000000-0000-4000-8000-000000000001','Getränke','getraenke');
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,selling_price_gross_cents,tax_rate,sku,ean) values
 ('cc000000-0000-4000-8003-000000000001','cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8002-000000000001','Köfte im Brot','koefte-im-brot',850,850,7,'K1',null),
 ('cc000000-0000-4000-8003-000000000002','cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8002-000000000002','Ayran','ayran',250,250,19,null,'0004001'),
 ('cc000000-0000-4000-8003-000000000003','cc000000-0000-4000-8000-000000000001',null,'Pommes','pommes',350,350,7,null,null),
 ('cc000000-0000-4000-8003-000000000004','cc000000-0000-4000-8000-000000000002',null,'Lahmacun','lahmacun',600,600,7,null,null),
 ('cc000000-0000-4000-8003-000000000005','cc000000-0000-4000-8000-000000000003',null,'Döner','doener',700,700,7,null,null);

create schema hc;
grant usage on schema hc to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and rolls its effects back
-- unless p_keep; returns the value or ERR:<sqlstate>.
create function hc.run(p_role text, p_user uuid, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    reset role;
    if not p_keep then raise exception using errcode = 'HC000', message = coalesce(v, '<null>'); end if;
  exception when sqlstate 'HC000' then v := sqlerrm;
  end;
  reset role;
  return v;
end $$;
grant execute on function hc.run(text, uuid, text, boolean) to anon, authenticated, service_role;
-- The admin Worker (service role), kept.
create function hc.svc(p_sql text) returns text language sql as $$ select hc.run('service_role', null, p_sql, true) $$;
-- A member (authenticated with p_user), kept.
create function hc.member(p_user uuid, p_sql text) returns text language sql as $$ select hc.run('authenticated', p_user, p_sql, true) $$;
-- The Worker's connect call for p_actor on p_tenant.
create function hc.connect(p_actor uuid, p_tenant uuid, p_token text, p_company text, p_source text default 'admin_ui') returns text language sql as $$
 select hc.svc(format('select public.save_hellocash_connection_v1(%L,%L,%L,%L,%L,null,%L,%L)::text',
  p_actor, p_tenant, p_token, p_company, 'Köfteman GmbH', '{}', p_source)) $$;
-- The Worker's link call (baseline of article p_external as HelloCash holds it).
create function hc.link(p_actor uuid, p_product uuid, p_external text, p_direction text, p_remote jsonb default null) returns text language sql as $$
 select hc.svc(format('select public.link_hellocash_article_v1(%L,%L,%L,%L,%L,%L,%L,%L,%L)::text',
  p_actor, 'cc000000-0000-4000-8000-000000000001', p_product, p_external, 'HC-'||p_external,
  coalesce(p_remote, '{"name":"Köfte Brot","takeAwayGrossCents":800,"takeAwayTaxRate":7,"categoryId":"7","status":"active"}'::jsonb),
  '2026-10-20T08:00:00Z', p_direction, 'admin_ui')) $$;
create function hc.open_jobs(p_product uuid) returns text language sql as $$
 select coalesce(string_agg(kind||':'||status, ',' order by kind, status), '') from public.integration_jobs
 where subject_id = p_product and status in ('pending','running','held') $$;
