-- Referral checks (202610241401, docs/EMPFEHLUNGEN.md) on ../promotions/01_fixtures.sql and 01_fixtures.sql. Shop and
-- admin calls carry the account's JWT (pt.as_user); the kitchen marks an order picked up as role authenticated, other
-- status changes run as the test owner. Each block raises on failure and prints PASS; the blocks build on each other.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- RF-01 grants: the shop RPCs (claim for accounts, the own referral also for guests), the admin RPCs for members
-- (checked inside), the helpers for nobody; members and customers cannot write the tables, signals are not readable.
do $$ declare f text; begin
  assert not has_function_privilege('anon', 'public.claim_referral_v1(uuid,text,text)', 'execute'), 'anon claims';
  assert has_function_privilege('authenticated', 'public.claim_referral_v1(uuid,text,text)', 'execute'), 'accounts cannot claim';
  assert has_function_privilege('anon', 'public.get_my_referral_v1(uuid,text)', 'execute'), 'guests cannot read the program';
  foreach f in array array['public.get_referral_program_v1(uuid)', 'public.save_referral_settings_v1(uuid,jsonb,text)',
      'public.list_referrals_v1(uuid,text,integer,integer)', 'public.review_referral_reward_v1(uuid,uuid,boolean,text)',
      'public.list_referral_refusals_v1(uuid,integer,integer)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon may call ' || f;
    assert has_function_privilege('authenticated', f, 'execute'), 'members may not call ' || f;
    assert (select prosecdef from pg_proc where oid = f::regprocedure), 'not security definer: ' || f;
  end loop;
  foreach f in array array['public.ensure_referral_code(uuid,uuid,text)', 'public.referral_issue_code(uuid,uuid)',
      'public.referral_order_completed(public.orders)', 'public.referral_order_voided(public.orders)', 'public.referral_hash(uuid,text,text)',
      'public.referral_note_signals(uuid,uuid,text)', 'public.referral_extra_hold_reasons(public.referrals,uuid)',
      'public.referral_grant(public.referrals,text,uuid,uuid,uuid,text[])', 'public.referral_email_key(text)',
      'public.referral_refuse_claim(uuid,uuid,uuid,text)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'callable: ' || f;
  end loop;
  assert not has_table_privilege('authenticated', 'public.referrals', 'insert') and not has_table_privilege('authenticated', 'public.referral_codes', 'update')
    and not has_table_privilege('authenticated', 'public.referral_reward_grants', 'insert') and not has_table_privilege('authenticated', 'public.referral_settings', 'update')
    and not has_table_privilege('authenticated', 'public.referral_signals', 'select') and not has_table_privilege('anon', 'public.referrals', 'select')
    and not has_table_privilege('authenticated', 'public.referral_claim_refusals', 'insert')
    and not has_table_privilege('anon', 'public.referral_claim_refusals', 'select'),
    'tables writable';
  raise notice 'PASS RF-01 shop RPCs for accounts (own program also for guests), admin RPCs for members, helpers internal, tables read-only';
end $$;

-- RF-02 codes: accounts from before the migration keep their legacy code when it fits (else a new one), a guest row
-- has none; every new account gets one at once; codes are unique per tenant.
do $$ begin
  assert (select code from public.referral_codes where customer_id = 'c1000000-0000-4000-8006-000000000001') = 'A1B2C3D4E5', 'legacy code lost';
  assert (select code from public.referral_codes where customer_id = 'c1000000-0000-4000-8006-000000000002') ~ '^[A-Z2-9]{8}$', 'unfit legacy code kept';
  assert not exists (select 1 from public.referral_codes where customer_id = 'c1000000-0000-4000-8006-000000000003'), 'guest row has a code';
  assert rf.code('01') ~ '^[A-Z2-9]{8}$' and rf.code('02') <> rf.code('01'), 'fixture accounts without codes';
  raise notice 'PASS RF-02 legacy codes backfilled, unfit ones replaced, guests without code, new accounts get one at once';
end $$;

-- RF-03 settings: owners and admins only; on needs a coupon of this tenant as referrer reward; audited once.
do $$ declare v jsonb; begin
  perform pt.as_user(pt.u('92'));
  assert rf.try($q$select public.get_referral_program_v1(pt.t('a'))$q$) like '42501:%', 'staff reads the program';
  assert rf.try($q$select rf.settings()$q$) = 'OK', 'owner cannot save';
  perform pt.as_user(pt.u('92'));
  assert rf.try($q$select public.save_referral_settings_v1(pt.t('a'), '{}'::jsonb, 'admin_ui')$q$) like '42501:%', 'staff saves';
  assert rf.try($q$select rf.settings('{"referrerPromotionId": null}')$q$) like '22023:invalid referral settings', 'on without reward';
  assert rf.try(format($q$select rf.settings('{"referrerPromotionId": "%s"}')$q$, rf.id('auto'))) like '22023:not a coupon promotion', 'automatic reward';
  assert rf.try(format($q$select rf.settings('{"referrerPromotionId": "%s"}')$q$, rf.id('reward_b'))) like '22023:unknown promotion', 'other tenant reward';
  assert rf.try($q$select rf.settings('{"minOrderCents": -1}')$q$) like '22023:%' and rf.try($q$select rf.settings('{"extra": 1}')$q$) like '22023:%', 'bad values';
  perform pt.as_user(pt.u('94'));
  assert rf.try($q$select public.get_referral_program_v1(pt.t('a'))$q$) like '42501:%', 'other owner reads';
  v := rf.settings();
  assert v -> 'settings' ->> 'minOrderCents' = '1500' and (v -> 'settings' ->> 'isEnabled')::boolean and v -> 'settings' ->> 'inviteePromotionId' is null, v::text;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'referral_settings.updated') = 1, 'audit count';
  raise notice 'PASS RF-03 settings by owners and admins only, validated (coupon of this tenant, values), audited once';
end $$;

-- RF-04 the own program: guests see the offer, the signed-in referrer gets code and empty stats and leaves a device.
do $$ declare v jsonb; begin
  perform pt.as_user(null);
  v := public.get_my_referral_v1(pt.t('a'), null);
  assert (v ->> 'enabled')::boolean and not (v ->> 'signedIn')::boolean and v -> 'referrerReward' ->> 'label' = 'Gratis Köfte'
    and v -> 'inviteeReward' = 'null'::jsonb and not v ? 'code', v::text;
  v := rf.my('01', 'device-of-referrer-u1-0001');
  assert v ->> 'code' = rf.code('01') and v -> 'stats' ->> 'invited' = '0' and v -> 'rewards' = '[]'::jsonb and v -> 'referredBy' = 'null'::jsonb, v::text;
  assert exists (select 1 from public.referral_signals where customer_id = pt.cu('01') and kind = 'device'), 'device not recorded';
  assert not exists (select 1 from public.referral_signals where position(convert_to('device-of', 'UTF8') in hash) > 0), 'device stored in clear';
  raise notice 'PASS RF-04 guests see the offer; the referrer gets code, stats and rewards; devices only as HMAC';
end $$;

-- RF-05 claims refused: signed out, unknown code, own code, the referrer's e-mail as alias, the referrer's phone in
-- another notation, the referrer's device, an earlier order with the same e-mail, a code of another tenant. The shop
-- gets one neutral reason for every refusal that compares contact data; the specific one only the owner sees.
do $$ declare v jsonb; begin
  perform pt.as_user(null);
  assert rf.try($q$select public.claim_referral_v1(pt.t('a'), 'X', null)$q$) like '42501:%', 'guest claims';
  assert rf.claim('51', 'NOPE1234') ->> 'reason' = 'unknown_code', 'unknown code';
  assert rf.claim('01', rf.code('01')) ->> 'reason' = 'referral_not_available', 'own code';
  assert rf.refusal('01', '01') = 'self_referral', 'own code';
  assert rf.claim('52', rf.code('01')) ->> 'reason' = 'referral_not_available', 'e-mail alias';
  assert rf.refusal('52', '01') = 'self_referral', 'e-mail alias';
  assert rf.claim('53', rf.code('01')) ->> 'reason' = 'referral_not_available', 'phone';
  assert rf.refusal('53', '01') = 'self_referral', 'phone';
  assert rf.claim('54', rf.code('01'), 'device-of-referrer-u1-0001') ->> 'reason' = 'referral_not_available', 'device';
  assert rf.refusal('54', '01') = 'self_referral', 'device';
  v := rf.claim('03', rf.code('01'));
  assert v = '{"claimed": false, "reason": "referral_not_available"}'::jsonb and rf.refusal('03', '01') = 'not_new_customer', v::text;
  assert rf.claim('51', rf.code('01'), null, pt.t('b')) ->> 'reason' = 'disabled', 'tenant B has no program';
  assert not exists (select 1 from public.referrals), 'a refused claim was stored';
  perform pt.as_user(pt.u('91'));
  v := public.list_referral_refusals_v1(pt.t('a'), 1, 0);
  assert jsonb_array_length(v -> 'refusals') = 1 and (v ->> 'hasMore')::boolean
    and v -> 'refusals' -> 0 -> 'referrer' ->> 'code' = rf.code('01') and not (v -> 'refusals' -> 0 -> 'invitee') ? 'email', v::text;
  v := public.list_referral_refusals_v1(pt.t('a'), 200, 0);
  assert (select array_agg(r ->> 'reason' order by r ->> 'reason') from jsonb_array_elements(v -> 'refusals') r)
    = '{not_new_customer,self_referral,self_referral,self_referral,self_referral}' and not (v ->> 'hasMore')::boolean, v::text;
  perform pt.as_user(pt.u('92'));
  assert rf.try($q$select public.list_referral_refusals_v1(pt.t('a'))$q$) like '42501:%', 'staff lists refusals';
  perform pt.as_user(pt.u('94'));
  assert rf.try($q$select public.list_referral_refusals_v1(pt.t('a'))$q$) like '42501:%', 'B owner lists A refusals';
  set local role authenticated;
  assert (select count(*) from public.referral_claim_refusals) = 0, 'B owner reads A refusals';
  perform pt.as_user(pt.u('52'));
  assert (select count(*) from public.referral_claim_refusals) = 0, 'a customer reads refusals';
  perform pt.as_user(pt.u('91'));
  assert (select count(*) from public.referral_claim_refusals) = 5, 'owner reads refusals';
  reset role;
  assert public.referral_email_key('Max.Muster+pizza@GoogleMail.com') = 'maxmuster@gmail.com'
    and public.referral_email_key('max.muster+x@web.de') = 'max.muster@web.de' and public.referral_email_key('kein-at') is null, 'e-mail key';
  raise notice 'PASS RF-05 self-referral (account, e-mail alias, phone, device) and not a new customer refused with one neutral reason, the specific one for the owner only; unknown or foreign codes';
end $$;

-- RF-06 the whole flow, A (U1) invites B (U51): B registers with A's link, orders 17.50 (minimum 15.00); confirmed is
-- not completed yet; the kitchen marks it picked up; A gets one personal single-use code of "Gratis Köfte"; another
-- account cannot redeem it; A redeems it on the next order.
do $$ declare v jsonb; v_order uuid; v_code text; begin
  v := rf.claim('51', lower(rf.code('01')));
  assert (v ->> 'claimed')::boolean and v ->> 'status' = 'pending' and v ->> 'minOrderCents' = '1500', v::text;
  assert (select referred_by_customer_id from public.customers where id = rf.customer('51')) = pt.cu('01'), 'referred_by not set';
  assert rf.claim('51', rf.code('01')) ->> 'claimed' = 'true', 'same code again';
  v_order := rf.keep('b_order', rf.order('51'));
  update public.orders set status = 'confirmed' where id = v_order;
  assert rf.grants('51') = '{}' and (rf.referral('51')).status = 'pending', 'rewarded before completion';
  perform pt.as_user(pt.u('93'));
  set local role authenticated;
  update public.orders set status = 'picked_up' where id = v_order;
  reset role;
  assert rf.grants('51') = '{active}' and (rf.referral('51')).status = 'rewarded' and (rf.referral('51')).qualifying_order_id = v_order, rf.grants('51')::text;
  v_code := rf.active_code('51');
  assert v_code ~ '^REF-[A-Z2-9]{10}$' and (select max_uses from public.coupon_codes where code = v_code) = 1, v_code;
  v := rf.my('01');
  assert v -> 'stats' ->> 'rewarded' = '1' and v -> 'rewards' -> 0 ->> 'status' = 'available' and v -> 'rewards' -> 0 ->> 'code' = v_code, v::text;
  assert rf.my('51') -> 'referredBy' ->> 'status' = 'rewarded', 'invitee view';
  assert rf.try_order('51', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_not_available', 'someone else redeems';
  perform pt.as_user(null);
  assert pt.try_place(pt.t('a'), pt.cart(), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_not_available', 'a guest redeems';
  assert rf.try_order('01', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'OK:1000', 'the referrer cannot redeem';
  assert rf.my('01') -> 'rewards' -> 0 ->> 'status' = 'redeemed', 'not redeemed';
  assert rf.try_order('01', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_usage_limit', 'redeemed twice';
  raise notice 'PASS RF-06 A invites B: claim, order, kitchen marks it picked up, one personal code for A, only A redeems it, once';
end $$;

-- RF-07 never a double reward: further completed orders of B, the same status again, B's order going back and forth.
do $$ declare v_order uuid; begin
  v_order := rf.order('51');
  update public.orders set status = 'picked_up' where id = v_order;
  update public.orders set status = 'ready' where id = rf.id('b_order');
  update public.orders set status = 'picked_up' where id = rf.id('b_order');
  assert rf.grants('51') = '{active}', rf.grants('51')::text;
  assert rf.claim('51', rf.code('02')) ->> 'reason' = 'referral_not_available', 'second referrer';
  assert rf.refusal('51', '02') = 'already_referred', 'second referrer';
  -- The same person with another account: same phone or same device.
  update auth.users set raw_user_meta_data = raw_user_meta_data || '{"phone": "0151 2000051"}' where id = pt.u('59');
  assert rf.claim('59', rf.code('02')) ->> 'reason' = 'referral_not_available', 'same phone, other account';
  assert rf.refusal('59', '02') = 'already_referred', 'same phone, other account';
  update auth.users set raw_user_meta_data = raw_user_meta_data || '{"phone": "0151 2000059"}' where id = pt.u('59');
  update public.customers set phone = '0151 2000059' where id = rf.customer('59');
  raise notice 'PASS RF-07 never a double reward: later orders, repeated status, a second referrer or a second account of B get nothing';
end $$;

-- RF-08 below the minimum: C (U55) orders 2.50, picked up: nothing; the next order of 17.50 qualifies.
do $$ declare v_order uuid; begin
  assert (rf.claim('55', rf.code('01')) ->> 'claimed')::boolean, 'claim C';
  v_order := rf.order('55', jsonb_build_array(pt.l('03')));
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('55') = '{}' and (rf.referral('55')).status = 'pending', 'rewarded below the minimum';
  v_order := rf.order('55');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('55') = '{active}', rf.grants('55')::text;
  raise notice 'PASS RF-08 an order below the minimum earns nothing; the first completed order at or above it does';
end $$;

-- RF-09 cancelled before the reward: D (U56) orders, the order is cancelled before pickup: nothing, still pending.
do $$ declare v_order uuid; begin
  assert (rf.claim('56', rf.code('01')) ->> 'claimed')::boolean, 'claim D';
  v_order := rf.order('56');
  update public.orders set status = 'confirmed' where id = v_order;
  update public.orders set status = 'cancelled' where id = v_order;
  assert rf.grants('56') = '{}' and (rf.referral('56')).status = 'pending', 'cancelled order rewarded';
  raise notice 'PASS RF-09 an order cancelled before completion earns nothing';
end $$;

-- RF-10 cancelled or refunded after the reward, code unused: revoked, code off, referral waits again; the next
-- qualifying order of the invitee rewards once more (one active reward). A used code stays (RF-11).
do $$ declare v_order uuid; v_code text; begin
  v_order := rf.order('56');
  update public.orders set status = 'picked_up' where id = v_order;
  v_code := rf.active_code('56');
  assert v_code is not null, 'no reward for D';
  update public.orders set payment_status = 'refunded' where id = v_order;
  assert rf.grants('56') = '{revoked}' and (rf.referral('56')).status = 'pending' and (rf.referral('56')).qualifying_order_id is null, rf.grants('56')::text;
  assert not (select is_active from public.coupon_codes where code = v_code), 'revoked code still on';
  assert rf.try_order('01', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_unknown', 'revoked code redeemed';
  assert (select r -> 'status' from jsonb_array_elements(rf.my('01') -> 'rewards') r where r ->> 'code' is null and r ->> 'status' = 'revoked' limit 1) is not null, 'my view';
  v_order := rf.order('56');
  update public.orders set status = 'picked_up' where id = v_order;
  update public.orders set status = 'cancelled' where id = v_order;
  v_order := rf.order('56');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('56') = '{revoked,revoked,active}', rf.grants('56')::text;
  raise notice 'PASS RF-10 refund or cancellation after the reward revokes an unused code; a later qualifying order rewards once';
end $$;

-- RF-11 cancelled after the reward was used: the reward stays, no second one.
do $$ declare v_code text; begin
  v_code := rf.active_code('55');
  assert rf.try_order('01', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'OK:1000', 'redeem C reward';
  update public.orders set status = 'cancelled' where id = (rf.referral('55')).qualifying_order_id;
  assert rf.grants('55') = '{active}' and (rf.referral('55')).status = 'rewarded', rf.grants('55')::text;
  raise notice 'PASS RF-11 a used reward stays when the qualifying order is cancelled later';
end $$;

-- RF-12 brake: at most N rewards per referrer within the period; the next one is limit_reached (nothing granted);
-- its cancellation lets it wait again.
do $$ declare v_order uuid; v_active integer; begin
  select count(*) into v_active from public.referral_reward_grants where customer_id = pt.cu('01') and status in ('held', 'active');
  perform rf.settings(jsonb_build_object('maxRewardsPerPeriod', v_active));
  assert (rf.claim('57', rf.code('01')) ->> 'claimed')::boolean, 'claim E';
  v_order := rf.order('57');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('57') = '{}' and (rf.referral('57')).status = 'limit_reached', (rf.referral('57')).status;
  update public.orders set status = 'cancelled' where id = v_order;
  assert (rf.referral('57')).status = 'pending', 'limit_reached kept after cancel';
  perform rf.settings();
  raise notice 'PASS RF-12 brake: beyond N rewards per period nothing is granted (limit_reached)';
end $$;

-- RF-13 held for approval: a friend on the referrer's connection (U60), a friend delivering to the referrer's address
-- (U61), and every reward while "requires approval" (U58). Held rewards have no code; staff cannot decide; the owner
-- approves (code) or rejects (referral rejected); a cancelled qualifying order revokes a held reward.
do $$ declare v_order uuid; v_grant uuid; v jsonb; begin
  perform rf.connection('203.0.113.7');
  perform rf.my('02', 'device-of-referrer-u2-0001');
  v := rf.claim('60', rf.code('02'));
  perform rf.connection(null);
  assert (v ->> 'claimed')::boolean and (rf.referral('60')).hold_reasons = '{same_connection}', (rf.referral('60')).hold_reasons::text;
  v_order := rf.order('60');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('60') = '{held}' and (rf.referral('60')).status = 'held' and rf.active_code('60') is null, rf.grants('60')::text;
  select id into v_grant from public.referral_reward_grants where referral_id = (rf.referral('60')).id;
  perform pt.as_user(pt.u('92'));
  assert rf.try(format($q$select public.review_referral_reward_v1(pt.t('a'), '%s', true, 'admin_ui')$q$, v_grant)) like '42501:%', 'staff decides';
  perform pt.as_user(pt.u('94'));
  assert rf.try(format($q$select public.review_referral_reward_v1(pt.t('a'), '%s', true, 'admin_ui')$q$, v_grant)) like '42501:%', 'other owner decides';
  perform pt.as_user(pt.u('91'));
  v := public.review_referral_reward_v1(pt.t('a'), v_grant, true, 'admin_ui');
  assert v ->> 'status' = 'active' and rf.active_code('60') ~ '^REF-' and (rf.referral('60')).status = 'rewarded', v::text;
  assert rf.try(format($q$select public.review_referral_reward_v1(pt.t('a'), '%s', false, 'admin_ui')$q$, v_grant)) = '22023:reward not held', 'decided twice';

  assert (rf.claim('61', rf.code('02')) ->> 'claimed')::boolean, 'claim U61';
  assert (rf.referral('61')).hold_reasons = '{}', 'U61 held at the claim';
  v_order := rf.order('61', pt.cart(), '{"postalCode": "10115"}', 'delivery');
  update public.orders set status = 'delivered' where id = v_order;
  assert rf.grants('61') = '{held}', rf.grants('61')::text;
  select id into v_grant from public.referral_reward_grants where referral_id = (rf.referral('61')).id;
  assert (select hold_reasons from public.referral_reward_grants where id = v_grant) = '{same_address}', 'hold reason';
  perform pt.as_user(pt.u('91'));
  perform public.review_referral_reward_v1(pt.t('a'), v_grant, false, 'admin_ui');
  assert rf.grants('61') = '{rejected}' and (rf.referral('61')).status = 'rejected', rf.grants('61')::text;
  v_order := rf.order('61');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('61') = '{rejected}', 'rewarded after rejection';

  perform rf.settings('{"requiresApproval": true}');
  assert (rf.claim('58', rf.code('01')) ->> 'claimed')::boolean, 'claim U58';
  v_order := rf.order('58');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('58') = '{held}' and (select hold_reasons from public.referral_reward_grants where referral_id = (rf.referral('58')).id) = '{manual_review}', 'manual review';
  update public.orders set status = 'cancelled' where id = v_order;
  assert rf.grants('58') = '{revoked}' and (rf.referral('58')).status = 'pending', 'held reward kept after cancel';
  perform rf.settings();
  assert (select count(*) from public.tenant_admin_audit_events where action in ('referral_reward.approved', 'referral_reward.rejected')) = 2, 'review audits';
  raise notice 'PASS RF-13 suspicious cases (same connection, same address, approval required) are held; only owners decide';
end $$;

-- RF-14 the optional invitee reward: none by default (no invitee grant so far); configured, the claim gives the invitee
-- a personal code of "Willkommen" that only the invitee can redeem.
do $$ declare v_code text; begin
  assert not exists (select 1 from public.referral_reward_grants where recipient = 'invitee'), 'invitee reward by default';
  perform rf.settings(jsonb_build_object('inviteePromotionId', rf.id('welcome')));
  assert rf.my('62') -> 'inviteeReward' ->> 'label' = 'Willkommen', 'offer without invitee reward';
  assert (rf.claim('62', rf.code('02')) ->> 'claimed')::boolean, 'claim U62';
  v_code := rf.active_code('62', 'invitee');
  assert v_code ~ '^REF-' and rf.grants('62', 'invitee') = '{active}', rf.grants('62', 'invitee')::text;
  assert rf.try_order('02', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_not_available', 'referrer uses invitee code';
  assert rf.try_order('62', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'OK:1450', 'invitee cannot use own code';
  perform rf.settings();
  raise notice 'PASS RF-14 no invitee reward by default; configured, the invitee gets an own personal code at the claim';
end $$;

-- RF-15 the coupon admin leaves reward codes to the program: not listed (counted), not editable or deletable, not
-- counted in the code limit; a promotion the program uses cannot be deleted.
do $$ declare v jsonb; v_code uuid; begin
  perform pt.as_user(pt.u('91'));
  v := (select value from jsonb_array_elements(public.get_promotions_v1(pt.t('a')) -> 'promotions') where value ->> 'id' = rf.id('reward')::text);
  assert v -> 'codes' = '[]'::jsonb and not (v ->> 'deletable')::boolean, v::text;
  assert (select count(*) from public.coupon_codes where promotion_id = rf.id('reward')) >= 5, 'reward codes missing';
  select coupon_code_id into v_code from public.referral_reward_grants where coupon_code_id is not null limit 1;
  assert rf.try(format($q$select public.save_coupon_code_v1(pt.t('a'), '{"id": "%s", "code": "MEINS", "maxUses": null, "isActive": true}', 'admin_ui')$q$, v_code))
    like 'P0002:%', 'reward code edited';
  assert rf.try(format($q$select public.delete_coupon_code_v1(pt.t('a'), '%s', 'admin_ui')$q$, v_code)) like 'P0002:%', 'reward code deleted';
  assert rf.try(format($q$select public.delete_promotion_v1(pt.t('a'), '%s', 'admin_ui')$q$, rf.id('welcome'))) = '23503:promotion in use', 'template deleted';
  assert rf.try(format($q$select public.save_coupon_code_v1(pt.t('a'), '{"id": null, "promotionId": "%s", "code": "SOMMER", "maxUses": null, "isActive": true}', 'admin_ui')$q$,
    rf.id('reward'))) = 'OK', 'normal code refused';
  raise notice 'PASS RF-15 reward codes are not listed, edited, deleted or limited by the coupon admin; used templates stay';
end $$;

-- RF-16 admin views and isolation: program stats and the referral list of A for A's owner; B's owner and A's staff
-- see nothing; members read no other tenant's rows; list filters and pages.
do $$ declare v jsonb; begin
  perform pt.as_user(pt.u('91'));
  v := public.get_referral_program_v1(pt.t('a'));
  assert (v -> 'stats' ->> 'referrals')::integer = 8 and (v -> 'stats' ->> 'rejected')::integer = 1, v::text;
  v := public.list_referrals_v1(pt.t('a'), 'rewarded', 2, 0);
  assert jsonb_array_length(v -> 'referrals') = 2 and (v ->> 'hasMore')::boolean
    and v -> 'referrals' -> 0 -> 'referrer' ->> 'name' is not null and not (v -> 'referrals' -> 0 -> 'invitee') ? 'email', v::text;
  assert rf.try($q$select public.list_referrals_v1(pt.t('a'), 'nope')$q$) like '22023:%', 'bad status';
  perform pt.as_user(pt.u('94'));
  assert rf.try($q$select public.list_referrals_v1(pt.t('a'))$q$) like '42501:%', 'B owner lists A';
  assert public.get_referral_program_v1(pt.t('b')) -> 'stats' ->> 'referrals' = '0', 'B sees referrals';
  set local role authenticated;
  assert (select count(*) from public.referrals) = 0 and (select count(*) from public.referral_reward_grants) = 0, 'B owner reads A rows';
  perform pt.as_user(pt.u('51'));
  assert (select count(*) from public.referrals) = 0 and (select count(*) from public.referral_codes) = 0, 'a customer reads the tables';
  reset role;
  raise notice 'PASS RF-16 admin stats and list for owners and admins of the tenant only; tables invisible to others';
end $$;

-- RF-17 the qualifying order's contact data: a friend of U2 (U63) orders for pickup with U2's phone (same_contact); a
-- friend (U64) orders with the gmail alias of a guest who ordered before the claim (contact_seen); an account whose
-- e-mail is an alias of an earlier guest order's gmail address (U65) is not a new customer. Held, not refused.
-- E1 (referral_extra_hold_reasons) also holds when the same phone/e-mail matches a prior fraud signal or the referrer
-- (fraud_phone_match / fraud_referrer_match / fraud_email_match); C1 fixtures keep distinct phones/e-mails for the
-- happy-path cases that expect an active reward.
do $$ declare v_order uuid; v jsonb; v_holds text[]; begin
  assert (rf.claim('63', rf.code('02')) ->> 'claimed')::boolean, 'claim U63';
  perform pt.as_user(pt.u('63'));
  v_order := (pt.place(pt.t('a'), pt.cart(), '{}', 'u63@example.invalid', rf.phone('02')) ->> 'orderId')::uuid;
  update public.orders set status = 'picked_up' where id = v_order;
  select hold_reasons into v_holds from public.referral_reward_grants where referral_id = (rf.referral('63')).id;
  assert rf.grants('63') = '{held}' and v_holds @> '{same_contact,fraud_phone_match,fraud_referrer_match}',
    coalesce(v_holds::text, rf.grants('63')::text);

  perform pt.as_user(null);
  v_order := (pt.place(pt.t('a'), pt.cart(), '{}', 'Kontakt.Seen@gmail.com', '0151 5550064') ->> 'orderId')::uuid;
  update public.orders set created_at = now() - interval '1 hour' where id = v_order;
  assert (rf.claim('64', rf.code('02')) ->> 'claimed')::boolean, 'claim U64';
  perform pt.as_user(pt.u('64'));
  v_order := (pt.place(pt.t('a'), pt.cart(), '{}', 'kontaktseen+neu@gmail.com', rf.phone('64')) ->> 'orderId')::uuid;
  update public.orders set status = 'picked_up' where id = v_order;
  select hold_reasons into v_holds from public.referral_reward_grants where referral_id = (rf.referral('64')).id;
  assert rf.grants('64') = '{held}' and v_holds @> '{contact_seen,fraud_email_match}',
    coalesce(v_holds::text, rf.grants('64')::text);

  perform pt.as_user(null);
  perform pt.place(pt.t('a'), pt.cart(), '{}', 'john.doe@gmail.com', '0151 5550065');
  assert rf.claim('65', rf.code('02')) ->> 'reason' = 'referral_not_available', 'gmail alias of an earlier order';
  assert rf.refusal('65', '02') = 'not_new_customer', 'gmail alias of an earlier order';
  raise notice 'PASS RF-17 the order''s phone or e-mail of the referrer or of an earlier order holds the reward (C1 + E1 fraud_); gmail aliases are not new customers';
end $$;

-- RF-18 the qualifying order is refunded while the referrer's reward code is in an open order: the reward stays, the
-- code is switched off, so cancelling that open order does not make the code redeemable again.
do $$ declare v_code text; v_order uuid; begin
  v_code := rf.active_code('60');
  assert v_code is not null and (rf.referral('60')).status = 'rewarded', 'no reward for U60';
  v_order := rf.order('02', pt.cart(), jsonb_build_object('couponCode', v_code));
  update public.orders set payment_status = 'refunded' where id = (rf.referral('60')).qualifying_order_id;
  assert rf.grants('60') = '{active}' and (rf.referral('60')).status = 'rewarded', rf.grants('60')::text;
  assert not (select is_active from public.coupon_codes where code = v_code), 'code still on';
  update public.orders set status = 'cancelled' where id = v_order;
  assert rf.try_order('02', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_unknown', 'returned use redeemed again';
  raise notice 'PASS RF-18 a refund while the reward code is in an open order switches the code off; a returned use is not redeemable';
end $$;

-- RF-19 a deleted account takes its reward codes along: B's account (U56) is deleted, the referrer's unused reward code
-- of that referral is gone; C's (U55) reward code was used, so it stays, switched off; neither is a code anyone can
-- redeem or one the coupon admin lists, edits, deletes or counts.
do $$ declare v_unused text; v_used text; v_id uuid; v_count integer; begin
  v_unused := rf.active_code('56');
  v_used := rf.active_code('55');
  assert v_unused is not null and v_used is not null, 'no rewards for U56 and U55';
  delete from public.customers where id = rf.customer('56');
  delete from public.customers where id = rf.customer('55');
  assert not exists (select 1 from public.coupon_codes where code = v_unused), 'unused reward code kept';
  assert not (select is_active from public.coupon_codes where code = v_used), 'used reward code still on';
  assert rf.try_order('01', pt.cart(), jsonb_build_object('couponCode', v_unused)) = 'ERR:coupon_unknown', 'deleted reward code redeemed';
  perform pt.as_user(null);
  assert pt.try_place(pt.t('a'), pt.cart(), jsonb_build_object('couponCode', v_used)) = 'ERR:coupon_unknown', 'a guest redeems an orphaned code';
  select id into v_id from public.coupon_codes where code = v_used;
  assert not exists (select 1 from public.referral_reward_grants where coupon_code_id = v_id), 'grant of the used code kept';
  perform pt.as_user(pt.u('91'));
  assert not exists (select 1 from jsonb_array_elements(public.get_promotions_v1(pt.t('a')) -> 'promotions') p, jsonb_array_elements(p -> 'codes') c
    where c ->> 'id' = v_id::text), 'orphaned reward code listed';
  assert rf.try(format($q$select public.save_coupon_code_v1(pt.t('a'), '{"id": "%s", "code": "%s", "maxUses": 1, "isActive": true}', 'admin_ui')$q$,
    v_id, v_used)) like 'P0002:%', 'orphaned reward code switched on';
  assert rf.try(format($q$select public.delete_coupon_code_v1(pt.t('a'), '%s', 'admin_ui')$q$, v_id)) like 'P0002:%', 'orphaned reward code deleted';
  v_count := (select count(*) from public.coupon_codes where tenant_id = pt.t('a') and not is_referral_reward);
  insert into public.coupon_codes(tenant_id, promotion_id, code, max_uses)
  select pt.t('a'), rf.id('reward'), 'FILL' || g, 1 from generate_series(1, 999 - v_count) g;
  assert rf.try(format($q$select public.save_coupon_code_v1(pt.t('a'), '{"id": null, "promotionId": "%s", "code": "LETZTER", "maxUses": null, "isActive": true}', 'admin_ui')$q$,
    rf.id('reward'))) = 'OK', 'reward codes counted toward the code limit';
  assert not (select is_active from public.coupon_codes where id = v_id), 'orphaned reward code on';
  raise notice 'PASS RF-19 a deleted account deletes the unused reward codes of its rewards and switches the used ones off; the coupon admin still leaves them alone';
end $$;

-- RF-20 confirmed mobile number (202610241801, docs/HANDYNUMMER_BESTAETIGUNG.md): while the operator requires it, a
-- reward is held instead of granted when the invitee (and, for the referrer's reward, the referrer) has no confirmed
-- number; with both numbers confirmed it is granted as before. Rolled back (sqlstate RF020).
do $$ declare v_order uuid; v_code text; v_ref uuid; begin
  begin
    update public.phone_verification_config set required = true;
    insert into auth.users(id,email,raw_user_meta_data,created_at) values
      (pt.u('66'),'u66@example.invalid','{"name":"Freund 66","phone":"0151 2000066"}',now()),
      (pt.u('67'),'u67@example.invalid','{"name":"Freund 67","phone":"0151 2000067"}',now());
    perform rf.settings(jsonb_build_object('inviteePromotionId', rf.id('welcome')));
    -- U66 without confirmed number invites itself into U4's program: both rewards held.
    assert (rf.claim('66', rf.code('04')) ->> 'claimed')::boolean, 'claim U66';
    v_ref := (rf.referral('66')).id;
    assert (select hold_reasons from public.referral_reward_grants where referral_id = v_ref and recipient = 'invitee') = '{invitee_phone_unverified}'
      and rf.grants('66', 'invitee') = '{held}', 'invitee reward ' || rf.grants('66', 'invitee')::text;
    v_order := rf.order('66');
    perform pt.as_user(pt.u('93'));
    set local role authenticated;
    update public.orders set status = 'picked_up' where id = v_order;
    reset role;
    assert (select hold_reasons from public.referral_reward_grants where referral_id = v_ref and recipient = 'referrer')
      = '{invitee_phone_unverified,referrer_phone_unverified}' and rf.grants('66') = '{held}' and (rf.referral('66')).status = 'held', 'referrer reward ' || rf.grants('66')::text;
    -- U4 and U67 confirm their numbers: U67's rewards are granted.
    v_code := public.start_phone_verification_v1(pt.t('a'), pt.u('04'), '0170 4000004') ->> 'code';
    perform pt.as_user(pt.u('04'));
    assert public.verify_phone_code_v1(pt.t('a'), v_code) ->> 'status' = 'verified', 'U4 confirms';
    assert (rf.claim('67', rf.code('04')) ->> 'claimed')::boolean, 'claim U67';
    assert rf.grants('67', 'invitee') = '{held}', 'U67 unconfirmed at the claim';
    v_code := public.start_phone_verification_v1(pt.t('a'), pt.u('67'), '0170 4000067') ->> 'code';
    perform pt.as_user(pt.u('67'));
    assert public.verify_phone_code_v1(pt.t('a'), v_code) ->> 'status' = 'verified', 'U67 confirms';
    v_order := rf.order('67');
    perform pt.as_user(pt.u('93'));
    set local role authenticated;
    update public.orders set status = 'picked_up' where id = v_order;
    reset role;
    assert rf.grants('67') = '{active}' and (rf.referral('67')).status = 'rewarded', 'both confirmed ' || rf.grants('67')::text;
    raise exception using errcode = 'RF020';
  exception when sqlstate 'RF020' then reset role;
  end;
  raise notice 'PASS RF-20 with the phone requirement on, rewards of accounts without confirmed number are held (invitee, referrer); confirmed ones are granted';
end $$;
