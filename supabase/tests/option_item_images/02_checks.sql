-- Option item images (202611281201, docs/OPTION_RULES.md "Bilder der Optionen"). Product Köfte Classic bm.p('01') offers
-- the group Saucen (Knoblauch bm.p('41'), Ketchup bm.p('42')) and Extras Köfte (Käse, Extra Fleisch, the free-text
-- option Extra scharf). Knoblauch is made "Nur als Option" (not in the shop on its own): guests cannot read it from
-- products, so its photo has to come with the config. Synthetic data only.
\set ON_ERROR_STOP on
create function bm.config_items(p_product uuid default 'b0a20000-0000-4000-8001-000000000001') returns jsonb language sql as $$
 select public.get_product_options_v1('b0a20000-0000-4000-8000-00000000000a', p_product) -> 'items' $$;
create function bm.item(p_items jsonb, p_id uuid) returns jsonb language sql immutable as $$
 select e from jsonb_array_elements(p_items) e where e ->> 'id' = p_id::text $$;
-- The config without the new key, to compare with the config before.
create function bm.without_images(p_items jsonb) returns jsonb language sql immutable as $$
 select coalesce(jsonb_agg(e - 'imagePath' order by n), '[]'::jsonb) from jsonb_array_elements(p_items) with ordinality x(e, n) $$;
grant execute on all functions in schema bm to anon, authenticated, service_role;
create table bm.before(items jsonb);
grant all on bm.before to anon, authenticated;

update public.products set is_available = false where id = bm.p('41');
-- Uploaded files: photo 01 with its library copy and the crops 02 of Knoblauch (as the Storage API stores them).
insert into storage.objects(bucket_id, name, metadata)
 select 'product-images', n, '{"mimetype":"image/jpeg","size":1000}'
 from unnest(array[bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '01', '-thumb'), bm.f(bm.t('a'), '02', '-square'), bm.f(bm.t('a'), '02', '-wide'), bm.f(bm.t('a'), '02', '-small')]) n;

-- O-01 without a photo every option carries "imagePath": null, also the free-text option.
set role anon;
select bm.as_anon() \g /dev/null
insert into bm.before select bm.config_items();
reset role;
do $$ declare items jsonb := (select items from bm.before); e jsonb; begin
 assert jsonb_array_length(items) = 5, items::text;
 for e in select * from jsonb_array_elements(items) loop
  assert e ? 'imagePath' and e -> 'imagePath' = 'null', e::text;
 end loop;
 assert bm.item(items, bm.i('0101')) ->> 'name' = 'Knoblauch', 'the option-only product is still offered: ' || items::text;
 raise notice 'PASS O-01 without a photo every option of the config carries imagePath null';
end $$;

-- O-02 the admin sets the photo of the option-only Knoblauch (set_product_image_v1, as under Extras & Optionen).
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
select bm.add(bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '01', '-thumb')) \g /dev/null
do $$ begin
 assert bm.set(bm.p('41'), bm.image(bm.t('a'), '01', '02')) not like 'ERR%', 'the admin could not set the photo of an option product';
end $$;
reset role;

-- O-03 guests get the square crop of Knoblauch in the config (they cannot read the product itself); the other options
-- stay without; prices, names and every other key are unchanged.
set role anon;
select bm.as_anon() \g /dev/null
do $$ declare items jsonb := bm.config_items(); begin
 assert bm.item(items, bm.i('0101')) ->> 'imagePath' = bm.f(bm.t('a'), '02', '-square'), items::text;
 assert bm.item(items, bm.i('0102')) -> 'imagePath' = 'null' and bm.item(items, bm.i('0203')) -> 'imagePath' = 'null', items::text;
 assert bm.without_images(items) = bm.without_images((select b.items from bm.before b)), 'the config changed beyond imagePath: ' || items::text;
 assert not exists (select 1 from public.products where id = 'b0a20000-0000-4000-8001-000000000041'), 'guests read an option-only product';
 raise notice 'PASS O-03 guests read the square photo of an option-only product from the config; nothing else changes';
end $$;
reset role;

-- O-04 the menu config (in-menu option config of a chosen product) carries the same image; the order RPC prices the
-- option as before.
do $$ declare items jsonb := public.product_option_config(bm.t('a'), bm.p('01'), true) -> 'items'; begin
 assert bm.item(items, bm.i('0101')) ->> 'imagePath' = bm.f(bm.t('a'), '02', '-square'), items::text;
 assert (public.option_selection(public.product_option_config(bm.t('a'), bm.p('01')), jsonb_build_array(bm.i('0101'), bm.i('0102'))) ->> 'chargeCents')::int = 50,
  'the second sauce costs its price';
 raise notice 'PASS O-04 the in-menu config carries the image too; option prices are unchanged';
end $$;

-- O-05 removing the photo takes the image out of the config again.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
do $$ begin
 assert bm.set(bm.p('41'), null) not like 'ERR%', 'the admin could not remove the photo';
end $$;
select bm.as_anon() \g /dev/null
reset role;
set role anon;
do $$ declare items jsonb := bm.config_items(); begin
 assert bm.item(items, bm.i('0101')) -> 'imagePath' = 'null', items::text;
 raise notice 'PASS O-05 without the photo the option is a text option again (imagePath null)';
end $$;
reset role;
