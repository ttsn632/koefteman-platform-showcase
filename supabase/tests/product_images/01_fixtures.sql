-- Product photo fixtures, on top of the menu fixtures (../product_bundles/01_fixtures.sql: tenant A with owner, staff,
-- kitchen and the products Köfte Classic bm.p('01'), Köfte Chili bm.p('02'), ...; tenant B with Wasser B bm.p('91') and
-- its owner). Adds an admin of A. Synthetic data only; run in a disposable database without internet access.
\set ON_ERROR_STOP on
insert into auth.users(id,email,created_at) values ('b0a20000-0000-4000-8000-000000000102','admin-a@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values (bm.t('a'),'b0a20000-0000-4000-8000-000000000102','admin');

-- bm.o(nn) is the object id b0a2c000-…-0000000000nn; bm.f(tenant, nn, suffix) the object name <tenant>/<id><suffix>.jpg.
create function bm.o(text) returns text language sql immutable as $$ select 'b0a2c000-0000-4000-8000-0000000000' || $1 $$;
create function bm.f(p_tenant uuid, p_id text, p_suffix text default '') returns text language sql immutable as $$
 select p_tenant || '/' || bm.o(p_id) || p_suffix || '.jpg' $$;
-- Runs p_sql as whoever is set and returns 'ok' or the SQLSTATE.
create function bm.try(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok';
exception when others then return sqlstate; end $$;
-- Uploads a file as whoever is set (an insert into storage.objects, as the Storage API does it).
create function bm.put(p_name text, p_mime text default 'image/jpeg', p_size integer default 1000) returns text language sql as $$
 select bm.try(format('insert into storage.objects(bucket_id,name,metadata) values (%L,%L,%L)', 'product-images', p_name,
  jsonb_build_object('mimetype', p_mime, 'size', p_size))) $$;
-- Deletes a file as whoever is set; the number of files deleted (RLS hides what may not be deleted).
create function bm.del(p_name text) returns text language plpgsql as $$
declare n integer; begin
 delete from storage.objects where bucket_id = 'product-images' and name = p_name;
 get diagnostics n = row_count; return n::text;
exception when others then return sqlstate; end $$;
-- The RPCs as whoever is set; the answer, or "ERR <sqlstate>".
create function bm.add(p_path text, p_thumb text, p_width integer default 4000, p_height integer default 3000, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
begin return public.add_product_media_v1(p_tenant, p_path, p_thumb, p_width, p_height, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate; end $$;
create function bm.set(p_product uuid, p_image jsonb, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
begin return public.set_product_image_v1(p_tenant, p_product, p_image, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate; end $$;
create function bm.drop(p_media text, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
begin return public.delete_product_media_v1(p_tenant, p_media::uuid, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate; end $$;
-- A photo of the 4000 x 3000 photo bm.o(p_media) with the crops bm.o(p_render)-square/-wide/-small: the largest centred
-- square (3000 x 3000 px) and the whole photo as 4:3 (small is the 4:3 crop at row size).
create function bm.image(p_tenant uuid, p_media text, p_render text) returns jsonb language sql immutable as $$
 select jsonb_build_object('mediaId', bm.o(p_media), 'square', bm.f(p_tenant, p_render, '-square'), 'wide', bm.f(p_tenant, p_render, '-wide'), 'small', bm.f(p_tenant, p_render, '-small'),
  'crops', jsonb_build_object('square', jsonb_build_object('x', 0.125, 'y', 0, 'w', 0.75, 'h', 1),
                               'wide', jsonb_build_object('x', 0, 'y', 0, 'w', 1, 'h', 1))) $$;
create function bm.files(p_tenant uuid) returns bigint language sql as $$
 select count(*) from storage.objects where bucket_id = 'product-images' and name like p_tenant || '/%' $$;
grant execute on all functions in schema bm to anon, authenticated, service_role;
grant usage on schema bm to service_role;
