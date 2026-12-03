-- Menu banner fixtures, on top of the menu fixtures (../product_bundles/01_fixtures.sql: tenant A with the menus
-- "Köfte Menü" and "Mini Menü" and owner, staff, kitchen; tenant B with "Menü B" and its owner). Adds an admin of A.
-- Synthetic data only; run in a disposable database without internet access.
\set ON_ERROR_STOP on
insert into auth.users(id,email,created_at) values ('b0a20000-0000-4000-8000-000000000102','admin-a@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values (bm.t('a'),'b0a20000-0000-4000-8000-000000000102','admin');
-- Runs p_sql as the current role and asserts it fails with p_state.
create function bm.fails(p_sql text, p_state text) returns void language plpgsql as $$
begin
 execute p_sql;
 raise exception 'expected % from: %', p_state, p_sql;
exception when others then
 if sqlstate<>p_state then raise exception 'expected % but got % (%) from: %', p_state, sqlstate, sqlerrm, p_sql; end if;
end $$;
-- A banner of tenant p_tenant: source <tenant>/<id>.jpg, crops <tenant>/<render>-carousel.jpg and -card.jpg.
create function bm.banner(p_tenant uuid, p_source text, p_render text) returns jsonb language sql immutable as $$
 select jsonb_build_object('source', p_tenant || '/' || p_source || '.jpg',
  'carousel', p_tenant || '/' || p_render || '-carousel.jpg', 'card', p_tenant || '/' || p_render || '-card.jpg',
  'crops', jsonb_build_object('carousel', jsonb_build_object('x', 0, 'y', 0.125, 'w', 1, 'h', 0.75),
                               'card', jsonb_build_object('x', 0.2, 'y', 0, 'w', 0.6, 'h', 1))) $$;
grant execute on all functions in schema bm to anon, authenticated;
