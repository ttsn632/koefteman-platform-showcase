-- Kundendisplay: Flyer (202611301201_customer_display_flyers.sql). Runs after 03_receipt_checks.sql in the same session
-- (cd.* harness of 01_fixtures.sql). Each block raises on failure and prints PASS on success. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Setup: an owner for B; restaurant M with its owner and one menu in the shop ("CD Menü" 9.90 €: one required slot
-- with the "CD Köfte"); one display each for A, B and M.
insert into public.tenants(id,name,slug,is_active) values ('f3000000-0000-4000-8000-00000000000c','CD Restaurant M','cd-m',true);
insert into auth.users(id,email,created_at) values
 ('f3000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000221','owner-m@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000211','owner'),
 ('f3000000-0000-4000-8000-00000000000c','f3000000-0000-4000-8000-000000000221','owner');
insert into cd.actors values ('owner_b','f3000000-0000-4000-8000-000000000211'),('owner_m','f3000000-0000-4000-8000-000000000221');
insert into public.products(id,tenant_id,name,slug,price_cents,tax_rate,is_available,sort_order) values
 ('f3000000-0000-4000-8001-000000000001','f3000000-0000-4000-8000-00000000000c','CD Köfte','cd-koefte',750,7,true,1),
 ('f3000000-0000-4000-8001-000000000002','f3000000-0000-4000-8000-00000000000c','CD Menü','cd-menue',990,7,true,2);
insert into public.product_bundles(tenant_id,product_id) values ('f3000000-0000-4000-8000-00000000000c','f3000000-0000-4000-8001-000000000002');
insert into public.product_option_groups(id,tenant_id,name,kind,min_selections,max_selections,is_required,free_selection_count,sort_order) values
 ('f3000000-0000-4000-8002-000000000001','f3000000-0000-4000-8000-00000000000c','Hauptgericht','bundle_slot',1,1,true,0,1);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order) values
 ('f3000000-0000-4000-8003-000000000001','f3000000-0000-4000-8000-00000000000c','f3000000-0000-4000-8002-000000000001','CD Köfte',0,
  'f3000000-0000-4000-8001-000000000001',null,1,1);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
 ('f3000000-0000-4000-8000-00000000000c','f3000000-0000-4000-8001-000000000002','f3000000-0000-4000-8002-000000000001',1);
create temp table fl(name text primary key, value text);
grant select on fl to public;
create function cd.display(p_actor text, p_tenant text, p_counter text) returns text language plpgsql as $$
declare c text; begin
  perform cd.new_client();
  c := cd.pair(p_actor, p_tenant, p_counter)::jsonb ->> 'code';
  return cd.claim(c) ->> 'token';
end $$;
create function cd.slides(p_token text) returns jsonb language sql as $$
  select cd.as('anon', format('select coalesce(public.get_customer_display_slides_v1(%L)::text, ''null'')', p_token))::jsonb;
$$;
-- A flyer image in a business's folder as the Storage API would store it (uploaded by p_actor).
create function cd.upload(p_actor text, p_tenant text, p_type text default 'image/webp', p_size integer default 120000) returns text language sql as $$
  select cd.as(p_actor, format($q$insert into storage.objects(bucket_id, name, metadata) values ('customer-display-flyers', %L, %L::jsonb) returning name$q$,
    p_tenant || '/' || gen_random_uuid() || case p_type when 'image/png' then '.png' when 'image/jpeg' then '.jpg' else '.webp' end,
    jsonb_build_object('mimetype', p_type, 'size', p_size)));
$$;
create function cd.add_flyer(p_actor text, p_tenant text, p_path text, p_title text default '', p_w integer default 2048, p_h integer default 1536) returns text language sql as $$
  select cd.as(p_actor, format('select public.add_customer_display_flyer_v1(%L,%L,%s,%s,%L,''admin_ui'')::text', p_tenant, p_path, p_w, p_h, p_title));
$$;
create function cd.set_flyer(p_actor text, p_tenant text, p_id text, p_active boolean, p_from text, p_until text, p_title text default '') returns text language sql as $$
  select cd.as(p_actor, format('select public.update_customer_display_flyer_v1(%L,%L,%L,%L,%L::date,%L::date,''admin_ui'')::text',
    p_tenant, p_id, p_title, p_active, p_from, p_until));
$$;
-- The raffle deadline for this test database only (the real one is a constant of 202611202101).
create function cd.set_raffle_closes(p_at timestamptz) returns void language plpgsql as $fn$
begin
  execute format('create or replace function public.student_raffle_closes_at() returns timestamptz language sql stable '
    'set search_path = public, pg_temp as %L', format('select %L::timestamptz', p_at));
end $fn$;
create function cd.flyer_ids(p_slides jsonb) returns text language sql as $$
  select coalesce(string_agg(e ->> 'title', ',' order by n), '') from jsonb_array_elements(p_slides -> 'flyers') with ordinality x(e, n);
$$;
do $$ begin
 insert into fl values
  ('a', cd.display('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-fl-a1')),
  ('b', cd.display('kitchen_b', 'f3000000-0000-4000-8000-00000000000b', 'theke-fl-b1')),
  ('m', cd.display('owner_m', 'f3000000-0000-4000-8000-00000000000c', 'theke-fl-m1'));
 assert (select count(*) from fl where value ~ '^[0-9a-f]{64}$') = 3, 'displays not paired';
 raise notice 'PASS FL-00 setup: displays for A, B and the menu restaurant';
end $$;

-- FL-01 privileges: flyers readable by members only (no writes through the Data API), anon reads only the slides by token;
-- the admin RPCs need a session; the bucket is public, JPEG/PNG/WebP up to 5 MB.
do $$ declare p text; begin
 foreach p in array array['select','insert','update','delete'] loop
  assert not has_table_privilege('anon','public.customer_display_flyers',p), 'anon '||p;
 end loop;
 assert has_table_privilege('authenticated','public.customer_display_flyers','select'), 'members cannot read';
 foreach p in array array['insert','update','delete'] loop
  assert not has_table_privilege('authenticated','public.customer_display_flyers',p), 'authenticated '||p;
 end loop;
 assert has_function_privilege('anon','public.get_customer_display_slides_v1(text)','execute'), 'anon cannot read slides';
 foreach p in array array['public.add_customer_display_flyer_v1(uuid,text,integer,integer,text,text)',
   'public.update_customer_display_flyer_v1(uuid,uuid,text,boolean,date,date,text)',
   'public.reorder_customer_display_flyers_v1(uuid,uuid[],text)','public.delete_customer_display_flyer_v1(uuid,uuid,text)'] loop
  assert not has_function_privilege('anon',p,'execute'), 'anon may execute '||p;
  assert has_function_privilege('authenticated',p,'execute'), 'authenticated may not execute '||p;
 end loop;
 assert (select public and file_size_limit = 5242880 and allowed_mime_types = array['image/jpeg','image/png','image/webp']
   from storage.buckets where id = 'customer-display-flyers'), 'bucket';
 raise notice 'PASS FL-01 privileges: members read, writes only through the RPCs, anon only the slides by token';
end $$;

-- FL-02 Storage: owner and admin upload into their own folder; staff, kitchen, cashier, driver, another business and anon
-- do not; nobody uploads into another business's folder or with a guessable name.
do $$ declare a text; v text; begin
 foreach a in array array['owner_a','admin_a'] loop
  v := cd.upload(a, 'f3000000-0000-4000-8000-00000000000a');
  assert v like 'f3000000-0000-4000-8000-00000000000a/%', a||' upload: '||v;
 end loop;
 foreach a in array array['staff_a','kitchen_a','cashier_a','driver_a','nobody','owner_b','anon'] loop
  v := cd.upload(a, 'f3000000-0000-4000-8000-00000000000a');
  assert v like 'ERR:%', a||' uploaded into A: '||v;
 end loop;
 v := cd.as('owner_a', $q$insert into storage.objects(bucket_id, name, metadata) values ('customer-display-flyers', 'f3000000-0000-4000-8000-00000000000a/flyer.webp', '{}') returning name$q$);
 assert v like 'ERR:%', 'guessable name: '||v;
 raise notice 'PASS FL-02 Storage: only owners and admins upload, only into their own folder';
end $$;

-- FL-03 add: owner and admin of A add flyers (audited, appended in order); the other roles, B's owner and anon are
-- refused; a file of B, a missing file, a PDF-typed or 6 MB file and a 31st flyer are refused; the same file again
-- returns its flyer.
do $$ declare a text; v text; f text; n integer; begin
 f := cd.upload('owner_a', 'f3000000-0000-4000-8000-00000000000a');
 v := cd.add_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', f, 'Aktion');
 assert v::jsonb ->> 'title' = 'Aktion' and (v::jsonb ->> 'isActive')::boolean and v::jsonb ->> 'activeFrom' is null, 'add: '||v;
 insert into fl values ('f1', v::jsonb ->> 'id'), ('f1path', f);
 assert cd.add_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', f, 'Aktion')::jsonb ->> 'id' = v::jsonb ->> 'id', 'same file twice';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'customer_display.flyer_added' and target = v::jsonb ->> 'id' and source = 'admin_ui'), 'not audited';
 v := cd.add_flyer('admin_a', 'f3000000-0000-4000-8000-00000000000a', cd.upload('admin_a', 'f3000000-0000-4000-8000-00000000000a'), 'Menüs', 1536, 2048);
 insert into fl values ('f2', v::jsonb ->> 'id');
 assert (v::jsonb ->> 'sortOrder')::int > (select sort_order from public.customer_display_flyers where id = (select value::uuid from fl where name = 'f1')), 'not appended';
 v := cd.add_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', cd.upload('owner_a', 'f3000000-0000-4000-8000-00000000000a'), 'Gewinnspiel');
 insert into fl values ('f3', v::jsonb ->> 'id');
 foreach a in array array['staff_a','kitchen_a','cashier_a','driver_a','nobody','owner_b'] loop
  v := cd.add_flyer(a, 'f3000000-0000-4000-8000-00000000000a', cd.upload('owner_a', 'f3000000-0000-4000-8000-00000000000a'));
  assert v = 'ERR:42501', a||' adds to A: '||v;
 end loop;
 assert cd.as('anon', format('select public.add_customer_display_flyer_v1(%L,%L,10,10)::text', 'f3000000-0000-4000-8000-00000000000a', f)) = 'ERR:42501', 'anon adds';
 f := cd.upload('owner_b', 'f3000000-0000-4000-8000-00000000000b');
 assert cd.add_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', f) = 'ERR:22023', 'file of B';
 assert cd.add_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'f3000000-0000-4000-8000-00000000000a/' || gen_random_uuid() || '.webp') = 'ERR:22023', 'missing file';
 assert cd.add_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', cd.upload('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'application/pdf')) = 'ERR:22023', 'wrong type';
 assert cd.add_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', cd.upload('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'image/png', 6000000)) = 'ERR:22023', '6 MB';
 assert cd.add_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', cd.upload('owner_a', 'f3000000-0000-4000-8000-00000000000a'), 'x', 0, 10) = 'ERR:22023', 'size 0';
 -- B's own flyer (for the isolation checks), then fill B up to 30 and try a 31st.
 v := cd.add_flyer('owner_b', 'f3000000-0000-4000-8000-00000000000b', f, 'Nur B');
 insert into fl values ('fb', v::jsonb ->> 'id');
 insert into public.customer_display_flyers(tenant_id, path, width, height, title, sort_order)
 select 'f3000000-0000-4000-8000-00000000000b', 'f3000000-0000-4000-8000-00000000000b/' || gen_random_uuid() || '.webp', 100, 100, 'B '||g.k, 10 + g.k
   from generate_series(1, 29) g(k);
 select count(*) into n from public.customer_display_flyers where tenant_id = 'f3000000-0000-4000-8000-00000000000b';
 assert n = 30, 'B has '||n;
 assert cd.add_flyer('owner_b', 'f3000000-0000-4000-8000-00000000000b', cd.upload('owner_b', 'f3000000-0000-4000-8000-00000000000b')) = 'ERR:22023', '31st flyer';
 delete from public.customer_display_flyers where tenant_id = 'f3000000-0000-4000-8000-00000000000b' and title like 'B %';
 raise notice 'PASS FL-03 add: owners and admins only, own files only, JPEG/PNG/WebP up to 5 MB, at most 30, audited';
end $$;

-- FL-04 tenant isolation (RLS): members of A read A's flyers only, B's owner and kitchen read none of A's, anon none at
-- all; B's display shows only B's flyer, A's display none of B's.
do $$ declare v text; s jsonb; begin
 assert cd.as('staff_a', $q$select count(*)::text from public.customer_display_flyers$q$) = '3', 'staff of A';
 assert cd.as('owner_a', $q$select count(*)::text from public.customer_display_flyers where tenant_id = 'f3000000-0000-4000-8000-00000000000b'$q$) = '0', 'A reads B';
 assert cd.as('owner_b', $q$select count(*)::text from public.customer_display_flyers where tenant_id = 'f3000000-0000-4000-8000-00000000000a'$q$) = '0', 'B reads A';
 assert cd.as('kitchen_b', $q$select count(*)::text from public.customer_display_flyers$q$) = '1', 'kitchen of B';
 v := cd.as('anon', $q$select count(*)::text from public.customer_display_flyers$q$);
 assert v = 'ERR:42501', 'anon reads flyers: '||v;
 s := cd.slides((select value from fl where name = 'b'));
 assert cd.flyer_ids(s) = 'Nur B', 'B display: '||s::text;
 s := cd.slides((select value from fl where name = 'a'));
 assert cd.flyer_ids(s) = 'Aktion,Menüs,Gewinnspiel', 'A display: '||s::text;
 assert s::text !~ 'f3000000-0000-4000-8000-00000000000b', 'A display shows B';
 assert cd.set_flyer('owner_b', 'f3000000-0000-4000-8000-00000000000a', (select value from fl where name = 'f1'), false, null, null) = 'ERR:42501', 'B changes A';
 assert cd.set_flyer('owner_a', 'f3000000-0000-4000-8000-00000000000a', (select value from fl where name = 'fb'), false, null, null) = 'ERR:P0002', 'A changes B''s flyer';
 assert cd.as('owner_a', format('select public.delete_customer_display_flyer_v1(%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', (select value from fl where name = 'fb'))) = 'ERR:P0002', 'A deletes B''s flyer';
 raise notice 'PASS FL-04 tenant isolation: every business reads and shows only its own flyers';
end $$;

-- FL-05 on/off and date range: the display shows a flyer only while it is switched on and today lies within its range
-- (first and last day inclusive, the business's time zone); a range that ends before it starts is refused; audited.
do $$ declare a text := 'f3000000-0000-4000-8000-00000000000a'; today date := (now() at time zone 'Europe/Berlin')::date; s jsonb; v text; begin
 v := cd.set_flyer('owner_a', a, (select value from fl where name = 'f1'), false, null, null, 'Aktion');
 assert not (v::jsonb ->> 'isActive')::boolean, 'off: '||v;
 assert cd.flyer_ids(cd.slides((select value from fl where name = 'a'))) = 'Menüs,Gewinnspiel', 'switched off still shown';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'customer_display.flyer_changed' and target = (select value from fl where name = 'f1')), 'not audited';
 -- Starts tomorrow / ended yesterday: not shown. Today as first or last day: shown.
 perform cd.set_flyer('admin_a', a, (select value from fl where name = 'f2'), true, (today + 1)::text, null, 'Menüs');
 perform cd.set_flyer('admin_a', a, (select value from fl where name = 'f3'), true, null, (today - 1)::text, 'Gewinnspiel');
 s := cd.slides((select value from fl where name = 'a'));
 assert cd.flyer_ids(s) = '', 'out of range shown: '||s::text;
 perform cd.set_flyer('admin_a', a, (select value from fl where name = 'f2'), true, today::text, today::text, 'Menüs');
 perform cd.set_flyer('admin_a', a, (select value from fl where name = 'f3'), true, (today - 30)::text, today::text, 'Gewinnspiel');
 perform cd.set_flyer('admin_a', a, (select value from fl where name = 'f1'), true, null, (today + 30)::text, 'Aktion');
 assert cd.flyer_ids(cd.slides((select value from fl where name = 'a'))) = 'Aktion,Menüs,Gewinnspiel', 'in range not shown';
 assert cd.set_flyer('owner_a', a, (select value from fl where name = 'f1'), true, (today + 2)::text, (today + 1)::text) = 'ERR:22023', 'until before from';
 assert cd.set_flyer('owner_a', a, (select value from fl where name = 'f1'), null, null, null) = 'ERR:22023', 'no on/off';
 assert cd.set_flyer('staff_a', a, (select value from fl where name = 'f1'), false, null, null) = 'ERR:42501', 'staff changes';
 raise notice 'PASS FL-05 on/off and date range: only switched-on flyers within their days are shown';
end $$;

-- FL-06 order: the display shows the flyers in the saved order; the list must name every flyer of the business exactly
-- once (not one of B, none twice, none missing); audited.
do $$ declare a text := 'f3000000-0000-4000-8000-00000000000a'; f1 text; f2 text; f3 text; fb text; v text; begin
 select value into f1 from fl where name = 'f1'; select value into f2 from fl where name = 'f2';
 select value into f3 from fl where name = 'f3'; select value into fb from fl where name = 'fb';
 v := cd.as('owner_a', format('select public.reorder_customer_display_flyers_v1(%L,%L::uuid[],''admin_ui'')::text', a, array[f3, f1, f2]));
 assert (select string_agg(e ->> 'title', ',' order by n) from jsonb_array_elements(v::jsonb) with ordinality x(e, n)) = 'Gewinnspiel,Aktion,Menüs', 'reorder: '||v;
 assert cd.flyer_ids(cd.slides((select value from fl where name = 'a'))) = 'Gewinnspiel,Aktion,Menüs', 'display order';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'customer_display.flyers_reordered' and tenant_id = a::uuid), 'not audited';
 foreach v in array array[format('%L::uuid[]', array[f3, f1]), format('%L::uuid[]', array[f3, f1, f2, f2]), format('%L::uuid[]', array[f3, f1, fb])] loop
  assert cd.as('owner_a', format('select public.reorder_customer_display_flyers_v1(%L,%s)::text', a, v)) = 'ERR:22023', 'bad list '||v;
 end loop;
 assert cd.as('kitchen_a', format('select public.reorder_customer_display_flyers_v1(%L,%L::uuid[])::text', a, array[f1, f2, f3])) = 'ERR:42501', 'kitchen reorders';
 raise notice 'PASS FL-06 order: shown in the saved order; every flyer exactly once';
end $$;

-- FL-07 delete: the file of a flyer cannot be deleted while the flyer exists; deleting the flyer returns its file, which
-- the owner may then delete; staff may not delete.
do $$ declare a text := 'f3000000-0000-4000-8000-00000000000a'; v text; path text := (select value from fl where name = 'f1path'); begin
 v := cd.as('owner_a', format($q$with d as (delete from storage.objects where bucket_id = 'customer-display-flyers' and name = %L returning 1) select count(*)::text from d$q$, path));
 assert v = '0', 'deleted a file in use: '||v;
 assert cd.as('staff_a', format('select public.delete_customer_display_flyer_v1(%L,%L)::text', a, (select value from fl where name = 'f1'))) = 'ERR:42501', 'staff deletes';
 v := cd.as('owner_a', format('select public.delete_customer_display_flyer_v1(%L,%L,''admin_ui'')::text', a, (select value from fl where name = 'f1')));
 assert v::jsonb ->> 'path' = path and v::jsonb ->> 'bucket' = 'customer-display-flyers', 'delete: '||v;
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'customer_display.flyer_deleted' and target = (select value from fl where name = 'f1')), 'not audited';
 v := cd.as('owner_a', format($q$with d as (delete from storage.objects where bucket_id = 'customer-display-flyers' and name = %L returning 1) select count(*)::text from d$q$, path));
 assert v = '1', 'unused file not deleted: '||v;
 assert cd.flyer_ids(cd.slides((select value from fl where name = 'a'))) = 'Gewinnspiel,Menüs', 'deleted flyer shown';
 raise notice 'PASS FL-07 delete: a file in use stays; the deleted flyer''s file can go';
end $$;

-- FL-08 fallback: a business without a flyer to show gets its shop's menus (name, shop price) and no raffle notice
-- unless its raffle actually runs; never a referral slide, never customer data; once a flyer is on, only flyers.
do $$ declare s jsonb; m text := 'f3000000-0000-4000-8000-00000000000c'; offer jsonb; f text; begin
 s := cd.slides((select value from fl where name = 'm'));
 assert (select array_agg(k order by k) from jsonb_object_keys(s) k) = array['flyers','menus','raffle'], 'keys: '||s::text;
 assert jsonb_array_length(s -> 'flyers') = 0, 'flyers: '||s::text;
 assert jsonb_array_length(s -> 'menus') >= 1, 'no menus: '||s::text;
 select e into offer from jsonb_array_elements(public.get_storefront_menus_v1(m::uuid)) e where e ->> 'productId' = 'f3000000-0000-4000-8001-000000000002'::uuid::text;
 assert exists (select 1 from jsonb_array_elements(s -> 'menus') e where e ->> 'name' = 'CD Menü'
   and (e ->> 'priceCents')::int = (offer -> 'offer' ->> 'priceCents')::int and (offer -> 'offer' ->> 'priceCents')::int = 990),
   'CD Menü with the shop price: '||s::text;
 assert (select bool_and((select array_agg(k order by k) from jsonb_object_keys(e) k) = array['id','image','name','priceCents'])
   from jsonb_array_elements(s -> 'menus') e), 'menu fields: '||s::text;
 assert s -> 'raffle' = 'null'::jsonb, 'raffle without a running raffle: '||s::text;
 assert s::text !~* 'freund|referral|empfehl|werben', 'referral slide: '||s::text;
 -- A sold-out menu is not advertised.
 update public.products set is_sold_out = true where id = 'f3000000-0000-4000-8001-000000000002'::uuid;
 assert not exists (select 1 from jsonb_array_elements(cd.slides((select value from fl where name = 'm')) -> 'menus') e where e ->> 'name' = 'CD Menü'), 'sold out shown';
 update public.products set is_sold_out = false where id = 'f3000000-0000-4000-8001-000000000002'::uuid;
 -- The raffle notice only while the business's raffle runs (before the deadline), with the sign-up QR code if valid.
 insert into public.raffle_auto_entry_tenants(tenant_id) values (m::uuid) on conflict do nothing;
 perform cd.set_raffle_closes(now() + interval '2 days');
 insert into public.customer_display_settings(tenant_id, signup_url, signup_label, signup_until)
 values (m::uuid, 'https://cd-m.example/gewinnspiel', 'Konto anlegen & Lose sichern', now() + interval '2 days')
 on conflict (tenant_id) do update set signup_url = excluded.signup_url, signup_label = excluded.signup_label, signup_until = excluded.signup_until;
 s := cd.slides((select value from fl where name = 'm'));
 assert s -> 'raffle' ->> 'url' = 'https://cd-m.example/gewinnspiel' and s -> 'raffle' ->> 'closesAt' is not null, 'raffle running: '||s::text;
 assert s::text !~* 'freund|referral|empfehl|werben', 'referral slide: '||s::text;
 perform cd.set_raffle_closes(now() - interval '1 hour');
 assert cd.slides((select value from fl where name = 'm')) -> 'raffle' = 'null'::jsonb, 'raffle after the deadline';
 perform cd.set_raffle_closes(timestamptz '2026-12-05 17:00:00 Europe/Berlin');
 delete from public.raffle_auto_entry_tenants where tenant_id = m::uuid;
 -- With a flyer on, the display shows only flyers.
 f := cd.upload('owner_m', m);
 perform cd.add_flyer('owner_m', m, f, 'M Flyer');
 s := cd.slides((select value from fl where name = 'm'));
 assert cd.flyer_ids(s) = 'M Flyer' and jsonb_array_length(s -> 'menus') = 0 and s -> 'raffle' = 'null'::jsonb, 'flyers replace the fallback: '||s::text;
 raise notice 'PASS FL-08 fallback: shop menus with the shop price, raffle only while it runs, never a referral slide';
end $$;

-- FL-09 the display token: a disconnected display and a suspended business read null; no customer data in any answer.
do $$ declare v text; s jsonb; begin
 assert cd.slides('0000000000000000000000000000000000000000000000000000000000000000') = 'null'::jsonb, 'unknown token';
 assert cd.slides('not a token') = 'null'::jsonb, 'bad token';
 v := cd.as('kitchen_b', format('select public.revoke_customer_displays_v1(%L,%L)::text', 'f3000000-0000-4000-8000-00000000000b', 'theke-fl-b1'));
 assert v = '1', 'revoke: '||v;
 assert cd.slides((select value from fl where name = 'b')) = 'null'::jsonb, 'revoked display reads';
 update public.tenants set is_active = false where id = 'f3000000-0000-4000-8000-00000000000a';
 assert cd.slides((select value from fl where name = 'a')) = 'null'::jsonb, 'suspended business reads';
 update public.tenants set is_active = true where id = 'f3000000-0000-4000-8000-00000000000a';
 s := cd.slides((select value from fl where name = 'a'));
 assert s::text !~* 'example\.invalid|Mustermann|0170', 'customer data: '||s::text;
 raise notice 'PASS FL-09 token: disconnected display and suspended business read nothing; no customer data';
end $$;
