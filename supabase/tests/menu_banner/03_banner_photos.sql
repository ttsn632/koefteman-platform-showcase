-- The banner image from OpenAI (202611032601, 202611032602, docs/MENU_BANNER.md "KI-Bild"): metering, the private bucket,
-- the table and its RPCs, the day cap inside the monthly AI budget, the owner's approval and the image in the composition.
-- Runs after 02_checks.sql on the same fixtures. Users: owner A …101, admin A …102, staff A …103, owner B …111. Menus:
-- Köfte Menü bm.p('51') and Mini Menü bm.p('52') of A, Menü B bm.p('92') of B; bm.p('01') (Köfte Classic) is not a menu.
-- Each block raises on failure and prints PASS on success. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Köfte Classic and Pommes of A and Wasser B of B get a photo of their restaurant's media library; Köfte Chili has none.
insert into public.product_media(id, tenant_id, path, width, height) values
 ('b0a2c000-0000-4000-8000-000000000011', bm.t('a'), bm.t('a') || '/b0a2c000-0000-4000-8000-000000000011.jpg', 800, 800),
 ('b0a2c000-0000-4000-8000-000000000012', bm.t('b'), bm.t('b') || '/b0a2c000-0000-4000-8000-000000000012.jpg', 800, 800);
update public.products p set image_media_id = m.id,
  image_crops = '{"square":{"x":0,"y":0,"w":1,"h":1},"wide":{"x":0,"y":0.125,"w":1,"h":0.75}}',
  image_square_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'bbbbbbbbbbbb-square.webp',
  image_wide_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'bbbbbbbbbbbb-wide.webp',
  image_small_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'bbbbbbbbbbbb-small.webp'
 from public.product_media m where m.tenant_id = p.tenant_id and p.id in (bm.p('01'), bm.p('11'), bm.p('91'));
update public.product_bundles set banner = null where tenant_id = bm.t('a');
delete from public.ai_usage_events;

-- start_banner_photo_v1 as the Worker does it (service role): the answer, or "ERR <sqlstate> <hint>".
create function bm.start(p_actor text, p_products uuid[], p_menu uuid default 'b0a20000-0000-4000-8001-000000000051',
  p_anchor uuid default null, p_version text default 'banner-photo-v1', p_source text default 'admin_ui',
  p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
declare v_hint text; begin
 return public.start_banner_photo_v1(('b0a20000-0000-4000-8000-000000000' || p_actor)::uuid, p_tenant, p_menu, p_products, p_anchor,
   p_version, repeat('a', 64), 'gpt-image-2.5-sunburst-2026-09-08', '1536x1152', 'high', p_source)::text;
exception when others then get stacked diagnostics v_hint = pg_exception_hint; return 'ERR ' || sqlstate || ' ' || coalesce(v_hint, ''); end $$;
-- set_banner_photo_status_v1 as whoever is set.
create function bm.decide(p_photo uuid, p_status text, p_source text default 'admin_ui', p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a')
returns text language plpgsql as $$
declare v_hint text; begin
 return public.set_banner_photo_status_v1(p_tenant, p_photo, p_status, p_source)::text;
exception when others then get stacked diagnostics v_hint = pg_exception_hint; return 'ERR ' || sqlstate || ' ' || coalesce(v_hint, ''); end $$;
-- One generated image of menu p_menu (started by the owner, finished as generated).
create function bm.generated(p_menu uuid default 'b0a20000-0000-4000-8001-000000000051') returns uuid language plpgsql as $$
declare v jsonb; begin
 v := bm.start('101', array[bm.p('01'), bm.p('11')], p_menu)::jsonb;
 perform public.finish_banner_photo_v1(bm.t('a'), (v ->> 'id')::uuid, 'generated', null, 'req_1', 5200, 6240, 0.2288);
 return (v ->> 'id')::uuid;
end $$;
grant execute on all functions in schema bm to anon, authenticated, service_role;

-- BP-01 the bucket is private (PNG, 8 MB); clients reach only the read policy and the owner's decision; the Worker's
-- functions belong to the service role; the table is read by owners and admins and written by nobody directly.
do $$ declare b record; f text; begin
 select * into strict b from storage.buckets where id = 'menu-banner-photos';
 assert not b.public and b.file_size_limit = 8388608 and b.allowed_mime_types = array['image/png'], 'bucket ' || row_to_json(b)::text;
 foreach f in array array['public.start_banner_photo_v1(uuid,uuid,uuid,uuid[],uuid,text,text,text,text,text,text)',
   'public.finish_banner_photo_v1(uuid,uuid,text,text,text,integer,integer,numeric)',
   'public.banner_photo_budget_allows_v1(uuid)', 'public.banner_photo_limits()'] loop
  assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'clients may execute ' || f;
  assert has_function_privilege('service_role', f, 'execute'), 'service_role may not execute ' || f;
 end loop;
 foreach f in array array['public.banner_photo_budget_day(uuid)', 'public.banner_photo_in_use(uuid,uuid)', 'public.banner_photo_json(public.menu_banner_photos)'] loop
  assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'clients may execute ' || f;
 end loop;
 assert has_function_privilege('authenticated', 'public.set_banner_photo_status_v1(uuid,uuid,text,text)', 'execute');
 assert not has_function_privilege('anon', 'public.set_banner_photo_status_v1(uuid,uuid,text,text)', 'execute');
 assert has_table_privilege('authenticated', 'public.menu_banner_photos', 'select');
 foreach f in array array['insert', 'update', 'delete'] loop
  assert not has_table_privilege('authenticated', 'public.menu_banner_photos', f), 'members may ' || f;
  assert not has_table_privilege('service_role', 'public.menu_banner_photos', f), 'service_role may ' || f;
 end loop;
 assert not has_table_privilege('anon', 'public.menu_banner_photos', 'select'), 'guests may read';
 assert public.menu_banner_photo_object_tenant('menu-banner-photos', bm.t('a') || '/' || bm.p('51') || '.png') = bm.t('a');
 assert public.menu_banner_photo_object_tenant('menu-banner-photos', bm.t('a') || '/' || bm.p('51') || '.jpg') is null, 'jpg';
 assert public.menu_banner_photo_object_tenant('menu-banners', bm.t('a') || '/' || bm.p('51') || '.png') is null, 'other bucket';
 raise notice 'PASS BP-01 private PNG bucket (8 MB), Worker functions service role only, table read-only for members';
end $$;

-- BP-02 metering: feature banner.photo at the pinned snapshot's price (input 8, output 30 EUR per 1 million tokens).
do $$ declare r jsonb; begin
 r := public.record_ai_usage_v1(bm.t('a'), 'banner.photo', 'openai:gpt-image-2.5-sunburst-2026-09-08', 5200, 6240, 'banner-photo:check');
 assert (r ->> 'recorded')::boolean and (r ->> 'costEur')::numeric = 0.2288, r::text;
 assert (select priced_as from public.ai_usage_events where request_id = 'banner-photo:check') = 'openai:gpt-image-2.5-sunburst-2026-09-08';
 r := public.record_ai_usage_v1(bm.t('a'), 'banner.photo', 'openai:gpt-image-1.5', 1000000, 0, 'banner-photo:fallback');
 assert (r ->> 'costEur')::numeric = 8, r::text;
 begin perform public.record_ai_usage_v1(bm.t('a'), 'banner.video', 'openai:x', 1, 1); raise exception 'unknown feature recorded';
 exception when sqlstate '22023' then null; end;
 delete from public.ai_usage_events;
 raise notice 'PASS BP-02 banner.photo recorded at the image prices of the pinned snapshot and the fallback';
end $$;

-- BP-03 start: owners and admins of an active restaurant, never Usta; only the restaurant's own menu and own product photos
-- (in the chosen order, with names and square crops); the style anchor only an approved image and only with prompt v1.1.
begin;
do $$ declare r jsonb; e text; begin
 r := bm.start('102', array[bm.p('11'), bm.p('01')])::jsonb;
 assert (r ->> 'allowed')::boolean and r ->> 'menuName' = 'Köfte Menü' and r ->> 'anchorPath' is null, r::text;
 assert jsonb_path_query_array(r -> 'items', '$[*].productId') = jsonb_build_array(bm.p('11'), bm.p('01')), 'order ' || r::text;
 assert r -> 'items' -> 0 ->> 'path' like bm.t('a') || '/%-square.webp' and r -> 'items' -> 0 ->> 'name' is not null, r::text;
 assert (r ->> 'imagesToday')::integer = 1 and (r ->> 'dailyImages')::integer = 10, r::text;
 assert (select status from public.menu_banner_photos where id = (r ->> 'id')::uuid) = 'pending';
 assert (select reference_media_ids from public.menu_banner_photos where id = (r ->> 'id')::uuid)
   = (select array_agg(image_media_id order by array_position(array[bm.p('11'), bm.p('01')], id)) from public.products where id in (bm.p('11'), bm.p('01')));
 foreach e in array array[
   bm.start('103', array[bm.p('01')]), bm.start('111', array[bm.p('01')]),
   bm.start('101', array[bm.p('01')], p_source => 'ai')] loop
  assert e like 'ERR 42501%', e;
 end loop;
 assert bm.start('101', array[bm.p('01')], p_source => 'ai') = 'ERR 42501 ai_not_allowed';
 assert bm.start('101', array[bm.p('02')]) = 'ERR 22023 not_own_photo', 'product without photo';
 assert bm.start('101', array[bm.p('01'), bm.p('91')]) = 'ERR 22023 not_own_photo', 'product of B';
 assert bm.start('101', array[bm.p('01'), bm.p('01')]) = 'ERR 22023 invalid_photos', 'twice';
 assert bm.start('101', array[]::uuid[]) = 'ERR 22023 invalid_photos', 'none';
 assert bm.start('101', array[bm.p('01')], bm.p('92')) = 'ERR P0002 menu_not_found', 'menu of B';
 assert bm.start('101', array[bm.p('01')], bm.p('01')) = 'ERR P0002 menu_not_found', 'not a menu';
 assert bm.start('101', array[bm.p('01')], p_anchor => (r ->> 'id')::uuid, p_version => 'banner-photo-v1.1') = 'ERR 22023 invalid_anchor', 'pending anchor';
 assert bm.start('101', array[bm.p('01')], p_version => 'banner-photo-v1.1') = 'ERR 22023 invalid_prompt', 'v1.1 without anchor';
 assert bm.start('101', array[bm.p('01')], p_version => 'banner-photo-v2') = 'ERR 22023 invalid_prompt', 'unknown version';
 assert (select count(*) from public.menu_banner_photos) = 1, 'a refused start reserved an image';
 raise notice 'PASS BP-03 start: owners/admins only, not Usta, own menu and own product photos in order, anchor only approved with v1.1';
end $$;
rollback;

-- BP-04 the guard: the monthly budget first, then 3 EUR per day, then 10 images per day (every attempt counts), each with
-- its German message; the day is the restaurant's.
begin;
do $$ declare r jsonb; i integer; begin
 for i in 1..10 loop
  r := bm.start('101', array[bm.p('01')])::jsonb;
  assert (r ->> 'allowed')::boolean, i || ': ' || r::text;
  perform public.finish_banner_photo_v1(bm.t('a'), (r ->> 'id')::uuid, 'failed', 'openai_unavailable');
 end loop;
 r := bm.start('101', array[bm.p('01')])::jsonb;
 assert not (r ->> 'allowed')::boolean and r ->> 'reason' = 'daily_images_exhausted'
   and r ->> 'message' = 'Tageslimit für KI-Bilder erreicht: heute 10 von 10 Bildern erzeugt. Morgen geht es weiter.', r::text;
 assert (select count(*) from public.menu_banner_photos) = 10, 'refused attempt reserved';
 -- Yesterday's attempts do not count.
 update public.menu_banner_photos set created_at = now() - interval '2 days';
 assert (bm.start('101', array[bm.p('01')])::jsonb ->> 'allowed')::boolean, 'yesterday counted';
 -- 3 EUR of banner images today: refused, whatever the images.
 perform public.record_ai_usage_v1(bm.t('a'), 'banner.photo', 'openai:gpt-image-2.5-sunburst-2026-09-08', 0, 100000, 'banner-photo:big');
 r := bm.start('101', array[bm.p('01')])::jsonb;
 assert r ->> 'reason' = 'daily_budget_exhausted' and r ->> 'message' = 'Tagesbudget für KI-Bilder erreicht: heute 3,00 von 3,00 € verbraucht. Morgen geht es weiter.', r::text;
 -- Usta's spend does not count toward the banner's day.
 delete from public.ai_usage_events;
 perform public.record_ai_usage_v1(bm.t('a'), 'agent.orders', 'anthropic:claude-haiku-5-5', 0, 10000000, 'agent:big');
 r := public.banner_photo_budget_allows_v1(bm.t('a'));
 assert (r ->> 'usedTodayEur')::numeric = 0, r::text;
 -- The monthly budget wins: 0 EUR budget pauses at once.
 insert into public.tenant_ai_budgets(tenant_id, monthly_budget_eur, updated_source) values (bm.t('a'), 0, 'api')
   on conflict (tenant_id) do update set monthly_budget_eur = 0;
 r := bm.start('101', array[bm.p('01')])::jsonb;
 assert r ->> 'reason' = 'budget_exhausted' and (r ? 'dailyImages'), r::text;
 raise notice 'PASS BP-04 guard: month, then 3 EUR and 10 images per day (every attempt), with German messages';
end $$;
rollback;

-- BP-05 finish: generated stores the file name <tenant>/<id>.png and audits bundle.banner_photo_generated; a failure needs
-- a code; a finished attempt is never changed again.
begin;
do $$ declare v_id uuid; r jsonb; a record; begin
 v_id := (bm.start('102', array[bm.p('01')])::jsonb ->> 'id')::uuid;
 r := public.finish_banner_photo_v1(bm.t('a'), v_id, 'generated', null, 'req_1', 5200, 6240, 0.2288);
 assert r ->> 'status' = 'generated' and r ->> 'path' = bm.t('a') || '/' || v_id || '.png' and (r ->> 'costEur')::numeric = 0.2288, r::text;
 select * into strict a from public.tenant_admin_audit_events where action = 'bundle.banner_photo_generated' and next ->> 'photoId' = v_id::text;
 assert a.target = bm.p('51')::text and a.actor_role = 'admin' and a.source = 'admin_ui' and a.next ->> 'promptVersion' = 'banner-photo-v1', row_to_json(a)::text;
 begin perform public.finish_banner_photo_v1(bm.t('a'), v_id, 'failed', 'x'); raise exception 'finished twice';
 exception when sqlstate 'P0002' then null; end;
 v_id := (bm.start('101', array[bm.p('01')])::jsonb ->> 'id')::uuid;
 begin perform public.finish_banner_photo_v1(bm.t('a'), v_id, 'rejected'); raise exception 'rejected without code';
 exception when sqlstate '22023' then null; end;
 begin perform public.finish_banner_photo_v1(bm.t('b'), v_id, 'generated'); raise exception 'finished for another restaurant';
 exception when sqlstate 'P0002' then null; end;
 r := public.finish_banner_photo_v1(bm.t('a'), v_id, 'rejected', 'top_left_busy', null, 5200, 6240, 0.2288);
 assert r ->> 'path' is null and r ->> 'errorCode' = 'top_left_busy', r::text;
 raise notice 'PASS BP-05 finish: generated with its file and audited, failures with a code, never twice';
end $$;
rollback;

-- BP-06 the owner's decision and reading: owners and admins approve (one image per menu; the previous becomes replaced)
-- and discard; staff, other restaurants and Usta are refused; members read the rows and files of their restaurant only.
begin;
create table bm.photos(name text primary key, id uuid);
grant select on bm.photos to authenticated;
insert into bm.photos values ('one', bm.generated()), ('two', bm.generated()), ('three', bm.generated());
insert into storage.objects(bucket_id, name, metadata) values
 ('menu-banner-photos', bm.t('a') || '/' || (select id from bm.photos where name = 'one') || '.png', '{"mimetype":"image/png","size":1000}');
truncate bm.results;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff approves', bm.decide((select id from bm.photos where name = 'one'), 'approved')),
 ('staff reads', (select count(*) from public.menu_banner_photos)::text),
 ('staff file', (select count(*) from storage.objects where bucket_id = 'menu-banner-photos')::text);
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b approves', bm.decide((select id from bm.photos where name = 'one'), 'approved')),
 ('owner b in b', bm.decide((select id from bm.photos where name = 'one'), 'approved', 'admin_ui', bm.t('b'))),
 ('owner b reads', (select count(*) from public.menu_banner_photos)::text),
 ('owner b file', (select count(*) from storage.objects where bucket_id = 'menu-banner-photos')::text);
select bm.as_user('b0a20000-0000-4000-8000-000000000101') \g /dev/null
insert into bm.results values ('usta approves', bm.decide((select id from bm.photos where name = 'one'), 'approved', 'ai')),
 ('owner approves one', bm.decide((select id from bm.photos where name = 'one'), 'approved')),
 ('owner reads', (select count(*) from public.menu_banner_photos)::text),
 ('owner file', (select count(*) from storage.objects where bucket_id = 'menu-banner-photos')::text);
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('admin approves two', bm.decide((select id from bm.photos where name = 'two'), 'approved')),
 ('admin discards three', bm.decide((select id from bm.photos where name = 'three'), 'discarded')),
 ('admin approves three', bm.decide((select id from bm.photos where name = 'three'), 'approved')),
 ('admin writes', bm.try(format('update public.menu_banner_photos set status = %L', 'approved')));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); a record; begin
 assert r ->> 'staff approves' like 'ERR 42501%' and r ->> 'staff reads' = '0' and r ->> 'staff file' = '0', r::text;
 assert r ->> 'owner b approves' like 'ERR 42501%' and r ->> 'owner b in b' = 'ERR P0002 not_found', r::text;
 assert r ->> 'owner b reads' = '0' and r ->> 'owner b file' = '0', r::text;
 assert r ->> 'usta approves' = 'ERR 42501 ai_not_allowed', r::text;
 assert (r ->> 'owner approves one')::jsonb ->> 'status' = 'approved' and r ->> 'owner reads' = '3' and r ->> 'owner file' = '1', r::text;
 assert (r ->> 'admin approves two')::jsonb ->> 'status' = 'approved', r::text;
 assert (select status from public.menu_banner_photos where id = (select id from bm.photos where name = 'one')) = 'replaced', 'one approved image per menu';
 assert (r ->> 'admin discards three')::jsonb ->> 'status' = 'discarded' and r ->> 'admin approves three' = 'ERR 22023 not_approvable', r::text;
 assert r ->> 'admin writes' = '42501', r::text;
 select * into strict a from public.tenant_admin_audit_events where action = 'bundle.banner_photo_approved'
   and next ->> 'photoId' = (select id::text from bm.photos where name = 'two');
 assert a.actor_role = 'admin' and a.previous ->> 'status' = 'generated', row_to_json(a)::text;
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'bundle.banner_photo_discarded'), 'discard audited';
 raise notice 'PASS BP-06 owners/admins approve (one per menu) and discard, audited; staff, other restaurants and Usta refused; reads per restaurant';
end $$;
rollback;

-- BP-07 the image in the composition: only with Coupon Foto and only an approved image of the same menu; an image a stored
-- banner uses cannot be discarded or cleaned up. Banners without "cutout" stay valid.
begin;
create table bm.photos(name text primary key, id uuid);
grant select on bm.photos to authenticated;
insert into bm.photos values ('approved', bm.generated()), ('generated', bm.generated()), ('other menu', bm.generated(bm.p('52')));
update public.menu_banner_photos set status = 'approved' where id in (select id from bm.photos where name in ('approved', 'other menu'));
create function bm.cut(p_cutout text, p_template text default 'photo') returns jsonb language sql immutable as $$
 select (bm.banner('b0a20000-0000-4000-8000-00000000000a', bm.o('61'), bm.o('62')) - 'crops')
  || jsonb_build_object('crops', '{"carousel":{"x":0,"y":0,"w":1,"h":1},"card":{"x":0,"y":-0.1666667,"w":1,"h":1.3333333}}'::jsonb,
   'composition', jsonb_build_object('template', p_template, 'color', '#d92423', 'title', 'Köfte Menü', 'badge', '', 'showSaving', true,
    'validUntil', null, 'photos', jsonb_build_array(bm.p('01'), bm.p('11')), 'priceCents', 1150, 'singleCents', null)
    || case when p_cutout is null then '{}'::jsonb else jsonb_build_object('cutout', p_cutout) end) $$;
grant execute on function bm.cut(text, text) to authenticated;
truncate bm.results;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('src', bm.put(bm.f(bm.t('a'), '61'))), ('car', bm.put(bm.f(bm.t('a'), '62', '-carousel'))), ('crd', bm.put(bm.f(bm.t('a'), '62', '-card')));
insert into bm.results values
 ('generated', bm.set(bm.p('51'), bm.cut((select id::text from bm.photos where name = 'generated')))),
 ('other menu', bm.set(bm.p('51'), bm.cut((select id::text from bm.photos where name = 'other menu')))),
 ('free id', bm.set(bm.p('51'), bm.cut('b0a2d000-0000-4000-8000-000000000099'))),
 ('not an id', bm.set(bm.p('51'), bm.cut('x.png'))),
 ('coupon rot', bm.set(bm.p('51'), bm.cut((select id::text from bm.photos where name = 'approved'), 'red'))),
 ('approved', bm.set(bm.p('51'), bm.cut((select id::text from bm.photos where name = 'approved')))),
 ('discard in use', bm.decide((select id from bm.photos where name = 'approved'), 'discarded'));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); k text; begin
 foreach k in array array['generated', 'other menu', 'free id', 'not an id', 'coupon rot'] loop
  assert r ->> k = 'ERR 22023', k || ': ' || (r ->> k);
 end loop;
 assert (r ->> 'approved')::jsonb -> 'banner' -> 'composition' ->> 'cutout' = (select id::text from bm.photos where name = 'approved'), r ->> 'approved';
 assert r ->> 'discard in use' = 'ERR 22023 photo_in_use', r::text;
 assert public.menu_banner_composition_valid(bm.cut(null) -> 'composition'), 'without cutout';
 raise notice 'PASS BP-07 composition names only an approved image of its menu (Coupon Foto); in use: not discarded';
end $$;
rollback;
