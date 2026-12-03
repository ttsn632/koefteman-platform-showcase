-- Stamp card 2.0 (202610300401) sequential SQL checks in tenant C (Europe/Berlin). Each block raises on failure and
-- prints PASS on success. Order times are set with lt.at (local time of tenant C); the cards exist since 2026-01-01.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- V-01 grants: the new tables are RPC-written, the settings and the reward cost are internal; the cards of 02_checks
-- (saved with the payload of the existing admin UI) have the defaults that keep their behaviour.
do $$ declare t text; begin
 foreach t in array array['loyalty_stamp_card_categories','loyalty_stamp_card_rewards','loyalty_settings'] loop
  assert not has_table_privilege('anon','public.'||t,'select'),'anon reads '||t;
  assert not has_table_privilege('authenticated','public.'||t,'insert') and not has_table_privilege('authenticated','public.'||t,'update')
   and not has_table_privilege('authenticated','public.'||t,'delete'),'authenticated writes '||t;
 end loop;
 assert not has_column_privilege('authenticated','public.loyalty_stamp_redemptions','reward_cost_cents','select'),'members read the reward cost';
 assert has_column_privilege('authenticated','public.loyalty_stamp_redemptions','card_name','select')
  and has_column_privilege('authenticated','public.loyalty_stamp_redemptions','order_item_id','select'),'members lost the reward mark';
 assert not has_function_privilege('anon','public.save_loyalty_settings_v1(uuid,jsonb,text)','execute'),'anon may save settings';
 assert not has_function_privilege('authenticated','public.loyalty_card_covers(public.loyalty_stamp_cards,uuid)','execute'),'covers helper is open';
 assert not has_function_privilege('authenticated','public.loyalty_reward_cost_cents(uuid,uuid,jsonb)','execute'),'cost helper is open';
 assert (select count(*) from public.loyalty_stamp_cards where tenant_id = 'a1700000-0000-4000-8000-00000000000a') = 12
  and (select bool_and(count_unit = 'item' and not all_products and order_types is null and payment_methods is null and min_order_cents is null
   and not one_order_per_day and time_from is null and time_until is null and description is null) from public.loyalty_stamp_cards),'existing cards changed';
 raise notice 'PASS V-01 new tables RPC-written, settings and reward cost internal; cards of the old payload keep the old rules';
end $$;

-- V-02 owners save the new rules through the audited RPC; an older client keeps them; invalid rules are refused.
set role authenticated;
do $$ declare v jsonb; c jsonb; v_base jsonb; v_id uuid;
  v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; v_latte uuid := 'a1700000-0000-4000-8001-000000000021';
  v_ayran uuid := 'a1700000-0000-4000-8001-000000000022'; v_koefte uuid := 'a1700000-0000-4000-8001-000000000024';
  v_pide uuid := 'a1700000-0000-4000-8001-000000000025'; v_drinks uuid := 'a1700000-0000-4000-8004-000000000001';
  v_hot uuid := 'a1700000-0000-4000-8004-000000000002'; v_alcohol uuid := 'a1700000-0000-4000-8004-000000000003'; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000121');
 v := public.save_loyalty_card_v1(v_tenant, jsonb_build_object('name','Latte vor 11','description',' 5× Latte vor 11 Uhr, 1× Latte gratis ',
  'stampsRequired',5,'rewardProductId',v_latte,'qualifyingProductIds',jsonb_build_array(v_latte),'timeUntil','11:00','isActive',true),'admin_ui');
 v_id := (v ->> 'savedId')::uuid;
 insert into lt.ids values ('latte11', v_id);
 c := (select x from jsonb_array_elements(v -> 'cards') x where x ->> 'id' = v_id::text);
 assert c ->> 'countUnit' = 'item' and c ->> 'timeUntil' = '11:00' and c -> 'timeFrom' = 'null'::jsonb
  and c ->> 'description' = '5× Latte vor 11 Uhr, 1× Latte gratis' and not (c ->> 'oneOrderPerDay')::boolean and not (c ->> 'allProducts')::boolean
  and c -> 'orderTypes' = 'null'::jsonb and c -> 'paymentMethods' = 'null'::jsonb and c -> 'minOrderCents' = 'null'::jsonb
  and c -> 'rewardChoiceProductIds' = '[]'::jsonb and c -> 'qualifyingCategories' = '[]'::jsonb,'latte card '||c::text;
 v := public.save_loyalty_card_v1(v_tenant, jsonb_build_object('name','Mittags-Latte','stampsRequired',10,'rewardProductId',v_latte,
  'qualifyingProductIds',jsonb_build_array(v_latte),'timeFrom','11:00','timeUntil','14:00','isActive',true),'admin_ui');
 insert into lt.ids values ('noon', (v ->> 'savedId')::uuid);
 v := public.save_loyalty_card_v1(v_tenant, jsonb_build_object('name','Webshop-Karte','countUnit','order','allProducts',true,
  'qualifyingProductIds','[]'::jsonb,'qualifyingCategories',jsonb_build_array(jsonb_build_object('categoryId',v_alcohol,'exclude',true)),
  'minOrderCents',1500,'oneOrderPerDay',true,'stampsRequired',4,'rewardProductId',v_ayran,
  'rewardChoiceProductIds',jsonb_build_array(v_latte,v_ayran),'isActive',true),'ai');
 v_id := (v ->> 'savedId')::uuid;
 insert into lt.ids values ('webshop', v_id);
 c := (select x from jsonb_array_elements(v -> 'cards') x where x ->> 'id' = v_id::text);
 assert c ->> 'countUnit' = 'order' and (c ->> 'allProducts')::boolean and (c ->> 'minOrderCents')::int = 1500 and (c ->> 'oneOrderPerDay')::boolean
  and c -> 'rewardChoiceProductIds' = jsonb_build_array(v_latte) and c -> 'qualifyingProductIds' = '[]'::jsonb
  and c -> 'qualifyingCategories' = jsonb_build_array(jsonb_build_object('categoryId',v_alcohol,'exclude',true)),'webshop card '||c::text;
 v := public.save_loyalty_card_v1(v_tenant, jsonb_build_object('name','Liefer-Karte','countUnit','order','allProducts',true,
  'qualifyingProductIds','[]'::jsonb,'orderTypes',jsonb_build_array('delivery'),'stampsRequired',10,'rewardProductId',v_koefte,'isActive',true),'api');
 insert into lt.ids values ('delivery', (v ->> 'savedId')::uuid);
 v := public.save_loyalty_card_v1(v_tenant, jsonb_build_object('name','Bar-Karte','countUnit','order','allProducts',true,
  'qualifyingProductIds','[]'::jsonb,'paymentMethods',jsonb_build_array('cash'),'stampsRequired',10,'rewardProductId',v_koefte,'isActive',true),'api');
 insert into lt.ids values ('cash', (v ->> 'savedId')::uuid);
 v := public.save_loyalty_card_v1(v_tenant, jsonb_build_object('name','Getränke-Karte','qualifyingProductIds',jsonb_build_array(v_pide),
  'qualifyingCategories',jsonb_build_array(jsonb_build_object('categoryId',v_drinks,'exclude',false),jsonb_build_object('categoryId',v_alcohol,'exclude',true)),
  'stampsRequired',10,'rewardProductId',v_ayran,'isActive',true),'api');
 insert into lt.ids values ('drinks', (v ->> 'savedId')::uuid);
 -- The existing admin UI sends only name, stamps, reward, products and active: the new rules stay.
 v := public.save_loyalty_card_v1(v_tenant, jsonb_build_object('id',(select id from lt.ids where name = 'latte11'),'name','Latte vor 11 Uhr',
  'stampsRequired',5,'rewardProductId',v_latte,'qualifyingProductIds',jsonb_build_array(v_latte),'isActive',true),'admin_ui');
 c := (select x from jsonb_array_elements(v -> 'cards') x where x ->> 'id' = (select id from lt.ids where name = 'latte11')::text);
 assert c ->> 'name' = 'Latte vor 11 Uhr' and c ->> 'timeUntil' = '11:00' and c ->> 'description' = '5× Latte vor 11 Uhr, 1× Latte gratis','older client '||c::text;
 v := public.save_loyalty_card_v1(v_tenant, jsonb_build_object('id',(select id from lt.ids where name = 'webshop'),'name','Webshop-Karte',
  'stampsRequired',4,'rewardProductId',v_ayran,'qualifyingProductIds','[]'::jsonb,'isActive',true),'admin_ui');
 c := (select x from jsonb_array_elements(v -> 'cards') x where x ->> 'id' = (select id from lt.ids where name = 'webshop')::text);
 assert (c ->> 'allProducts')::boolean and c -> 'rewardChoiceProductIds' = jsonb_build_array(v_latte)
  and jsonb_array_length(c -> 'qualifyingCategories') = 1 and (c ->> 'oneOrderPerDay')::boolean,'older client on webshop '||c::text;
 -- Invalid rules are refused.
 v_base := jsonb_build_object('name','X','stampsRequired',5,'rewardProductId',v_latte,'qualifyingProductIds',jsonb_build_array(v_latte),'isActive',false);
 foreach v in array array[
   v_base || '{"countUnit":"piece"}', v_base || '{"countUnit":null}', v_base || '{"allProducts":"yes"}',
   v_base || '{"timeFrom":"11:00","timeUntil":"10:00"}', v_base || '{"timeFrom":"11:00","timeUntil":"11:00"}',
   v_base || '{"timeUntil":"24:00"}', v_base || '{"timeUntil":"9:00"}', v_base || '{"timeFrom":1100}',
   v_base || '{"orderTypes":[]}', v_base || '{"orderTypes":["eat_in"]}', v_base || '{"orderTypes":"pickup"}',
   v_base || '{"paymentMethods":["card"]}', v_base || '{"paymentMethods":[]}',
   v_base || '{"minOrderCents":-1}', v_base || '{"minOrderCents":100001}', v_base || '{"minOrderCents":15.5}', v_base || '{"minOrderCents":"1500"}',
   v_base || '{"oneOrderPerDay":"yes"}', v_base || jsonb_build_object('description', repeat('x', 201)),
   v_base || '{"qualifyingProductIds":[]}', v_base || '{"allProducts":true}',
   v_base || jsonb_build_object('qualifyingProductIds','[]'::jsonb,'qualifyingCategories',jsonb_build_array(jsonb_build_object('categoryId',v_hot,'exclude',true))),
   v_base || jsonb_build_object('allProducts',true,'qualifyingProductIds','[]'::jsonb,'qualifyingCategories',jsonb_build_array(jsonb_build_object('categoryId',v_hot,'exclude',false))),
   v_base || jsonb_build_object('qualifyingCategories',jsonb_build_array(jsonb_build_object('categoryId',v_hot,'exclude',false),jsonb_build_object('categoryId',v_hot,'exclude',true))),
   v_base || jsonb_build_object('qualifyingCategories',jsonb_build_array(jsonb_build_object('categoryId',v_hot))),
   v_base || jsonb_build_object('qualifyingCategories',jsonb_build_array(jsonb_build_object('categoryId',v_hot,'exclude',false,'x',1))),
   v_base || '{"qualifyingCategories":["x"]}', v_base || '{"qualifyingCategories":{}}',
   v_base || jsonb_build_object('qualifyingCategories',jsonb_build_array(jsonb_build_object('categoryId',gen_random_uuid(),'exclude',false))),
   v_base || jsonb_build_object('rewardChoiceProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000002')),
   v_base || '{"rewardChoiceProductIds":"x"}', v_base || '{"rewardChoiceProductIds":["nope"]}'] loop
  begin perform public.save_loyalty_card_v1(v_tenant, v, 'admin_ui'); raise exception 'accepted %', v;
  exception when sqlstate '22023' then null; end;
 end loop;
end $$;
reset role;
update public.loyalty_stamp_cards set created_at = '2026-01-01 00:00+00' where tenant_id = 'a1700000-0000-4000-8000-00000000000c';
do $$ begin
 assert (select string_agg(action||':'||source, ',' order by action, source) from public.tenant_admin_audit_events
  where tenant_id = 'a1700000-0000-4000-8000-00000000000c' and action like 'loyalty_card.%')
  = 'loyalty_card.created:admin_ui,loyalty_card.created:admin_ui,loyalty_card.created:ai,loyalty_card.created:api,loyalty_card.created:api,'
   || 'loyalty_card.created:api,loyalty_card.updated:admin_ui','audit trail';
 assert (select previous ->> 'name' || '>' || (next ->> 'name') || ':' || (next ->> 'timeUntil') from public.tenant_admin_audit_events
  where tenant_id = 'a1700000-0000-4000-8000-00000000000c' and action = 'loyalty_card.updated') = 'Latte vor 11>Latte vor 11 Uhr:11:00','audit snapshot';
 assert (select count(*) from public.loyalty_stamp_cards where tenant_id = 'a1700000-0000-4000-8000-00000000000c') = 6,'refused saves left cards behind';
 begin delete from public.categories where id = 'a1700000-0000-4000-8004-000000000003'; raise exception 'category of a card deleted';
 exception when foreign_key_violation then null; end;
 raise notice 'PASS V-02 owners save count unit, filters, time window, categories and reward choices (audited); older clients keep them; invalid rules are refused';
end $$;

-- V-03 time window "Latte vor 11": the local order time counts from inclusive, until exclusive (10:59:59 counts,
-- 11:00:00 does not). 5 stamps give 1 Latte at 0 €, its redemption keeps the reward cost (0,60 € + 0,15 €).
set role authenticated;
select lt.as_user('a1700000-0000-4000-8000-000000000211');
insert into lt.ids select 't'||n, lt.order('a1700000-0000-4000-8000-00000000000c', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000021', q)))
from (values (1,1),(2,2),(3,3),(4,4),(5,5),(6,2)) x(n,q);
reset role;
select lt.at((select id from lt.ids where name = 't'||n), ts) from (values
 (1,'2026-10-27 10:59:00'),(2,'2026-10-27 10:59:59'),(3,'2026-10-27 11:00:00'),(4,'2026-10-27 13:59:00'),(5,'2026-10-27 14:00:00'),
 (6,'2026-10-28 07:30:00')) x(n,ts);
select lt.complete(id) from lt.ids where name in ('t1','t2','t3','t4','t5');
set role authenticated;
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; v jsonb; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000211');
 assert lt.stamps(v_tenant, (select id from lt.ids where name = 'latte11')) = 3,'before 11: '||lt.stamps(v_tenant, (select id from lt.ids where name = 'latte11'));
 assert lt.stamps(v_tenant, (select id from lt.ids where name = 'noon')) = 7,'11 to 14: '||lt.stamps(v_tenant, (select id from lt.ids where name = 'noon'));
 assert lt.stamps(v_tenant, (select id from lt.ids where name = 'drinks')) = 15,'all day: '||lt.stamps(v_tenant, (select id from lt.ids where name = 'drinks'));
 v := (select x from jsonb_array_elements(public.get_loyalty_status_v1(v_tenant) -> 'cards') x where x ->> 'name' = 'Latte vor 11 Uhr');
 assert v ->> 'timeUntil' = '11:00' and v -> 'timeFrom' = 'null'::jsonb and v ->> 'countUnit' = 'item' and not (v ->> 'rewardAvailable')::boolean
  and v -> 'rewardProduct' ->> 'name' = 'Latte' and jsonb_array_length(v -> 'rewardProducts') = 1,'status '||v::text;
end $$;
reset role;
select lt.complete(id) from lt.ids where name = 't6';
set role authenticated;
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; v_card uuid := (select id from lt.ids where name = 'latte11'); begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000211');
 assert lt.stamps(v_tenant, v_card) = 5,'5 Latte before 11';
 assert (select (x ->> 'rewardAvailable')::boolean from jsonb_array_elements(public.get_loyalty_status_v1(v_tenant) -> 'cards') x where x ->> 'id' = v_card::text),'reward at 5';
 insert into lt.ids values ('latte_free', lt.order(v_tenant, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000021', 1, v_card))));
 assert lt.stamps(v_tenant, v_card) = 0,'stamps not consumed';
end $$;
reset role;
-- The free Latte is collected before 11: a reward line earns no stamp.
select lt.at(id, '2026-10-29 09:00:00'), lt.complete(id) from lt.ids where name = 'latte_free';
do $$ declare v_order uuid := (select id from lt.ids where name = 'latte_free'); begin
 assert (select total_cents from public.orders where id = v_order) = 0,'free Latte total';
 assert (select r.stamps_used || ':' || r.reward_cost_cents from public.loyalty_stamp_redemptions r where r.order_id = v_order) = '5:75','redemption cost';
 assert public.loyalty_card_stamps((select c from public.loyalty_stamp_cards c where c.id = (select id from lt.ids where name = 'latte11')),
  (select customer_id from public.orders where id = v_order)) = 0,'reward line earned a stamp';
 raise notice 'PASS V-03 time window in the tenant time zone (10:59:59 counts, 11:00 does not; from 11:00 inclusive); 5× Latte before 11 give 1 Latte at 0 € with its cost 75 ct';
end $$;

-- V-04 order card "Webshop-Karte": one stamp per order with at least 15 € of goods and one non-excluded piece, at most
-- one per local calendar day: 23:30 and 00:30 are two days in Berlin although both are the same UTC day. Cancelled and
-- refunded orders do not count; when the counted order of a day is cancelled, the next one of that day counts.
set role authenticated;
select lt.as_user('a1700000-0000-4000-8000-000000000212');
insert into lt.ids select 'w'||n, lt.order('a1700000-0000-4000-8000-00000000000c', items) from (values
 (1, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 2))),
 (2, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 2))),
 (3, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 2))),
 (4, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 2))),
 (5, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 1))),
 (6, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000023', 4))),
 (7, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 1), lt.line('a1700000-0000-4000-8001-000000000021', 2))),
 (8, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 2))),
 (9, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 2)))) x(n, items);
reset role;
select lt.at((select id from lt.ids where name = 'w'||n), ts) from (values
 (1,'2026-10-26 12:00'),(2,'2026-10-26 18:00'),(3,'2026-10-29 23:30'),(4,'2026-10-30 00:30'),(5,'2026-10-31 12:00'),
 (6,'2026-11-01 12:00'),(7,'2026-11-02 12:00'),(8,'2026-11-03 12:00'),(9,'2026-11-04 12:00')) x(n,ts);
select lt.complete(id) from lt.ids where name like 'w_';
update public.orders set status = 'cancelled' where id = (select id from lt.ids where name = 'w8');
update public.orders set payment_status = 'refunded' where id = (select id from lt.ids where name = 'w9');
do $$ begin
 assert (select count(distinct (o.created_at at time zone 'UTC')::date) from public.orders o where o.id in (select id from lt.ids where name in ('w3','w4'))) = 1,
  'w3 and w4 must share the UTC day';
 assert (select subtotal_cents from public.orders where id = (select id from lt.ids where name = 'w7')) = 1500,'w7 is exactly 15 €';
end $$;
set role authenticated;
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; v_card uuid := (select id from lt.ids where name = 'webshop'); begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000212');
 assert lt.stamps(v_tenant, v_card) = 4,'webshop: '||lt.stamps(v_tenant, v_card);
end $$;
reset role;
update public.orders set status = 'cancelled' where id = (select id from lt.ids where name = 'w1');
set role authenticated;
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; v_card uuid := (select id from lt.ids where name = 'webshop'); begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000212');
 assert lt.stamps(v_tenant, v_card) = 4,'w2 takes the place of the cancelled w1: '||lt.stamps(v_tenant, v_card);
 raise notice 'PASS V-04 order card: minimum goods value (15,00 € counts), excluded category, one order per local day across midnight, cancellation and refund';
end $$;
reset role;

-- V-05 order types and payment methods: "Liefer-Karte" counts deliveries only, "Bar-Karte" cash orders only.
set role authenticated;
select lt.as_user('a1700000-0000-4000-8000-000000000213');
insert into lt.ids select 'd'||n, lt.order('a1700000-0000-4000-8000-00000000000c', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000022', 1)), m, t)
from (values (1,'cash','pickup'),(2,'cash','delivery'),(3,'stripe','delivery'),(4,'stripe','pickup')) x(n,m,t);
reset role;
select lt.at((select id from lt.ids where name = 'd'||n), '2026-10-2'||(5+n)||' 12:00') from generate_series(1,4) n;
select lt.complete(id) from lt.ids where name like 'd_';
set role authenticated;
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000213');
 assert lt.stamps(v_tenant, (select id from lt.ids where name = 'delivery')) = 2,'deliveries: '||lt.stamps(v_tenant, (select id from lt.ids where name = 'delivery'));
 assert lt.stamps(v_tenant, (select id from lt.ids where name = 'cash')) = 2,'cash: '||lt.stamps(v_tenant, (select id from lt.ids where name = 'cash'));
 raise notice 'PASS V-05 order type and payment method filters';
end $$;

-- V-06 categories: Getränke with its subcategory Heißgetränke counts, the excluded subcategory Alkohol does not, the
-- named product Pide C (no category) counts, Köfte C (Speisen) does not.
select lt.as_user('a1700000-0000-4000-8000-000000000214');
insert into lt.ids values ('g1', lt.order('a1700000-0000-4000-8000-00000000000c', jsonb_build_array(
 lt.line('a1700000-0000-4000-8001-000000000021', 1), lt.line('a1700000-0000-4000-8001-000000000022', 2), lt.line('a1700000-0000-4000-8001-000000000023', 3),
 lt.line('a1700000-0000-4000-8001-000000000024', 1), lt.line('a1700000-0000-4000-8001-000000000025', 1))));
reset role;
select lt.complete(id) from lt.ids where name = 'g1';
set role authenticated;
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; v_card uuid := (select id from lt.ids where name = 'drinks'); v jsonb; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000214');
 assert lt.stamps(v_tenant, v_card) = 4,'drinks: '||lt.stamps(v_tenant, v_card);
 v := (select x from jsonb_array_elements(public.get_loyalty_status_v1(v_tenant) -> 'cards') x where x ->> 'id' = v_card::text);
 assert v -> 'qualifyingCategories' = jsonb_build_array(
   jsonb_build_object('id','a1700000-0000-4000-8004-000000000001','name','Getränke','exclude',false),
   jsonb_build_object('id','a1700000-0000-4000-8004-000000000003','name','Alkohol','exclude',true))
  and v -> 'qualifyingProducts' -> 0 ->> 'name' = 'Pide C','status categories '||v::text;
 raise notice 'PASS V-06 categories count with their subcategories, an excluded subcategory never counts, named products count';
end $$;

-- V-07 reward choices: the customer may take Ayran or Latte, nothing else; the choice is the 0 € line with its cost.
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; v_card uuid := (select id from lt.ids where name = 'webshop'); v jsonb; r text; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000212');
 v := (select x from jsonb_array_elements(public.get_loyalty_status_v1(v_tenant) -> 'cards') x where x ->> 'id' = v_card::text);
 assert (v ->> 'rewardAvailable')::boolean and v -> 'rewardProduct' ->> 'name' = 'Ayran'
  and (select jsonb_agg(x ->> 'name') from jsonb_array_elements(v -> 'rewardProducts') x) = '["Ayran", "Latte"]'::jsonb
  and (v ->> 'minOrderCents')::int = 1500 and (v ->> 'oneOrderPerDay')::boolean and (v ->> 'allProducts')::boolean,'status '||v::text;
 r := lt.try_order(v_tenant, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000023', 1, v_card)));
 assert r = 'ERR:loyalty_reward_unavailable','not a choice: '||r;
 insert into lt.ids values ('choice', lt.order(v_tenant, jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000024', 1),
  lt.line('a1700000-0000-4000-8001-000000000021', 1, v_card))));
 assert lt.stamps(v_tenant, v_card) = 0,'choice did not consume';
end $$;
reset role;
do $$ declare v_order uuid := (select id from lt.ids where name = 'choice'); begin
 assert (select total_cents from public.orders where id = v_order) = 800,'Köfte 8 € + free Latte';
 assert (select i.product_name || ':' || i.unit_price_cents || ':' || r.reward_cost_cents from public.loyalty_stamp_redemptions r
  join public.order_items i on i.id = r.order_item_id where r.order_id = v_order) = 'Latte:0:75','choice redemption';
 raise notice 'PASS V-07 a further reward product can be chosen at 0 € (with its cost), other products are refused';
end $$;

-- V-08 only the customer's own website orders count: counter (Theke) and phone orders never do, also not an order of the
-- account moved to those channels, and neither do guest orders. The counter cannot redeem a reward.
set role authenticated;
select lt.as_user('a1700000-0000-4000-8000-000000000215');
insert into lt.ids select 'k'||n, lt.order('a1700000-0000-4000-8000-00000000000c', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000021', 1)))
from generate_series(1,3) n;
-- Guests cannot pay cash (202611091001), so the guest order is a Stripe one (tenant C has Stripe connected).
select lt.as_anon();
insert into lt.ids values ('k_guest', lt.order('a1700000-0000-4000-8000-00000000000c', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000021', 4)), 'stripe'));
select lt.as_user('a1700000-0000-4000-8000-000000000121');
insert into lt.ids select 'k_'||ch, (public.create_counter_order_v1('a1700000-0000-4000-8000-00000000000c', ch, 'cash', 'Theke Kunde', null, null,
 jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000021', 3)), '[]'::jsonb, '{}'::jsonb, true, 'admin_ui') ->> 'orderId')::uuid
from unnest(array['counter','phone']) ch;
do $$ declare v_hint text; begin
 perform public.create_counter_order_v1('a1700000-0000-4000-8000-00000000000c', 'counter', 'cash', 'Theke Kunde', null, null,
  jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000021', 1, (select id from lt.ids where name = 'latte11'))), '[]'::jsonb, '{}'::jsonb, false, 'admin_ui');
 raise exception 'counter redeemed a reward';
exception when sqlstate '22023' then
 get stacked diagnostics v_hint = pg_exception_hint;
 assert v_hint = 'loyalty_account_required','counter reward: '||v_hint;
end $$;
reset role;
select lt.at(id, '2026-10-27 09:00'), lt.complete(id) from lt.ids where name in ('k1','k2','k3','k_guest','k_counter','k_phone');
update public.orders set channel = 'counter' where id = (select id from lt.ids where name = 'k2');
update public.orders set channel = 'phone' where id = (select id from lt.ids where name = 'k3');
set role authenticated;
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000215');
 assert lt.stamps(v_tenant, (select id from lt.ids where name = 'latte11')) = 1,'latte: '||lt.stamps(v_tenant, (select id from lt.ids where name = 'latte11'));
 assert lt.stamps(v_tenant, (select id from lt.ids where name = 'cash')) = 1,'cash: '||lt.stamps(v_tenant, (select id from lt.ids where name = 'cash'));
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.orders where id in (select id from lt.ids where name in ('k_guest','k_counter','k_phone')) and customer_id is null) = 3,
  'guest and counter orders have no customer account';
 assert (select string_agg(channel::text || ':' || status::text, ',' order by channel) from public.orders
  where id in (select id from lt.ids where name in ('k_counter','k_phone'))) = 'counter:picked_up,phone:picked_up','counter orders';
 raise notice 'PASS V-08 counter and phone orders never count (also with a customer account), guest orders never count, the counter cannot redeem';
end $$;

-- V-09 settings: defaults q = 0,80 and 2 % budget; owners save them audited (no change writes nothing); the shop sees the
-- terms; other tenants and invalid input are refused.
set role authenticated;
do $$ declare v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; v jsonb; s jsonb; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000121');
 s := public.get_loyalty_cards_v1(v_tenant) -> 'settings';
 assert (s ->> 'plannedRedemptionRate')::numeric = 0.80 and (s ->> 'costBudgetPercent')::numeric = 2 and s -> 'termsText' = 'null'::jsonb,'defaults '||s::text;
 v := public.save_loyalty_settings_v1(v_tenant, '{"plannedRedemptionRate": 0.75, "costBudgetPercent": 1.5, "termsText": " Teilnahme ab 16 Jahren. "}', 'admin_ui');
 assert (v -> 'settings' ->> 'plannedRedemptionRate')::numeric = 0.75 and (v -> 'settings' ->> 'costBudgetPercent')::numeric = 1.5
  and v -> 'settings' ->> 'termsText' = 'Teilnahme ab 16 Jahren.' and jsonb_array_length(v -> 'cards') = 6,'saved '||v::text;
 perform public.save_loyalty_settings_v1(v_tenant, '{"plannedRedemptionRate": 0.75, "costBudgetPercent": 1.50, "termsText": "Teilnahme ab 16 Jahren."}', 'api');
 foreach v in array array['{"plannedRedemptionRate": 0.05, "costBudgetPercent": 1, "termsText": null}'::jsonb,
   '{"plannedRedemptionRate": 1.01, "costBudgetPercent": 1, "termsText": null}', '{"plannedRedemptionRate": 0.805, "costBudgetPercent": 1, "termsText": null}',
   '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 20.01, "termsText": null}', '{"plannedRedemptionRate": 0.8, "costBudgetPercent": -1, "termsText": null}',
   '{"plannedRedemptionRate": "0.8", "costBudgetPercent": 1, "termsText": null}', '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 1}',
   '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 1, "termsText": null, "x": 1}', '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 1, "termsText": 5}',
   jsonb_build_object('plannedRedemptionRate', 0.8, 'costBudgetPercent', 1, 'termsText', repeat('x', 5001))] loop
  begin perform public.save_loyalty_settings_v1(v_tenant, v, 'admin_ui'); raise exception 'accepted %', v;
  exception when sqlstate '22023' then null; end;
 end loop;
 perform lt.as_user('a1700000-0000-4000-8000-000000000215');
 assert public.get_loyalty_status_v1(v_tenant) ->> 'termsText' = 'Teilnahme ab 16 Jahren.','shop terms';
 begin perform public.save_loyalty_settings_v1(v_tenant, '{"plannedRedemptionRate": 1, "costBudgetPercent": 0, "termsText": null}', 'admin_ui');
  raise exception 'customer saved settings';
 exception when insufficient_privilege then null; end;
 assert (select count(*) from public.loyalty_settings) = 0,'customer reads settings';
 perform lt.as_user('a1700000-0000-4000-8000-000000000103');
 begin perform public.save_loyalty_settings_v1('a1700000-0000-4000-8000-00000000000a', '{"plannedRedemptionRate": 1, "costBudgetPercent": 0, "termsText": null}', 'admin_ui');
  raise exception 'kitchen saved settings';
 exception when insufficient_privilege then null; end;
 perform lt.as_user('a1700000-0000-4000-8000-000000000101');
 assert (select count(*) from public.loyalty_settings) = 0,'tenant A reads C''s settings';
 assert (public.get_loyalty_cards_v1('a1700000-0000-4000-8000-00000000000a') -> 'settings' ->> 'plannedRedemptionRate')::numeric = 0.80,'A keeps defaults';
end $$;
reset role;
do $$ begin
 assert (select count(*) || ':' || min(previous ->> 'plannedRedemptionRate') || '>' || min(next ->> 'plannedRedemptionRate') from public.tenant_admin_audit_events
  where action = 'loyalty_settings.updated') = '1:0.80>0.75','settings audit';
 raise notice 'PASS V-09 loyalty settings: defaults, audited save, terms in the shop, invalid input and other roles and tenants refused';
end $$;

-- V-10 the reward cost stays internal: members and customers see which item is a reward, not what it cost.
set role authenticated;
do $$ declare v_n integer; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000211');
 select count(*) into v_n from public.loyalty_stamp_redemptions where card_name = 'Latte vor 11';
 begin perform reward_cost_cents from public.loyalty_stamp_redemptions; raise exception 'customer read the reward cost';
 exception when insufficient_privilege then null; end;
 perform lt.as_user('a1700000-0000-4000-8000-000000000121');
 assert (select count(*) from public.loyalty_stamp_redemptions where tenant_id = 'a1700000-0000-4000-8000-00000000000c') = 2,'owner sees the reward marks';
 begin perform reward_cost_cents from public.loyalty_stamp_redemptions; raise exception 'owner read the reward cost through the Data API';
 exception when insufficient_privilege then null; end;
 raise notice 'PASS V-10 reward marks stay visible with the order; the reward cost is not readable through the Data API';
end $$;
reset role;
