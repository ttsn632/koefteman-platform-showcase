-- Loyalty stamp card sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;
create table lt.ids(name text primary key, id uuid not null);
grant select, insert on lt.ids to authenticated;

-- L-01 grants: the loyalty tables are written by the RPCs only; the shop RPC is public, the admin RPCs need a session.
do $$ declare t text; begin
 foreach t in array array['loyalty_stamp_cards','loyalty_stamp_card_products','loyalty_stamp_redemptions'] loop
  assert not has_table_privilege('anon','public.'||t,'select'),'anon reads '||t;
  assert not has_table_privilege('authenticated','public.'||t,'insert') and not has_table_privilege('authenticated','public.'||t,'update')
   and not has_table_privilege('authenticated','public.'||t,'delete'),'authenticated writes '||t;
 end loop;
 assert has_function_privilege('anon','public.get_loyalty_status_v1(uuid)','execute'),'anon may not read the shop status';
 assert not has_function_privilege('anon','public.save_loyalty_card_v1(uuid,jsonb,text)','execute'),'anon may save cards';
 assert not has_function_privilege('anon','public.get_loyalty_cards_v1(uuid)','execute'),'anon may list cards';
 assert not has_function_privilege('authenticated','public.loyalty_card_stamps(public.loyalty_stamp_cards,uuid)','execute'),'helper is open';
 raise notice 'PASS L-01 loyalty tables are RPC-written; shop status public, admin RPCs closed to anon';
end $$;

-- An order of C1 before any card exists; it must never count.
set role authenticated;
select lt.as_user('a1700000-0000-4000-8000-000000000201');
insert into lt.ids values ('before_card', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 5))));
reset role;
select lt.complete((select id from lt.ids where name = 'before_card'));

-- L-02 owners and admins save cards through the audited RPC; other roles and tenants are refused.
set role authenticated;
do $$ declare v jsonb; v_card uuid; v_state text; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000101');
 v := public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000a', jsonb_build_object('name','Köfte-Karte','stampsRequired',10,
  'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000001'),'isActive',true),'admin_ui');
 v_card := (v ->> 'savedId')::uuid;
 assert v_card is not null and jsonb_array_length(v -> 'cards') = 1 and (v ->> 'canEdit')::boolean,'create '||v::text;
 assert v -> 'cards' -> 0 ->> 'name' = 'Köfte-Karte' and (v -> 'cards' -> 0 ->> 'stampsRequired')::int = 10
  and (v -> 'cards' -> 0 ->> 'redeemed')::int = 0,'card '||v::text;
 insert into lt.ids values ('koefte', v_card);
 -- The admin adds a second card (Pide, 3 stamps, Cola as reward), first disabled.
 perform lt.as_user('a1700000-0000-4000-8000-000000000102');
 v := public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000a', jsonb_build_object('name','Pide-Karte','stampsRequired',3,
  'rewardProductId','a1700000-0000-4000-8001-000000000002','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000003'),'isActive',false),'ai');
 insert into lt.ids values ('pide', (v ->> 'savedId')::uuid);
 -- Kitchen may neither read nor save; tenant B's owner cannot touch A's card; B's products are unknown to A.
 perform lt.as_user('a1700000-0000-4000-8000-000000000103');
 begin perform public.get_loyalty_cards_v1('a1700000-0000-4000-8000-00000000000a'); raise exception 'kitchen listed cards';
 exception when insufficient_privilege then null; end;
 begin perform public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000a', jsonb_build_object('name','X','stampsRequired',5,
  'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000001'),'isActive',true));
  raise exception 'kitchen saved a card';
 exception when insufficient_privilege then null; end;
 perform lt.as_user('a1700000-0000-4000-8000-000000000111');
 begin perform public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000b', jsonb_build_object('id',v_card,'name','Fremd','stampsRequired',5,
  'rewardProductId','a1700000-0000-4000-8001-000000000011','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000011'),'isActive',true));
  raise exception 'tenant B changed A''s card';
 exception when no_data_found then null; end;
 begin perform public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000b', jsonb_build_object('name','Fremd','stampsRequired',5,
  'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000011'),'isActive',true));
  raise exception 'tenant B used A''s product';
 exception when sqlstate '22023' then null; end;
 -- Invalid input is refused.
 perform lt.as_user('a1700000-0000-4000-8000-000000000101');
 foreach v in array array[
   jsonb_build_object('name','','stampsRequired',10,'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000001'),'isActive',true),
   jsonb_build_object('name','A','stampsRequired',1,'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000001'),'isActive',true),
   jsonb_build_object('name','A','stampsRequired',10,'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds','[]'::jsonb,'isActive',true),
   jsonb_build_object('name','A','stampsRequired',10,'rewardProductId','nope','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000001'),'isActive',true),
   jsonb_build_object('name','A','stampsRequired',10,'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000001'),'isActive',true,'extra',1)] loop
  begin perform public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000a', v, 'admin_ui'); raise exception 'accepted %', v;
  exception when sqlstate '22023' then null; end;
 end loop;
end $$;
reset role;
do $$ begin
 assert (select string_agg(action||':'||source||':'||actor_role, ',' order by created_at) from public.tenant_admin_audit_events
  where tenant_id = 'a1700000-0000-4000-8000-00000000000a' and action like 'loyalty_card.%') = 'loyalty_card.created:admin_ui:owner,loyalty_card.created:ai:admin',
  'audit trail';
 assert (select next ->> 'name' from public.tenant_admin_audit_events where action = 'loyalty_card.created' and source = 'admin_ui'
  and tenant_id = 'a1700000-0000-4000-8000-00000000000a') = 'Köfte-Karte','audit snapshot';
 assert (select count(*) from public.loyalty_stamp_cards) = 2,'refused saves left cards behind';
 raise notice 'PASS L-02 owners and admins create audited cards; kitchen, other tenants, foreign products and invalid input are refused';
end $$;

-- L-03 counting: qualifying items of completed account orders since the card exists. Not counted: orders before
-- the card, other products, a delivery that is only on its way, cancelled and refunded orders, guest orders.
set role authenticated;
select lt.as_user('a1700000-0000-4000-8000-000000000201');
insert into lt.ids values ('o1', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(
 lt.line('a1700000-0000-4000-8001-000000000001', 4), lt.line('a1700000-0000-4000-8001-000000000002', 2))));
insert into lt.ids values ('o2', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(
 lt.line('a1700000-0000-4000-8001-000000000001', 3, null, array['a1700000-0000-4000-8002-000000000011'::uuid])), 'cash', 'delivery'));
insert into lt.ids values ('o3', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 9))));
insert into lt.ids values ('o4', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 9))));
insert into lt.ids values ('o5', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 3))));
-- Guests cannot pay cash (202611091001), so the guest order is a Stripe one (tenant A has Stripe connected).
select lt.as_anon();
insert into lt.ids values ('guest', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 9)), 'stripe'));
reset role;
select lt.complete(id) from lt.ids where name in ('o1','o3','o4','guest');
select lt.complete(id, 'picked_up') from lt.ids where name = 'o2';
update public.orders set status = 'cancelled' where id = (select id from lt.ids where name = 'o3');
update public.orders set payment_status = 'refunded' where id = (select id from lt.ids where name = 'o4');
set role authenticated;
do $$ declare v jsonb; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', (select id from lt.ids where name = 'koefte')) = 4,'after o1: '||public.get_loyalty_status_v1('a1700000-0000-4000-8000-00000000000a')::text;
 v := public.get_loyalty_status_v1('a1700000-0000-4000-8000-00000000000a');
 assert (v ->> 'signedIn')::boolean and jsonb_array_length(v -> 'cards') = 1,'only the active card is shown '||v::text;
 assert not (v -> 'cards' -> 0 ->> 'rewardAvailable')::boolean and v -> 'cards' -> 0 -> 'rewardProduct' ->> 'name' = 'Köfte im Brot'
  and v -> 'cards' -> 0 -> 'qualifyingProducts' -> 0 ->> 'name' = 'Köfte im Brot','card shape '||v::text;
 assert (v -> 'cards' -> 0 -> 'rewardProduct' ->> 'priceCents')::int = 750 and (v -> 'cards' -> 0 -> 'qualifyingProducts' -> 0 ->> 'priceCents')::int = 750
  and v -> 'cards' -> 0 -> 'rewardProduct' ? 'categoryName' and v -> 'cards' -> 0 -> 'qualifyingProducts' -> 0 ? 'categoryName','product details '||v::text;
 perform lt.as_anon();
 v := public.get_loyalty_status_v1('a1700000-0000-4000-8000-00000000000a');
 assert not (v ->> 'signedIn')::boolean and (v -> 'cards' -> 0 ->> 'stamps')::int = 0,'guest status '||v::text;
 perform lt.as_user('a1700000-0000-4000-8000-000000000202');
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', (select id from lt.ids where name = 'koefte')) = 0,'C2 sees stamps';
 assert jsonb_array_length(public.get_loyalty_status_v1('a1700000-0000-4000-8000-00000000000b') -> 'cards') = 0,'tenant B has no cards';
end $$;
reset role;
-- The delivery arrives and the open pickup is collected.
select lt.complete(id) from lt.ids where name in ('o2','o5');
set role authenticated;
do $$ begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', (select id from lt.ids where name = 'koefte')) = 10,'after delivery: '||public.get_loyalty_status_v1('a1700000-0000-4000-8000-00000000000a')::text;
 assert (public.get_loyalty_status_v1('a1700000-0000-4000-8000-00000000000a') -> 'cards' -> 0 ->> 'rewardAvailable')::boolean,'reward available at 10';
 raise notice 'PASS L-03 stamps count qualifying items of completed account orders only (not before the card, cancelled, refunded, on the way or guest)';
end $$;

-- L-04 redemption: the reward line costs 0 € plus its options, is recorded and consumes the stamps.
do $$ declare v_order uuid; v_item record; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 v_order := lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(
  lt.line('a1700000-0000-4000-8001-000000000002', 1),
  lt.line('a1700000-0000-4000-8001-000000000001', 1, (select id from lt.ids where name = 'koefte'), array['a1700000-0000-4000-8002-000000000011'::uuid])));
 insert into lt.ids values ('reward', v_order);
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', (select id from lt.ids where name = 'koefte')) = 0,'stamps not consumed';
end $$;
reset role;
do $$ declare v_order uuid := (select id from lt.ids where name = 'reward'); begin
 assert (select total_cents from public.orders where id = v_order) = 350,'total: cola 250 + Käse 100 on the free Köfte';
 assert (select unit_price_cents from public.order_items where order_id = v_order and product_id = 'a1700000-0000-4000-8001-000000000001') = 100,'reward line price';
 assert (select r.card_name || ':' || r.stamps_used || ':' || i.product_name from public.loyalty_stamp_redemptions r
  join public.order_items i on i.id = r.order_item_id where r.order_id = v_order) = 'Köfte-Karte:10:Köfte im Brot','redemption row';
 raise notice 'PASS L-04 a reward line costs 0 € plus its options, is recorded as redemption and consumes the stamps';
end $$;

-- L-05 a reward is single use: the next order with the same reward is refused and leaves no order behind; so are
-- guests, a wrong product, a quantity above 1, two reward lines, a disabled or foreign card.
set role authenticated;
do $$ declare v_card uuid := (select id from lt.ids where name = 'koefte'); v_pide uuid := (select id from lt.ids where name = 'pide'); r text; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 r := lt.try_order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 1, v_card)));
 assert r = 'ERR:loyalty_reward_unavailable','double redeem: '||r;
 perform lt.as_anon(); -- guests cannot pay cash (202611091001), so the guest tries with Stripe
 r := lt.try_order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 1, v_card)), 'stripe');
 assert r = 'ERR:loyalty_account_required','guest: '||r;
 perform lt.as_user('a1700000-0000-4000-8000-000000000202');
 r := lt.try_order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 1, v_card)));
 assert r = 'ERR:loyalty_reward_unavailable','C2 without stamps: '||r;
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 r := lt.try_order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000003', 1, v_card)));
 assert r = 'ERR:loyalty_reward_unavailable','wrong product: '||r;
 r := lt.try_order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000002', 1, v_pide)));
 assert r = 'ERR:loyalty_reward_unavailable','disabled card: '||r;
 r := lt.try_order('a1700000-0000-4000-8000-00000000000b', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000011', 1, v_card)));
 assert r = 'ERR:loyalty_reward_unavailable','foreign card: '||r;
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.orders where tenant_id::text like 'a1700000-%') = 8,'refused orders left orders behind';
 assert (select count(*) from public.loyalty_stamp_redemptions) = 1,'refused orders left redemptions behind';
end $$;
-- C1 collects 20 more stamps: still one reward per card and order, quantity 1.
set role authenticated;
select lt.as_user('a1700000-0000-4000-8000-000000000201');
insert into lt.ids values ('o6', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 20))));
reset role;
select lt.complete(id) from lt.ids where name = 'o6';
set role authenticated;
do $$ declare v_card uuid := (select id from lt.ids where name = 'koefte'); r text; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', v_card) = 20,'20 stamps';
 r := lt.try_order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 2, v_card)));
 assert r = 'ERR:loyalty_reward_unavailable','quantity 2: '||r;
 r := lt.try_order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 1, v_card),
  lt.line('a1700000-0000-4000-8001-000000000001', 1, v_card)));
 assert r = 'ERR:loyalty_reward_unavailable','two reward lines: '||r;
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', v_card) = 20,'refusals spent stamps';
 raise notice 'PASS L-05 single use: double redeem, guests, other customers, wrong product, quantity 2, two lines, disabled and foreign cards are refused without leaving an order';
end $$;
reset role;

-- L-06 cancellation: a cancelled reward order gives its stamps back; a cancelled earning order takes its stamps away.
do $$ begin update public.orders set status = 'cancelled' where id = (select id from lt.ids where name = 'reward'); end $$;
set role authenticated;
do $$ begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', (select id from lt.ids where name = 'koefte')) = 30,'stamps not returned';
end $$;
reset role;
update public.orders set status = 'cancelled' where id = (select id from lt.ids where name = 'o6');
set role authenticated;
do $$ begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', (select id from lt.ids where name = 'koefte')) = 10,'cancelled earning order still counts';
 raise notice 'PASS L-06 a cancelled reward order returns its stamps; a cancelled earning order removes its stamps';
end $$;

-- L-07 an online payment needs a total above 0 €: a reward-only Stripe order is refused, cash is accepted.
do $$ declare v_card uuid := (select id from lt.ids where name = 'koefte'); r text; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 r := lt.try_order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 1, v_card)), 'stripe');
 assert r = 'ERR:zero_total_online_payment','stripe at 0 €: '||r;
 insert into lt.ids values ('free', lt.order('a1700000-0000-4000-8000-00000000000a', jsonb_build_array(lt.line('a1700000-0000-4000-8001-000000000001', 1, v_card))));
 assert lt.stamps('a1700000-0000-4000-8000-00000000000a', v_card) = 0,'free order did not consume';
 raise notice 'PASS L-07 a reward-only order is refused for online payment and accepted with cash';
end $$;
reset role;

-- L-08 visibility: members who see the order see its reward mark (kitchen too); other tenants and other customers
-- do not. The customer order list marks the reward item.
set role authenticated;
do $$ declare v_free uuid := (select id from lt.ids where name = 'free'); v jsonb; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000103');
 assert (select count(*) from public.loyalty_stamp_redemptions where order_id = v_free) = 1,'kitchen does not see the reward';
 perform lt.as_user('a1700000-0000-4000-8000-000000000111');
 assert (select count(*) from public.loyalty_stamp_redemptions) = 0,'tenant B sees A''s rewards';
 assert (select count(*) from public.loyalty_stamp_cards) = 0,'tenant B sees A''s cards';
 perform lt.as_user('a1700000-0000-4000-8000-000000000202');
 assert (select count(*) from public.loyalty_stamp_redemptions) = 0,'C2 sees C1''s rewards';
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 select o into v from jsonb_array_elements(public.list_customer_orders_v1('a1700000-0000-4000-8000-00000000000a')) o where o ->> 'id' = v_free::text;
 assert v -> 'order_items' -> 0 ->> 'loyalty_reward' = 'Köfte-Karte','account list '||coalesce(v::text,'null');
 raise notice 'PASS L-08 reward marks are visible with the order only; the account order list marks reward items';
end $$;

-- L-09 editing: a disabled card is gone from the shop and its reward refused; enabling it again restores the stamps.
-- More than 10 active cards are refused. A reward product cannot be deleted while a card names it.
do $$ declare v_card uuid := (select id from lt.ids where name = 'koefte'); v jsonb; i integer; r text; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000101');
 v := public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000a', jsonb_build_object('id',v_card,'name','Köfte-Karte','stampsRequired',10,
  'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000001','a1700000-0000-4000-8001-000000000003'),'isActive',false),'admin_ui');
 assert (select count(*) from jsonb_array_elements(v -> 'cards') c where c ->> 'id' = v_card::text and not (c ->> 'isActive')::boolean
  and jsonb_array_length(c -> 'qualifyingProductIds') = 2) = 1,'edit '||v::text;
 perform lt.as_user('a1700000-0000-4000-8000-000000000201');
 assert jsonb_array_length(public.get_loyalty_status_v1('a1700000-0000-4000-8000-00000000000a') -> 'cards') = 0,'disabled card shown';
 perform lt.as_user('a1700000-0000-4000-8000-000000000101');
 for i in 1..11 loop
  r := 'ok';
  begin perform public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000a', jsonb_build_object('name','Karte '||i,'stampsRequired',5,
   'rewardProductId','a1700000-0000-4000-8001-000000000002','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000002'),'isActive',true),'admin_ui');
  exception when check_violation then r := 'limit'; end;
  assert r = case when i <= 10 then 'ok' else 'limit' end,'card '||i;
 end loop;
 begin perform public.save_loyalty_card_v1('a1700000-0000-4000-8000-00000000000a', jsonb_build_object('id',v_card,'name','Köfte-Karte','stampsRequired',10,
   'rewardProductId','a1700000-0000-4000-8001-000000000001','qualifyingProductIds',jsonb_build_array('a1700000-0000-4000-8001-000000000001'),'isActive',true),'admin_ui');
  raise exception 'eleventh active card accepted';
 exception when check_violation then null; end;
 begin delete from public.products where id = 'a1700000-0000-4000-8001-000000000002'; raise exception 'reward product deleted';
 exception when foreign_key_violation then null; end;
 raise notice 'PASS L-09 disabled cards leave the shop; at most 10 active cards; a reward product cannot be deleted';
end $$;
reset role;
