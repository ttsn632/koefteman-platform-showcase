-- Kundendisplay, live mitschauen (202611302300). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create temp table lv(name text primary key, value text);
grant select on lv to public;

-- LV-01 the cleaning helper is nobody's but the database's.
do $$ begin
 assert not has_function_privilege('anon','public.customer_display_clean_building(jsonb)','execute'), 'anon may clean';
 assert not has_function_privilege('authenticated','public.customer_display_clean_building(jsonb)','execute'), 'authenticated may clean';
 assert has_function_privilege('authenticated','public.publish_customer_display_v1(uuid,text,jsonb,text)','execute'), 'publish lost its grant';
 assert not has_function_privilege('anon','public.publish_customer_display_v1(uuid,text,jsonb,text)','execute'), 'anon may publish';
 raise notice 'PASS LV-01 privileges unchanged; the building helper is internal';
end $$;

-- LV-02 the product being configured reaches the display with its picture, prices, choices and step, on top of the
-- cart; never customer data or anything the block does not know.
do $$ declare c text; r jsonb; s jsonb; v text; begin
 perform cd.new_client();
 c := cd.pair('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01')::jsonb ->> 'code';
 r := cd.claim(c);
 assert (r ->> 'ok')::boolean, 'claim: '||r::text;
 insert into lv values ('token', r ->> 'token');
 v := cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', $j${
   "phase":"cart","totalCents":690,"depositCents":0,"customerName":"Max Mustermann",
   "items":[{"name":"Ayran","details":[],"quantity":1,"unitCents":690,"lineCents":690}],
   "building":{"kind":"product","productId":"F3000000-0000-4000-8000-0000000000F1","name":"Köfte im Brot",
     "image":{"bucket":"product-images","path":"f3000000-0000-4000-8000-00000000000a/1b2c3d4e-0000-4000-8000-000000000001-square.webp"},
     "baseCents":850,"priceCents":880,"step":"Soße","note":"für Max, Tel. 0170","customerPhone":"0170 1234567",
     "choices":[{"group":"Soße","text":"Knoblauch","cents":0},{"group":"Extras","text":"2× Extra Käse","cents":30,"sub":false,"phone":"0170"},
                {"group":"Hauptgericht","text":"Köfte","cents":0,"sub":true}]}}$j$);
 assert v = '1', 'publish: '||v;
 s := cd.read((select value from lv where name = 'token')) -> 'state';
 assert s ->> 'phase' = 'cart' and jsonb_array_length(s -> 'items') = 1, 'cart kept: '||s::text;
 assert s -> 'building' = $j${"kind":"product","productId":"f3000000-0000-4000-8000-0000000000f1","name":"Köfte im Brot",
   "image":{"bucket":"product-images","path":"f3000000-0000-4000-8000-00000000000a/1b2c3d4e-0000-4000-8000-000000000001-square.webp"},
   "baseCents":850,"priceCents":880,"step":"Soße",
   "choices":[{"group":"Soße","text":"Knoblauch","cents":0},{"group":"Extras","text":"2× Extra Käse","cents":30},
              {"group":"Hauptgericht","text":"Köfte","cents":0,"sub":true}]}$j$::jsonb, 'building: '||(s -> 'building')::text;
 assert s::text !~* 'Mustermann|0170|für Max|note|phone|customer', 'customer data reached the display: '||s::text;
 -- An empty cart while the first product is put together: cart with no items and the block (an older display: idle).
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01',
   '{"phase":"cart","items":[],"totalCents":0,"building":{"kind":"menu","name":"Köfte Menü","baseCents":1190,"priceCents":1190,"choices":[]}}');
 s := cd.read((select value from lv where name = 'token')) -> 'state';
 assert s #>> '{building,name}' = 'Köfte Menü' and s #>> '{building,kind}' = 'menu' and jsonb_array_length(s -> 'items') = 0
   and not (s -> 'building' ? 'image') and not (s -> 'building' ? 'step') and not (s -> 'building' ? 'productId'), 'menu: '||s::text;
 -- Add or cancel: the block is gone.
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', '{"phase":"cart","items":[{"name":"Köfte Menü","quantity":1}]}');
 s := cd.read((select value from lv where name = 'token')) -> 'state';
 assert not (s ? 'building'), 'block after add: '||s::text;
 raise notice 'PASS LV-02 the product being configured: picture, prices, choices, step; cart kept; no customer data';
end $$;

-- LV-03 bounded and guarded: texts cut, garbage cents 0, at most 40 choices; a picture only from product-images or
-- menu-banners, as an object name of the business's own folder; no name, no block; idle, "Danke" and an unknown phase
-- never carry one.
do $$ declare s jsonb; t text := (select value from lv where name = 'token'); begin
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', jsonb_build_object('phase','card','items','[]'::jsonb,
   'building', jsonb_build_object('kind','<script>','name', repeat('K', 200),'baseCents','abc','priceCents', 1.5,'step', repeat('s', 100),
     'productId','not-a-uuid','image', jsonb_build_object('bucket','customer-display-flyers','path','f3000000-0000-4000-8000-00000000000a/x.webp'),
     'choices', (select jsonb_agg(jsonb_build_object('group', repeat('g', 100), 'text', repeat('t', 300), 'cents', 'x', 'sub', 'yes')) from generate_series(1, 50))
       || '[{"text":""},"plain",{"group":"Soße"}]'::jsonb)));
 s := cd.read(t) -> 'state';
 assert s ->> 'phase' = 'card' and s #>> '{building,kind}' = 'product' and length(s #>> '{building,name}') = 80
   and (s #>> '{building,baseCents}')::int = 0 and (s #>> '{building,priceCents}')::int = 0 and length(s #>> '{building,step}') = 60
   and not (s -> 'building' ? 'productId') and not (s -> 'building' ? 'image'), 'bounds: '||left(s::text, 400);
 assert jsonb_array_length(s #> '{building,choices}') = 40 and length(s #>> '{building,choices,0,group}') = 60
   and length(s #>> '{building,choices,0,text}') = 120 and (s #>> '{building,choices,0,cents}')::int = 0
   and not (s #> '{building,choices,0}' ? 'sub'), 'choices: '||left((s #> '{building,choices,0}')::text, 300);
 -- Another business's folder, an address instead of an object name, a path out of the folder: no picture.
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', $j${"phase":"cart","items":[],"building":{"name":"X",
   "image":{"bucket":"product-images","path":"f3000000-0000-4000-8000-00000000000b/1b2c3d4e-square.webp"}}}$j$);
 s := cd.read(t) -> 'state';
 assert s #>> '{building,name}' = 'X' and not (s -> 'building' ? 'image'), 'foreign folder: '||s::text;
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', $j${"phase":"cart","items":[],"building":{"name":"X",
   "image":{"bucket":"product-images","path":"https://evil.example/x.png"}}}$j$);
 assert not ((cd.read(t) -> 'state') -> 'building' ? 'image'), 'an address as picture';
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', $j${"phase":"cart","items":[],"building":{"name":"X",
   "image":{"bucket":"menu-banners","path":"f3000000-0000-4000-8000-00000000000a/../x.png"}}}$j$);
 assert not ((cd.read(t) -> 'state') -> 'building' ? 'image'), 'a path out of the folder';
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', $j${"phase":"cart","items":[],"building":{"name":"X",
   "image":{"bucket":"menu-banners","path":"f3000000-0000-4000-8000-00000000000a/banner-card.webp"}}}$j$);
 assert (cd.read(t) -> 'state') #>> '{building,image,bucket}' = 'menu-banners', 'own menu banner refused';
 -- No name: no block. Idle and thanks never carry one.
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', '{"phase":"cart","items":[],"building":{"name":"  ","priceCents":100}}');
 assert not ((cd.read(t) -> 'state') ? 'building'), 'a block without a name';
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', '{"phase":"idle","building":{"name":"X"}}');
 assert (cd.read(t) -> 'state') = '{"phase":"idle"}'::jsonb, 'idle with a block';
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', '{"phase":"thanks","orderNumber":5,"items":[],"building":{"name":"X"}}');
 assert not ((cd.read(t) -> 'state') ? 'building'), 'thanks with a block';
 raise notice 'PASS LV-03 bounded; picture only from the business''s own public folder; only with cart, card and cash';
end $$;

-- LV-04 the Pfand of the product being configured and a sum-priced menu: depositCents kept when positive, noBase only
-- as true, the negative discount line kept; garbage dropped.
do $$ declare s jsonb; t text := (select value from lv where name = 'token'); begin
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', $j${"phase":"cart","items":[],"building":{
   "kind":"menu","name":"Spar-Menü","baseCents":0,"priceCents":1035,"depositCents":25,"noBase":true,
   "choices":[{"group":"Hauptgericht","text":"Köfte im Brot","cents":890},{"group":"Getränk","text":"Cola","cents":290},
              {"group":"","text":"Menü-Rabatt","cents":-145}]}}$j$);
 s := (cd.read(t) -> 'state') -> 'building';
 assert (s ->> 'depositCents')::int = 25 and s -> 'noBase' = 'true'::jsonb and (s #>> '{choices,2,cents}')::int = -145
   and s #>> '{choices,2,text}' = 'Menü-Rabatt' and s #>> '{choices,2,group}' = '', 'deposit and sum menu: '||s::text;
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', $j${"phase":"cart","items":[],"building":{
   "name":"X","depositCents":-5,"noBase":"yes"}}$j$);
 s := (cd.read(t) -> 'state') -> 'building';
 assert not (s ? 'depositCents') and not (s ? 'noBase'), 'garbage deposit or noBase: '||s::text;
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-live-01', $j${"phase":"cart","items":[],"building":{
   "name":"X","depositCents":"25"}}$j$);
 assert not (((cd.read(t) -> 'state') -> 'building') ? 'depositCents'), 'a deposit as text';
 raise notice 'PASS LV-04 Pfand of the product being configured; sum-priced menu without base, discount line kept';
end $$;
