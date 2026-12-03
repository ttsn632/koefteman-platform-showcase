-- Referral admin checks (202610241901, docs/EMPFEHLUNGEN.md) on ../promotions/01_fixtures.sql and
-- ../referrals/01_fixtures.sql. Shop and admin calls carry the account's JWT (pt.as_user); the kitchen marks the first
-- order picked up as role authenticated, other status changes run as the test owner. Each block raises on failure and
-- prints PASS; the blocks build on each other.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- The customer's own view must not carry anything of the invited people (U51, U55 to U58): no e-mail, phone or name.
create function rf.leaks(p_view jsonb) returns boolean language sql stable as $$
  select position('@' in p_view::text) > 0 or exists (select 1 from auth.users u where u.id in (pt.u('51'), pt.u('55'), pt.u('56'), pt.u('57'), pt.u('58'))
    and (position(u.raw_user_meta_data ->> 'name' in p_view::text) > 0 or position(regexp_replace(u.raw_user_meta_data ->> 'phone', '\D', '', 'g') in
      regexp_replace(p_view::text, '\D', '', 'g')) > 0))
$$;
create function rf.cancel(p_user text, p_invitee text, p_fraud boolean, p_tenant uuid default pt.t('a')) returns jsonb language plpgsql as $$
begin perform pt.as_user(pt.u(p_user)); return public.cancel_referral_v1(p_tenant, (rf.referral(p_invitee)).id, p_fraud, 'admin_ui'); end $$;
create function rf.audits(p_action text) returns bigint language sql stable as $$
  select count(*) from public.tenant_admin_audit_events where tenant_id = pt.t('a') and action = p_action $$;
grant execute on all functions in schema rf to anon, authenticated, service_role;

-- RA-01 grants: the new admin RPCs for members (role checked inside), security definer; nothing for guests.
do $$ declare f text; begin
  foreach f in array array['public.cancel_referral_v1(uuid,uuid,boolean,text)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon may call ' || f;
    assert has_function_privilege('authenticated', f, 'execute'), 'members may not call ' || f;
    assert (select prosecdef from pg_proc where oid = f::regprocedure), 'not security definer: ' || f;
  end loop;
  assert has_function_privilege('anon', 'public.get_my_referral_v1(uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public.list_referrals_v1(uuid,text,integer,integer)', 'execute'), 'replaced functions lost their grants';
  raise notice 'PASS RA-01 Storno/Betrug for members only (role inside), replaced reads keep their grants';
end $$;

-- RA-02 played through, A (U1) invites B (U51): the owner switches the program on (minimum 15.00, reward "Gratis Köfte",
-- no invitee reward); A opens "Freunde werben" and shares the code; B registers with it and orders 17.50; the kitchen
-- marks it picked up; A gets a personal reward code; A's invite list shows the invite as date and status only, the
-- admin counts it as invited, qualified and rewarded.
do $$ declare v jsonb; v_order uuid; v_code text; begin
  v := rf.settings();
  assert (v -> 'settings' ->> 'isEnabled')::boolean and v -> 'stats' ->> 'qualified' = '0' and v -> 'stats' ->> 'fraud' = '0', v::text;
  v := rf.my('01', 'device-of-referrer-u1-0001');
  assert v ->> 'code' = rf.code('01') and v -> 'invites' = '[]'::jsonb and not v ? 'codeActive', v::text;
  assert (rf.claim('51', v ->> 'code', 'device-of-friend-u51-00001') ->> 'claimed')::boolean, 'B cannot claim';
  v := rf.my('01');
  assert jsonb_array_length(v -> 'invites') = 1 and v -> 'invites' -> 0 ->> 'status' = 'pending', v::text;
  v_order := rf.order('51');
  update public.orders set status = 'confirmed' where id = v_order;
  perform pt.as_user(pt.u('93'));
  set local role authenticated;
  update public.orders set status = 'picked_up' where id = v_order;
  reset role;
  v_code := rf.active_code('51');
  assert v_code ~ '^REF-' and (rf.referral('51')).status = 'rewarded', 'A not rewarded';
  v := rf.my('01');
  assert v -> 'invites' -> 0 ->> 'status' = 'rewarded' and v -> 'rewards' -> 0 ->> 'code' = v_code
    and (select array_agg(k order by k) from jsonb_object_keys(v -> 'invites' -> 0) k) = '{claimedAt,status}', v::text;
  assert not rf.leaks(v), 'A''s view shows data of B: ' || v::text;
  v := rf.my('51');
  assert v -> 'referredBy' ->> 'status' = 'rewarded' and v -> 'invites' = '[]'::jsonb and position(rf.code('01') in v::text) = 0
    and position((select name from public.customers where id = pt.cu('01')) in v::text) = 0, 'B''s view: ' || v::text;
  perform pt.as_user(pt.u('91'));
  v := public.get_referral_program_v1(pt.t('a')) -> 'stats';
  assert v ->> 'referrals' = '1' and v ->> 'qualified' = '1' and v ->> 'rewarded' = '1' and v ->> 'rewardsActive' = '1' and v ->> 'rewardsHeld' = '0', v::text;
  v := public.list_referrals_v1(pt.t('a'), null, 50, 0) -> 'referrals' -> 0;
  assert v -> 'decision' = 'null'::jsonb and v -> 'referrer' ->> 'code' = rf.code('01') and not v -> 'referrer' ? 'codeId'
    and v -> 'qualifyingOrder' ->> 'id' = v_order::text and position('@' in v::text) = 0, v::text;
  raise notice 'PASS RA-02 A invites B played through: share code, claim, order, picked up, reward code; A sees date and status only, the admin counts it';
end $$;

-- RA-03 review queue: with "every reward needs approval" C (U55) qualifies, the reward is held ("zur Prüfung"), the list
-- filters it as review, A sees "review"; the owner approves it and it gets its code.
do $$ declare v jsonb; v_order uuid; begin
  perform rf.settings('{"requiresApproval": true}');
  assert (rf.claim('55', rf.code('01')) ->> 'claimed')::boolean, 'C cannot claim';
  v_order := rf.order('55');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('55') = '{held}' and (rf.referral('55')).status = 'held' and rf.active_code('55') is null, rf.grants('55')::text;
  perform pt.as_user(pt.u('91'));
  v := public.list_referrals_v1(pt.t('a'), 'review', 50, 0);
  assert jsonb_array_length(v -> 'referrals') = 1 and v -> 'referrals' -> 0 -> 'rewards' -> 0 ->> 'status' = 'held'
    and v -> 'referrals' -> 0 -> 'rewards' -> 0 -> 'holdReasons' = '["manual_review"]'::jsonb, v::text;
  assert public.get_referral_program_v1(pt.t('a')) -> 'stats' ->> 'rewardsHeld' = '1', 'held not counted';
  assert rf.try($q$select public.list_referrals_v1(pt.t('a'), 'fraud', 50, 0)$q$) like '22023:%', 'unknown filter';
  v := rf.my('01');
  assert (select array_agg(i ->> 'status' order by i ->> 'status') from jsonb_array_elements(v -> 'invites') i) = '{review,rewarded}', v::text;
  perform pt.as_user(pt.u('91'));
  v := public.review_referral_reward_v1(pt.t('a'), (select id from public.referral_reward_grants where referral_id = (rf.referral('55')).id), true, 'admin_ui');
  assert v ->> 'status' = 'active' and rf.active_code('55') is not null and (rf.referral('55')).status = 'rewarded', v::text;
  raise notice 'PASS RA-03 a held reward is in the review queue, the referrer sees "review", approval gives it its code';
end $$;

-- RA-04 Storno: the owner cancels B's rewarded referral; the unused reward is revoked and its code switched off; A's
-- invite is closed; a cancelled referral cannot be cancelled again, but can still be marked as fraud, which is final.
do $$ declare v jsonb; v_code text; v_order uuid; begin
  v_code := rf.active_code('51');
  v := rf.cancel('91', '51', false);
  assert v ->> 'decision' = 'cancelled' and v -> 'rewards' -> 0 ->> 'status' = 'revoked' and v -> 'rewards' -> 0 ->> 'recipient' = 'referrer', v::text;
  assert (rf.referral('51')).status = 'rejected' and (rf.referral('51')).decision = 'cancelled' and rf.grants('51') = '{revoked}', rf.grants('51')::text;
  assert not (select is_active from public.coupon_codes where code = v_code), 'reward code still on';
  assert rf.try_order('01', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_unknown', 'revoked code redeemed';
  v := rf.my('01');
  assert exists (select 1 from jsonb_array_elements(v -> 'invites') i where i ->> 'status' = 'closed')
    and exists (select 1 from jsonb_array_elements(v -> 'rewards') r where r ->> 'status' = 'revoked' and r -> 'code' = 'null'::jsonb), v::text;
  assert rf.try($q$select rf.cancel('91', '51', false)$q$) = '22023:referral closed', 'cancelled twice';
  assert rf.audits('referral.cancelled') = 1, 'cancel not audited once';
  v := rf.cancel('91', '51', true);
  assert v ->> 'decision' = 'fraud' and v -> 'rewards' = '[]'::jsonb and (rf.referral('51')).decision = 'fraud', v::text;
  assert rf.try($q$select rf.cancel('91', '51', true)$q$) = '22023:referral closed' and rf.try($q$select rf.cancel('91', '51', false)$q$) = '22023:referral closed',
    'fraud changed';
  assert (select previous ->> 'decision' from public.tenant_admin_audit_events where action = 'referral.marked_fraud' and target = (rf.referral('51')).id::text) = 'cancelled',
    'fraud audit without the previous decision';
  -- B's later qualifying order rewards nothing.
  v_order := rf.order('51');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('51') = '{revoked}' and (rf.referral('51')).status = 'rejected', 'a closed referral was rewarded again';
  raise notice 'PASS RA-04 Storno revokes the unused reward and switches its code off; then Betrug is still possible and final; no later reward';
end $$;

-- RA-05 Betrug on a held case: D (U56) qualifies while approval is on; the owner marks it as fraud: the held reward is
-- rejected and never gets a code; a later order of D rewards nothing.
do $$ declare v jsonb; v_order uuid; begin
  assert (rf.claim('56', rf.code('01')) ->> 'claimed')::boolean, 'D cannot claim';
  v_order := rf.order('56');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('56') = '{held}', rf.grants('56')::text;
  v := rf.cancel('91', '56', true);
  assert v ->> 'decision' = 'fraud' and v -> 'rewards' -> 0 ->> 'status' = 'rejected', v::text;
  assert rf.grants('56') = '{rejected}' and rf.active_code('56') is null and (rf.referral('56')).status = 'rejected', rf.grants('56')::text;
  perform pt.as_user(pt.u('91'));
  assert rf.try(format($q$select public.review_referral_reward_v1(pt.t('a'), '%s', true, 'admin_ui')$q$,
    (select id from public.referral_reward_grants where referral_id = (rf.referral('56')).id))) = '22023:reward not held', 'approved after fraud';
  v_order := rf.order('56');
  update public.orders set status = 'picked_up' where id = v_order;
  assert rf.grants('56') = '{rejected}', 'rewarded after fraud';
  assert rf.audits('referral.marked_fraud') = 2, 'fraud not audited';
  perform pt.as_user(pt.u('91'));
  v := public.get_referral_program_v1(pt.t('a')) -> 'stats';
  assert v ->> 'fraud' = '2' and v ->> 'cancelled' = '0' and v ->> 'rewardsRevoked' = '1' and v ->> 'qualified' = '3' and v ->> 'rewardsHeld' = '0', v::text;
  raise notice 'PASS RA-05 Betrug on a held reward rejects it without a code; no approval or later reward after it';
end $$;

-- RA-06 Betrug after the reward was used: E (U57) is rewarded (approval off), A redeems the code; marking it as fraud
-- keeps the used reward (it cannot be taken back) and switches its code off, so a cancelled use is not redeemable again.
do $$ declare v jsonb; v_code text; v_use uuid; v_order uuid; begin
  perform rf.settings();
  assert (rf.claim('57', rf.code('01')) ->> 'claimed')::boolean, 'E cannot claim';
  v_order := rf.order('57');
  update public.orders set status = 'picked_up' where id = v_order;
  v_code := rf.active_code('57');
  v_use := rf.order('01', pt.cart(), jsonb_build_object('couponCode', v_code));
  v := rf.cancel('91', '57', true);
  assert v -> 'rewards' -> 0 ->> 'status' = 'redeemed' and rf.grants('57') = '{active}' and (rf.referral('57')).decision = 'fraud', v::text;
  assert not (select is_active from public.coupon_codes where code = v_code), 'used code still on';
  update public.orders set status = 'cancelled' where id = v_use;
  assert rf.try_order('01', pt.cart(), jsonb_build_object('couponCode', v_code)) = 'ERR:coupon_unknown', 'returned use redeemed again';
  raise notice 'PASS RA-06 Betrug after the reward was used keeps it and switches its code off';
end $$;

-- RA-07 data minimisation: loading the account (no device id) notes no device or connection signal, even on a known
-- connection; opening "Freunde werben" (device id given) notes both as HMAC; F (U58) then claims A's code.
do $$ begin
  perform rf.connection('198.51.100.9');
  perform rf.my('58');
  assert rf.customer('58') is not null and not exists (select 1 from public.referral_signals where customer_id = rf.customer('58')), 'account load noted signals';
  perform rf.my('58', 'device-of-friend-u58-00001');
  assert (select array_agg(kind order by kind) from public.referral_signals where customer_id = rf.customer('58')) = '{connection,device}', 'tab open noted no signals';
  perform rf.connection(null);
  assert (rf.claim('58', rf.code('01')) ->> 'claimed')::boolean, 'F cannot claim';
  raise notice 'PASS RA-07 get_my_referral_v1 notes signals only with a device id (Freunde werben open), not on an account load';
end $$;

-- RA-08 tenant isolation and roles: staff and kitchen of A, the owner of B (with A's tenant or with B's tenant and A's
-- ids) and customers cannot cancel or mark; bad source or decision is refused; nothing changed.
do $$ declare v_ref uuid := (rf.referral('58')).id; v_before bigint; begin
  v_before := (select count(*) from public.tenant_admin_audit_events);
  perform pt.as_user(pt.u('92'));
  assert rf.try(format($q$select public.cancel_referral_v1(pt.t('a'), '%s', true, 'admin_ui')$q$, v_ref)) like '42501:%', 'staff marks fraud';
  perform pt.as_user(pt.u('93'));
  assert rf.try(format($q$select public.cancel_referral_v1(pt.t('a'), '%s', false, 'admin_ui')$q$, v_ref)) like '42501:%', 'kitchen cancels';
  perform pt.as_user(pt.u('58'));
  assert rf.try(format($q$select public.cancel_referral_v1(pt.t('a'), '%s', false, 'api')$q$, v_ref)) like '42501:%', 'customer cancels';
  perform pt.as_user(pt.u('94'));
  assert rf.try(format($q$select public.cancel_referral_v1(pt.t('a'), '%s', true, 'admin_ui')$q$, v_ref)) like '42501:%', 'B owner on A';
  assert rf.try(format($q$select public.cancel_referral_v1(pt.t('b'), '%s', true, 'admin_ui')$q$, v_ref)) like 'P0002:%', 'B owner with A''s referral';
  assert rf.try($q$select public.list_referrals_v1(pt.t('a'))$q$) like '42501:%', 'B owner lists A';
  perform pt.as_user(pt.u('91'));
  assert rf.try(format($q$select public.cancel_referral_v1(pt.t('a'), '%s', true, 'web')$q$, v_ref)) like '22023:%', 'bad source';
  assert rf.try(format($q$select public.cancel_referral_v1(pt.t('a'), '%s', null, 'admin_ui')$q$, v_ref)) = '22023:invalid decision', 'null decision';
  assert rf.try($q$select public.cancel_referral_v1(pt.t('a'), gen_random_uuid(), true, 'admin_ui')$q$) like 'P0002:%', 'unknown referral';
  assert (rf.referral('58')).status = 'pending' and (rf.referral('58')).decision is null, 'a refused call changed something';
  assert (select count(*) from public.tenant_admin_audit_events) = v_before, 'a refused call was audited';
  raise notice 'PASS RA-08 Storno and Betrug only for owners and admins of the tenant; foreign ids not found; refused calls change and audit nothing';
end $$;

-- RA-09 the customer's own view never carries another person's data: A's view after all of the above (five invites
-- in every state) and a referrer's view with many invites stay free of the invitees' e-mail, phone and name.
do $$ declare v jsonb; begin
  v := rf.my('01');
  assert jsonb_array_length(v -> 'invites') = 5
    and (select array_agg(i ->> 'status' order by i ->> 'status') from jsonb_array_elements(v -> 'invites') i) = '{closed,closed,closed,pending,rewarded}', v::text;
  assert not exists (select 1 from jsonb_array_elements(v -> 'invites') i where (select array_agg(k order by k) from jsonb_object_keys(i) k) <> '{claimedAt,status}'),
    'an invite carries more than date and status';
  assert not rf.leaks(v), 'A''s view shows data of an invitee: ' || v::text;
  raise notice 'PASS RA-09 the customer''s invite list is date and status only: no e-mail, phone or name of anyone else';
end $$;
