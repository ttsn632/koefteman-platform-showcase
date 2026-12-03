-- Zutaten fixtures (202611052001, docs/ZUTATEN.md). Synthetic data only; run in a disposable, networkless database.
-- Business one: owner, admin, staff, cashier, kitchen, driver. Business two: an owner. Business three: suspended, an
-- owner. No ingredients yet.
\set ON_ERROR_STOP on

insert into public.tenants(id,name,slug,is_active,currency) values
 ('2a700000-0000-4000-8000-000000000001','Zutaten Test One','zutaten-test-one',true,'EUR'),
 ('2a700000-0000-4000-8000-000000000002','Zutaten Test Two','zutaten-test-two',true,'EUR'),
 ('2a700000-0000-4000-8000-000000000003','Zutaten Test Suspended','zutaten-test-suspended',false,'EUR');
insert into auth.users(id,email,created_at) values
 ('2a700000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('2a700000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('2a700000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('2a700000-0000-4000-8001-000000000004','cashier-one@example.invalid',now()),
 ('2a700000-0000-4000-8001-000000000005','kitchen-one@example.invalid',now()),
 ('2a700000-0000-4000-8001-000000000006','driver-one@example.invalid',now()),
 ('2a700000-0000-4000-8001-000000000011','owner-two@example.invalid',now()),
 ('2a700000-0000-4000-8001-000000000021','owner-suspended@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('2a700000-0000-4000-8000-000000000001','2a700000-0000-4000-8001-000000000001','owner'),
 ('2a700000-0000-4000-8000-000000000001','2a700000-0000-4000-8001-000000000002','admin'),
 ('2a700000-0000-4000-8000-000000000001','2a700000-0000-4000-8001-000000000003','staff'),
 ('2a700000-0000-4000-8000-000000000001','2a700000-0000-4000-8001-000000000004','cashier'),
 ('2a700000-0000-4000-8000-000000000001','2a700000-0000-4000-8001-000000000005','kitchen'),
 ('2a700000-0000-4000-8000-000000000001','2a700000-0000-4000-8001-000000000006','driver'),
 ('2a700000-0000-4000-8000-000000000002','2a700000-0000-4000-8001-000000000011','owner'),
 ('2a700000-0000-4000-8000-000000000003','2a700000-0000-4000-8001-000000000021','owner');

create schema zt;
-- The business: 1, 2 or 3 (suspended).
create function zt.t(p_n int) returns uuid language sql immutable as $$ select ('2a700000-0000-4000-8000-00000000000' || p_n)::uuid $$;
-- The user of a fixture: 'owner', 'admin', 'staff', 'cashier', 'kitchen', 'driver' (business one), 'owner2', 'suspended'.
create function zt.u(p_key text) returns uuid language sql immutable as $$
  select ('2a700000-0000-4000-8001-0000000000' || case p_key when 'owner' then '01' when 'admin' then '02' when 'staff' then '03'
    when 'cashier' then '04' when 'kitchen' then '05' when 'driver' then '06' when 'owner2' then '11' when 'suspended' then '21' end)::uuid $$;
-- Runs p_sql as the user (role authenticated with the JWT subject, as PostgREST does) or as a guest (null) and returns
-- its single value as text, or ERR:<sqlstate>[:<hint>]. Effects are kept.
create function zt.call(p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform set_config('role', case when p_user is null then 'anon' else 'authenticated' end, true);
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := 'ERR:' || sqlstate || coalesce(':' || nullif(v_hint, ''), '');
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- An ingredient as the admin page sends it, p_over merged on top.
create function zt.ing(p_over jsonb default '{}') returns jsonb language sql immutable as $$
  select jsonb_build_object('name', 'Tomaten', 'purchaseUnit', 'kg', 'purchaseQuantity', 5, 'grossPriceCents', 1290, 'supplier', 'Metro') || p_over $$;
-- save_ingredient_v1 as p_user.
create function zt.save(p_user uuid, p_ing jsonb default null, p_id uuid default null, p_source text default 'admin_ui', p_tenant uuid default null)
returns text language sql as $$
  select zt.call(p_user, format('select public.save_ingredient_v1(%L::uuid, %L::uuid, %L::jsonb, %L)::text',
    coalesce(p_tenant, zt.t(1)), p_id, coalesce(p_ing, zt.ing()), p_source)) $$;
-- delete_ingredient_v1 as p_user.
create function zt.del(p_user uuid, p_id uuid, p_source text default 'admin_ui', p_tenant uuid default null) returns text language sql as $$
  select zt.call(p_user, format('select public.delete_ingredient_v1(%L::uuid, %L::uuid, %L)::text', coalesce(p_tenant, zt.t(1)), p_id, p_source)) $$;
-- How many ingredients p_user reads from the table (RLS), optionally of one business.
create function zt.visible(p_user uuid, p_tenant uuid default null) returns int language sql as $$
  select zt.call(p_user, format('select count(*) from public.ingredients where %L::uuid is null or tenant_id = %L::uuid', p_tenant, p_tenant))::int $$;
-- The stored ingredient of business one by name (ignoring case).
create function zt.row(p_name text) returns public.ingredients language sql stable as $$
  select * from public.ingredients where tenant_id = zt.t(1) and lower(name) = lower(p_name) $$;
