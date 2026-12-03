-- Welcome offer and terms data of Freunde werben (202611181401, docs/EMPFEHLUNGEN.md) on ../promotions/01_fixtures.sql
-- and ../referrals/01_fixtures.sql. Shop calls carry the account's JWT (pt.as_user); status changes run as the test
-- owner. Each block raises on failure and prints PASS; the blocks build on each other.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- WO-01 grants: the helpers stay internal; the replaced reads keep their grants (guests read the program).
do $$ begin
  assert not has_function_privilege('anon', 'public.referral_reward_products(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.referral_reward_products(uuid)', 'execute'), 'reward products callable';
  assert not has_function_privilege('anon', 'public.referral_reward_info(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.referral_reward_info(uuid)', 'execute'), 'reward info callable';
  assert has_function_privilege('anon', 'public.get_my_referral_v1(uuid,text)', 'execute')
    and has_function_privilege('authenticated', 'public.get_my_referral_v1(uuid,text)', 'execute'), 'get_my_referral_v1 lost its grants';
  assert (select prosecdef from pg_proc where oid = 'public.get_my_referral_v1(uuid,text)'::regprocedure), 'not security definer';
  raise notice 'PASS WO-01 reward helpers internal, get_my_referral_v1 keeps its grants';
end $$;

-- WO-02 the owner's planned settings: welcome reward "Köfte für 1 €" (coupon, 6.50 off, only Köfte at 7.50), no
-- minimum for the friend's order, brake 5 in 30 days. A guest sees the welcome reward with its product, the brake and
-- the conditions of the referrer's voucher, without any code.
select rf.keep('one_euro', pt.promo(pt.t('a'), 'Köfte für 1 €', 'coupon', 'amount_off', 650));
select pt.target(rf.id('one_euro'), '01');
do $$ declare v jsonb; begin
  v := rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro')));
  assert (v -> 'settings' ->> 'minOrderCents')::integer = 0 and v -> 'settings' ->> 'inviteePromotionId' = rf.id('one_euro')::text, v::text;
  perform pt.as_user(null);
  v := public.get_my_referral_v1(pt.t('a'), null);
  assert (v ->> 'enabled')::boolean and not (v ->> 'signedIn')::boolean and v ->> 'minOrderCents' = '0'
    and v ->> 'maxRewardsPerPeriod' = '5' and v ->> 'rewardPeriodDays' = '30' and not v ? 'code' and not v ? 'rewards', v::text;
  assert v -> 'inviteeReward' ->> 'label' = 'Köfte für 1 €' and v -> 'inviteeReward' ->> 'amountCents' = '650'
    and v -> 'inviteeReward' -> 'productIds' = jsonb_build_array(pt.p('01')), v::text;
  assert v -> 'referrerReward' ->> 'label' = 'Gratis Köfte' and v -> 'referrerReward' ->> 'minOrderCents' = '0'
    and v -> 'referrerReward' -> 'combinable' = 'false'::jsonb and v -> 'referrerReward' -> 'endsAt' = 'null'::jsonb
    and v -> 'referrerReward' -> 'productIds' = '[]'::jsonb, v::text;
  -- Without a brake the program says so (null).
  v := rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro'), 'maxRewardsPerPeriod', null));
  perform pt.as_user(null);
  assert public.get_my_referral_v1(pt.t('a'), null) -> 'maxRewardsPerPeriod' = 'null'::jsonb, 'brake not null';
  perform rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro')));
  raise notice 'PASS WO-02 minimum 0 saved; the program names the welcome product, the brake and the voucher conditions, no code for guests';
end $$;

-- WO-03 played through: A (U1) shares the link, B (U51) registers with it and gets the welcome reward: in B's own view
-- with its code and product; one Köfte with that code costs 1.00 € in the quote and in the order; afterwards the
-- reward is redeemed (the shop hides the banner); the 1 € order picked up qualifies (no minimum) and A is rewarded.
do $$ declare v jsonb; w jsonb; v_code text; v_order uuid; begin
  perform rf.my('01', 'device-of-referrer-u1-0001');
  assert (rf.claim('51', rf.code('01'), 'device-of-friend-u51-00001') ->> 'claimed')::boolean, 'B cannot claim';
  v := rf.my('51');
  select r into w from jsonb_array_elements(v -> 'rewards') r where r ->> 'recipient' = 'invitee';
  assert w ->> 'status' = 'available' and w ->> 'code' ~ '^REF-' and w ->> 'label' = 'Köfte für 1 €'
    and w -> 'productIds' = jsonb_build_array(pt.p('01')), v::text;
  v_code := w ->> 'code';
  v := pt.quote(pt.t('a'), jsonb_build_object('couponCode', v_code), jsonb_build_array(pt.l('01')));
  assert (v ->> 'totalCents')::integer = 100 and (v -> 'coupon' ->> 'applied')::boolean, v::text;
  v_order := rf.order('51', jsonb_build_array(pt.l('01')), jsonb_build_object('couponCode', v_code));
  assert (select total_cents from public.orders where id = v_order) = 100, 'the welcome order is not 1 €';
  v := rf.my('51');
  select r into w from jsonb_array_elements(v -> 'rewards') r where r ->> 'recipient' = 'invitee';
  assert w ->> 'status' = 'redeemed', v::text;
  assert (rf.referral('51')).status = 'pending', 'rewarded before the order is completed';
  update public.orders set status = 'picked_up' where id = v_order;
  assert (rf.referral('51')).status = 'rewarded' and rf.active_code('51') ~ '^REF-', 'A not rewarded for the 1 € order';
  raise notice 'PASS WO-03 welcome reward with code and product, 1 € in quote and order, then redeemed; the 1 € order rewards the referrer';
end $$;

-- WO-04 which products a reward names: a category filter names none, excluded and sold-out products are left out,
-- a free product names its reward choice, a promotion of another tenant or an unknown id names nothing.
select rf.keep('category', pt.promo(pt.t('a'), 'Getränk 1 €', 'coupon', 'amount_off', 100));
select pt.target(rf.id('category'), null, '03');
select rf.keep('mixed', pt.promo(pt.t('a'), 'Halber Preis', 'coupon', 'percent_off', 50));
select pt.target(rf.id('mixed'), '02');
select pt.target(rf.id('mixed'), '03');
select pt.target(rf.id('mixed'), '04', null, true);
select rf.keep('free', pt.promo(pt.t('a'), 'Gratis Ayran', 'coupon', 'free_product', null,
  '{"get_quantity": 1, "reward_percent": 100}'));
insert into public.promotion_targets(tenant_id, promotion_id, product_id, role) values (pt.t('a'), rf.id('free'), pt.p('04'), 'reward');
insert into public.promotion_targets(tenant_id, promotion_id, product_id, role) values (pt.t('a'), rf.id('free'), pt.p('01'), 'qualifier');
do $$ begin
  assert public.referral_reward_products(rf.id('category')) = '[]'::jsonb, 'category filter names products';
  assert public.referral_reward_products(rf.id('mixed')) = jsonb_build_array(pt.p('02'), pt.p('03')), 'mixed';
  update public.products set is_sold_out = true where id = pt.p('03');
  assert public.referral_reward_products(rf.id('mixed')) = jsonb_build_array(pt.p('02')), 'sold out listed';
  update public.products set is_sold_out = false where id = pt.p('03');
  assert public.referral_reward_products(rf.id('free')) = jsonb_build_array(pt.p('04')), 'free product names its qualifier';
  assert public.referral_reward_products(rf.id('reward_b')) = '[]'::jsonb and public.referral_reward_products(gen_random_uuid()) = '[]'::jsonb,
    'unknown or foreign promotion names products';
  raise notice 'PASS WO-04 products of a reward: no categories, no excluded or sold-out products, the reward choice of a free product';
end $$;

-- WO-05 account offer (owner 18.11.2026: customers who already have an account get the 1-€ offer too, once): the
-- owner sets "Köfte für 1 €" as the account offer. The program shows it to guests as memberReward; an account (U2)
-- sees it as available without a code (loading issues nothing), takes it once (personal REF- code), 1 € in quote and
-- order, then redeemed; taking it again gives no second code. B (U51), who has the welcome reward, gets no account
-- offer. Another account or a guest cannot use U3's code. Signed out cannot take it; the helper stays internal. U57
-- and U59 sign up before the owner sets the offer (WO-06, WO-07).
do $$ declare v jsonb; w jsonb; v_code text; v_order uuid; v_codes bigint; begin
  perform rf.my('57');
  perform rf.my('59');
  assert has_function_privilege('authenticated', 'public.take_member_offer_v1(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.take_member_offer_v1(uuid)', 'execute')
    and (select prosecdef from pg_proc where oid = 'public.take_member_offer_v1(uuid)'::regprocedure), 'take_member_offer_v1 grants';
  assert not has_function_privilege('authenticated', 'public.referral_member_offer(public.referral_settings,uuid,boolean)', 'execute'), 'helper callable';
  v := rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro'), 'memberPromotionId', rf.id('one_euro')));
  assert v -> 'settings' ->> 'memberPromotionId' = rf.id('one_euro')::text and (v -> 'settings' ->> 'memberOfferSince')::timestamptz = now(), v::text;
  -- Callers that send the seven old keys keep the account offer.
  v := rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro')));
  assert v -> 'settings' ->> 'memberPromotionId' = rf.id('one_euro')::text, 'seven keys dropped the account offer';
  assert rf.try(format('select public.save_referral_settings_v1(%L, %L, ''admin_ui'')', pt.t('a'),
    (public.referral_settings_snapshot(pt.t('a')) - 'memberOfferSince' || jsonb_build_object('memberPromotionId', rf.id('auto')))::text)) like '22023:not a coupon promotion%',
    'automatic promotion accepted as account offer';
  assert rf.try(format('select public.save_referral_settings_v1(%L, %L, ''admin_ui'')', pt.t('a'),
    (public.referral_settings_snapshot(pt.t('a')) - 'memberOfferSince' || jsonb_build_object('memberPromotionId', 7))::text)) like '22023:invalid referral settings%',
    'a number accepted as account offer';
  perform pt.as_user(null);
  v := public.get_my_referral_v1(pt.t('a'), null);
  assert v -> 'memberReward' ->> 'label' = 'Köfte für 1 €' and v -> 'memberReward' -> 'productIds' = jsonb_build_array(pt.p('01'))
    and not v ? 'memberOffer', v::text;
  assert rf.try(format('select public.take_member_offer_v1(%L)', pt.t('a'))) like '42501:%', 'guests can take the account offer';
  v_codes := (select count(*) from public.coupon_codes where tenant_id = pt.t('a'));
  v := rf.my('02');
  assert v -> 'memberOffer' ->> 'status' = 'available' and v -> 'memberOffer' -> 'code' = 'null'::jsonb
    and v -> 'memberOffer' -> 'productIds' = jsonb_build_array(pt.p('01')), v::text;
  assert (select count(*) from public.coupon_codes where tenant_id = pt.t('a')) = v_codes, 'loading the program issued a code';
  w := public.take_member_offer_v1(pt.t('a'));
  v_code := w ->> 'code';
  assert w ->> 'status' = 'available' and v_code ~ '^REF-' and w ->> 'label' = 'Köfte für 1 €', w::text;
  assert public.take_member_offer_v1(pt.t('a')) ->> 'code' = v_code and rf.my('02') -> 'memberOffer' ->> 'code' = v_code, 'second code issued';
  v := pt.quote(pt.t('a'), jsonb_build_object('couponCode', v_code), jsonb_build_array(pt.l('01')));
  assert (v ->> 'totalCents')::integer = 100, v::text;
  v_order := rf.order('02', jsonb_build_array(pt.l('01')), jsonb_build_object('couponCode', v_code));
  assert (select total_cents from public.orders where id = v_order) = 100, 'the account offer order is not 1 €';
  v := rf.my('02');
  assert v -> 'memberOffer' ->> 'status' = 'redeemed' and v -> 'memberOffer' -> 'code' = 'null'::jsonb, v::text;
  perform pt.as_user(pt.u('02'));
  assert public.take_member_offer_v1(pt.t('a')) ->> 'status' = 'redeemed'
    and (select count(*) from public.referral_member_offers where customer_id = rf.customer('02')) = 1, 'taken twice';
  assert rf.my('51') -> 'memberOffer' = 'null'::jsonb, 'the referred friend also gets the account offer';
  perform pt.as_user(pt.u('51'));
  assert public.take_member_offer_v1(pt.t('a')) is null, 'the referred friend can take the account offer';
  perform pt.as_user(pt.u('03'));
  v_code := public.take_member_offer_v1(pt.t('a')) ->> 'code';
  assert rf.try_order('04', jsonb_build_array(pt.l('01')), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_not_available',
    'another account used the personal code';
  perform pt.as_user(null);
  assert pt.try_place(pt.t('a'), jsonb_build_array(pt.l('01')), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_not_available',
    'a guest used the personal code';
  raise notice 'PASS WO-05 account offer: shown without a code, taken once as a personal code, 1 € then redeemed; not for the referred friend, not for other accounts or guests';
end $$;

-- WO-06 the account offer's promotion is in use (not deletable), the admin counts the issued and redeemed offers, the
-- program off or the promotion switched off shows no offer to an account that never took it, and a deleted account
-- takes its unused code along.
do $$ declare v jsonb; v_code_id uuid; begin
  perform pt.as_user(pt.u('91'));
  assert not (select (x ->> 'deletable')::boolean from jsonb_array_elements(public.get_promotions_v1(pt.t('a')) -> 'promotions') x
    where x ->> 'id' = rf.id('one_euro')::text), 'account offer promotion deletable';
  assert rf.try(format('select public.delete_promotion_v1(%L, %L, ''admin_ui'')', pt.t('a'), rf.id('one_euro'))) like '23503:promotion in use%', 'deleted';
  v := public.get_referral_program_v1(pt.t('a')) -> 'stats';
  assert v ->> 'memberOffers' = '2' and v ->> 'memberOffersRedeemed' = '1', v::text;
  update public.promotions set is_active = false where id = rf.id('one_euro');
  assert rf.my('57') -> 'memberOffer' = 'null'::jsonb, 'switched-off promotion offered';
  update public.promotions set is_active = true where id = rf.id('one_euro');
  perform rf.settings(jsonb_build_object('isEnabled', false));
  assert rf.my('57') -> 'memberOffer' is null and not (rf.my('57') ->> 'enabled')::boolean, 'program off shows the offer';
  perform rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro'), 'memberPromotionId', rf.id('one_euro')));
  perform pt.as_user(pt.u('57'));
  v := public.take_member_offer_v1(pt.t('a'));
  v_code_id := (select id from public.coupon_codes where code = v ->> 'code');
  assert v_code_id is not null, 'U57 got no code: ' || coalesce(v::text, 'null') || ' ' || rf.my('57')::text;
  delete from public.customers where id = rf.customer('57');
  assert not exists (select 1 from public.coupon_codes where id = v_code_id), 'the unused code outlived the account';
  raise notice 'PASS WO-06 account offer promotion in use, counted in the program, off when program or promotion is off, gone with the account';
end $$;

-- WO-07 one 1-€ offer per account, only for accounts that existed when the owner set the offer: U58 signs up after the
-- offer was set and gets none (not shown, take_member_offer_v1 null); U66 signed up before it and signs in only now
-- (its customer row is newer than the offer) and gets it. U59 takes the account offer, then claims
-- A's link: the referral is recorded but U59 gets no welcome reward; U59's 1-€ order still rewards A. The cut-off stays
-- while the offer stays the same (also with the program off), moves when another promotion is picked and goes with it.
do $$ declare v jsonb; v_since timestamptz; v_order uuid; v_code text; begin
  v_since := (public.referral_settings_snapshot(pt.t('a')) ->> 'memberOfferSince')::timestamptz;
  assert v_since < now(), 'cut-off moved: ' || coalesce(v_since::text, 'null');
  update auth.users set created_at = now() where id = pt.u('58');
  v := rf.my('58');
  assert v -> 'memberOffer' = 'null'::jsonb and v -> 'memberReward' ->> 'label' = 'Köfte für 1 €', v::text;
  assert public.take_member_offer_v1(pt.t('a')) is null
    and not exists (select 1 from public.referral_member_offers where customer_id = rf.customer('58')), 'a new account took the account offer';
  insert into auth.users(id, email, raw_user_meta_data, created_at)
  values (pt.u('66'), 'u66@example.invalid', '{"name": "Kunde 66", "phone": "0151 2000066"}', v_since - interval '1 day');
  v := rf.my('66');
  assert (select created_at from public.customers where id = rf.customer('66')) > v_since
    and v -> 'memberOffer' ->> 'status' = 'available', v::text;
  assert public.take_member_offer_v1(pt.t('a')) ->> 'code' ~ '^REF-', 'an account signed up before the offer cannot take it';

  perform rf.my('01', 'device-of-referrer-u1-0001');
  perform pt.as_user(pt.u('59'));
  v_code := public.take_member_offer_v1(pt.t('a')) ->> 'code';
  assert v_code ~ '^REF-', 'U59 has no account offer code';
  v := rf.claim('59', rf.code('01'), 'device-of-member-u59-00001');
  assert (v ->> 'claimed')::boolean and (rf.referral('59')).referrer_customer_id = pt.cu('01'), v::text || ' ' || coalesce(rf.refusal('59', '01'), '');
  assert rf.grants('59', 'invitee') = '{}' and not exists (select 1 from public.referral_reward_grants
    where customer_id = rf.customer('59') and recipient = 'invitee'), 'the account offer and a welcome reward';
  v := rf.my('59');
  assert v -> 'memberOffer' ->> 'code' = v_code and v -> 'rewards' = '[]'::jsonb, v::text;
  v_order := rf.order('59', jsonb_build_array(pt.l('01')), jsonb_build_object('couponCode', v_code));
  assert (select total_cents from public.orders where id = v_order) = 100, 'the account offer order is not 1 €';
  update public.orders set status = 'picked_up' where id = v_order;
  assert (rf.referral('59')).status = 'rewarded', 'A not rewarded for the friend who took the account offer';
  assert rf.my('51') -> 'memberOffer' = 'null'::jsonb, 'the welcome reward does not block the account offer';

  perform rf.settings(jsonb_build_object('isEnabled', false));
  v := rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro'), 'memberPromotionId', rf.id('one_euro')));
  assert (v -> 'settings' ->> 'memberOfferSince')::timestamptz = v_since, 'cut-off moved with the same offer';
  v := rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro'), 'memberPromotionId', rf.id('welcome')));
  assert (v -> 'settings' ->> 'memberOfferSince')::timestamptz = now(), 'cut-off kept for another promotion';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = pt.t('a') and action = 'referral_settings.updated'
    and next ->> 'memberPromotionId' = rf.id('welcome')::text and (next ->> 'memberOfferSince')::timestamptz = now()
    and (previous ->> 'memberOfferSince')::timestamptz = v_since), 'audit without the cut-off';
  assert rf.my('58') -> 'memberOffer' ->> 'label' = 'Willkommen', 'an account that existed at the new cut-off gets no offer';
  v := rf.settings(jsonb_build_object('minOrderCents', 0, 'inviteePromotionId', rf.id('one_euro'), 'memberPromotionId', null));
  assert v -> 'settings' -> 'memberOfferSince' = 'null'::jsonb and v -> 'settings' -> 'memberPromotionId' = 'null'::jsonb, v::text;
  raise notice 'PASS WO-07 account offer only for accounts that existed at its start; after it no welcome reward, the referrer still rewarded; cut-off kept, moved and cleared';
end $$;
