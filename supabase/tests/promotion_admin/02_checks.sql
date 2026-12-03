-- Promotion admin (202610231801, docs/AKTIONEN_COUPONS.md) on the promotions fixtures (../promotions/01_fixtures.sql):
-- owner 91, staff 92 and kitchen 93 of tenant A, owner 94 of tenant B. Admin calls run as role authenticated with the
-- member's JWT; the checks read audit rows and orders back as the test owner. Each block raises on failure and prints
-- PASS on success; the blocks build on each other (ids in pa.ids).
\set ON_ERROR_STOP on
set client_min_messages = notice;

create schema pa;
grant usage on schema pa to anon, authenticated;
create table pa.ids(k text primary key, v uuid);
grant select, insert, update on pa.ids to authenticated;
create function pa.id(p_k text) returns uuid language sql stable as $$ select v from pa.ids where k = p_k $$;
create function pa.keep(p_k text, p_v uuid) returns uuid language sql as $$
 insert into pa.ids values (p_k, p_v) on conflict (k) do update set v = excluded.v returning v $$;
-- 'OK' or '<sqlstate>:<message>' of a statement, run as the current role.
create function pa.try(p_sql text) returns text language plpgsql as $$
declare v_state text; v_message text; begin
 execute p_sql; return 'OK';
exception when others then
 get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
 return v_state || ':' || v_message;
end $$;
-- A complete promotion payload: 10 % on everything, automatic, for everyone; p_patch overrides fields.
create function pa.promo(p_patch jsonb default '{}') returns jsonb language sql immutable as $$
 select jsonb_build_object('id', null, 'name', 'Herbst 10 %', 'publicLabel', '10 % Herbstrabatt', 'trigger', 'automatic',
   'type', 'percent_off', 'percent', 10, 'amountCents', null, 'minOrderCents', 0, 'startsAt', null, 'endsAt', null,
   'orderTypes', jsonb_build_array('pickup', 'delivery'), 'audience', 'all', 'newCustomerDays', null, 'bundleRule', 'exclude',
   'isCombinable', false, 'usageLimitTotal', null, 'usageLimitPerCustomer', null, 'isActive', true, 'targets', '[]'::jsonb) || p_patch $$;
create function pa.save(p_patch jsonb default '{}', p_tenant uuid default pt.t('a')) returns jsonb language sql as $$
 select public.save_promotion_v1(p_tenant, pa.promo(p_patch), 'admin_ui') $$;
create function pa.code(p_code jsonb, p_tenant uuid default pt.t('a')) returns jsonb language sql as $$
 select public.save_coupon_code_v1(p_tenant, jsonb_build_object('id', null, 'maxUses', null, 'isActive', true) || p_code, 'admin_ui') $$;
-- The promotion with that id from an answer of get_promotions_v1.
create function pa.find(p_state jsonb, p_id uuid) returns jsonb language sql immutable as $$
 select value from jsonb_array_elements(p_state -> 'promotions') where value ->> 'id' = p_id::text $$;
create function pa.audits(p_action text) returns bigint language sql stable as $$
 select count(*) from public.tenant_admin_audit_events where action = p_action $$;
grant execute on all functions in schema pa to anon, authenticated;

-- PA-01 grants: the admin RPCs are for signed-in members (checked inside), never for anon; the snapshots are internal;
-- members still cannot write the tables directly.
do $$ declare f text; begin
  foreach f in array array['public.get_promotions_v1(uuid)', 'public.save_promotion_v1(uuid,jsonb,text)',
      'public.set_promotion_active_v1(uuid,uuid,boolean,text)', 'public.delete_promotion_v1(uuid,uuid,text)',
      'public.save_coupon_code_v1(uuid,jsonb,text)', 'public.delete_coupon_code_v1(uuid,uuid,text)',
      'public.list_promotion_redemptions_v1(uuid,uuid,integer,integer)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon may call ' || f;
    assert has_function_privilege('authenticated', f, 'execute'), 'members may not call ' || f;
    assert (select prosecdef from pg_proc where oid = f::regprocedure), 'not security definer: ' || f;
  end loop;
  foreach f in array array['public.promotion_snapshot(uuid)', 'public.coupon_code_snapshot(uuid)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'callable: ' || f;
  end loop;
  assert not has_table_privilege('authenticated', 'public.promotions', 'insert') and not has_table_privilege('authenticated', 'public.coupon_codes', 'update')
    and not has_table_privilege('authenticated', 'public.promotion_targets', 'delete'), 'members write the tables directly';
  raise notice 'PASS PA-01 the admin RPCs are for members only (checked inside), never anon; snapshots are internal; tables stay read-only';
end $$;

-- PA-02 roles: owners and admins of the tenant read and write; staff, kitchen, a customer and the owner of another
-- tenant are refused (42501); a bad source is refused.
select pt.as_user(pt.u('92')); set role authenticated;
do $$ declare v_who text; begin
  foreach v_who in array array['92', '93', '01', '94'] loop
    perform pt.as_user(pt.u(v_who));
    assert pa.try($q$select public.get_promotions_v1(pt.t('a'))$q$) like '42501:%', v_who || ' reads';
    assert pa.try($q$select pa.save()$q$) like '42501:%', v_who || ' saves';
    assert pa.try($q$select public.list_promotion_redemptions_v1(pt.t('a'))$q$) like '42501:%', v_who || ' lists uses';
  end loop;
  perform pt.as_user(null);
  assert pa.try($q$select pa.save()$q$) like '42501:%', 'guest saves';
  perform pt.as_user(pt.u('91'));
  assert pa.try($q$select public.save_promotion_v1(pt.t('a'), pa.promo(), 'shop')$q$) like '22023:%', 'bad source';
  assert (public.get_promotions_v1(pt.t('a')) ->> 'canEdit')::boolean, 'owner cannot edit';
end $$;
reset role;
do $$ begin raise notice 'PASS PA-02 owners and admins only; staff, kitchen, customers, guests and other tenants are refused'; end $$;

-- PA-03 create: every field is stored as sent, filters with products, categories, menus and exclusions; one audit row;
-- the price run applies it.
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; p jsonb; v_id uuid; begin
  v := pa.save(jsonb_build_object('name', '  Getränke 20 %  ', 'publicLabel', '20 % auf Getränke', 'percent', 20, 'minOrderCents', 500,
    'startsAt', date_trunc('second', now()) - interval '1 day', 'endsAt', date_trunc('second', now()) + interval '30 days', 'orderTypes', jsonb_build_array('delivery', 'pickup', 'pickup'),
    'audience', 'all', 'bundleRule', 'include', 'isCombinable', true, 'usageLimitTotal', 100, 'usageLimitPerCustomer', 2,
    'targets', jsonb_build_array(jsonb_build_object('categoryId', pt.c('03'), 'exclude', false),
      jsonb_build_object('productId', pt.p('20'), 'exclude', false), jsonb_build_object('productId', pt.p('04'), 'exclude', true))));
  v_id := pa.keep('getraenke', (v ->> 'savedId')::uuid);
  p := pa.find(v, v_id);
  assert p ->> 'name' = 'Getränke 20 %' and p ->> 'publicLabel' = '20 % auf Getränke' and p ->> 'trigger' = 'automatic'
    and p ->> 'type' = 'percent_off' and (p ->> 'percent')::numeric = 20 and (p ->> 'minOrderCents')::int = 500
    and (p ->> 'startsAt')::timestamptz = date_trunc('second', now()) - interval '1 day'
    and (p ->> 'endsAt')::timestamptz = date_trunc('second', now()) + interval '30 days'
    and p -> 'orderTypes' = '["pickup","delivery"]' and p ->> 'bundleRule' = 'include' and (p ->> 'isCombinable')::boolean
    and (p ->> 'usageLimitTotal')::int = 100 and (p ->> 'usageLimitPerCustomer')::int = 2 and (p ->> 'isActive')::boolean
    and jsonb_array_length(p -> 'targets') = 3 and (p ->> 'uses')::int = 0 and (p ->> 'deletable')::boolean and p -> 'codes' = '[]', 'stored ' || p::text;
  v := pa.save(jsonb_build_object('name', 'Willkommen', 'publicLabel', '5 € Willkommen', 'trigger', 'coupon', 'type', 'amount_off',
    'percent', null, 'amountCents', 500, 'audience', 'new_customers', 'newCustomerDays', 30, 'usageLimitPerCustomer', 1));
  perform pa.keep('willkommen', (v ->> 'savedId')::uuid);
  v := pa.save(jsonb_build_object('name', 'Gratis liefern', 'publicLabel', 'Gratis-Lieferung', 'type', 'free_delivery', 'percent', null,
    'minOrderCents', 2500, 'orderTypes', jsonb_build_array('delivery'), 'isActive', false));
  perform pa.keep('liefern', (v ->> 'savedId')::uuid);
  -- Saved in one transaction, so all three share created_at: newest first, ties by id.
  assert jsonb_array_length(v -> 'promotions') = 3 and (select array_agg(e ->> 'id' order by n) from jsonb_array_elements(v -> 'promotions') with ordinality x(e, n))
    = (select array_agg(e ->> 'id' order by (e ->> 'createdAt')::timestamptz desc, (e ->> 'id')::uuid) from jsonb_array_elements(v -> 'promotions') e), 'newest first';
end $$;
reset role;
do $$ declare q jsonb; begin
  assert pa.audits('promotion.created') = 3, 'audit rows: ' || pa.audits('promotion.created');
  assert (select actor_user_id = pt.u('91') and actor_role = 'owner' and source = 'admin_ui' and previous is null and next ->> 'name' = 'Getränke 20 %'
    from public.tenant_admin_audit_events where action = 'promotion.created' and target = pa.id('getraenke')::text), 'audit content';
  perform pt.as_user(null);
  -- Two Köfte, a Cola and an Ayran (19.50): 20 % of the Cola only (Ayran excluded, Köfte not a drink).
  q := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01', '{}', 2), pt.l('03'), pt.l('04')));
  assert pt.applied(q) = '{20 % auf Getränke}' and pt.line_discounts(q) = '{0,50,0}', 'quote ' || q::text;
  raise notice 'PASS PA-03 every field and filter is stored as sent, audited once, and the price run applies the promotion';
end $$;

-- PA-04 validation: payloads the table would refuse or that make no sense are refused with 'invalid promotion';
-- products and categories of another tenant are unknown.
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v_case text; v_bad text := ''; v_result text; begin
  foreach v_case in array array[
      '{"name": " "}', '{"publicLabel": ""}', '{"trigger": "referral"}', '{"type": "buy_x_get_y"}', '{"percent": 0}', '{"percent": 100.5}',
      '{"percent": 10.123}', '{"percent": null}', '{"amountCents": 100}', '{"type": "amount_off", "percent": null, "amountCents": 0}',
      '{"type": "amount_off", "percent": null, "amountCents": 1.5}', '{"type": "free_delivery"}',
      '{"type": "free_delivery", "percent": null, "orderTypes": ["pickup"]}',
      '{"type": "free_delivery", "percent": null, "targets": [{"categoryId": "b2000000-0000-4000-8002-000000000003", "exclude": false}]}',
      '{"minOrderCents": -1}', '{"minOrderCents": 1.5}', '{"startsAt": "2027-01-01T00:00:00Z", "endsAt": "2026-01-01T00:00:00Z"}',
      '{"startsAt": "morgen"}', '{"orderTypes": []}', '{"orderTypes": ["table"]}', '{"orderTypes": "pickup"}', '{"newCustomerDays": 30}',
      '{"audience": "new_customers", "newCustomerDays": 0}', '{"audience": "students"}', '{"bundleRule": "some"}', '{"isCombinable": "yes"}',
      '{"usageLimitTotal": 0}', '{"usageLimitPerCustomer": 10001}', '{"isActive": null}', '{"id": "keine-id"}', '{"extra": 1}',
      '{"targets": [{"productId": "b2000000-0000-4000-8001-000000000001", "categoryId": "b2000000-0000-4000-8002-000000000001", "exclude": false}]}',
      '{"targets": [{"exclude": false}]}', '{"targets": [{"productId": "b2000000-0000-4000-8001-000000000001"}]}',
      '{"targets": [{"productId": "b2000000-0000-4000-8001-000000000001", "exclude": false}, {"productId": "b2000000-0000-4000-8001-000000000001", "exclude": true}]}'] loop
    v_result := pa.try(format('select pa.save(%L::jsonb)', v_case));
    if v_result <> '22023:invalid promotion' then v_bad := v_bad || ' ' || v_case || ' => ' || v_result; end if;
  end loop;
  assert v_bad = '', 'accepted or wrong error:' || v_bad;
  assert pa.try($q$select public.save_promotion_v1(pt.t('a'), '[]', 'admin_ui')$q$) = '22023:invalid promotion', 'not an object';
  assert pa.try($q$select pa.save(jsonb_build_object('targets', jsonb_build_array(jsonb_build_object('productId', pt.p('51'), 'exclude', false))))$q$)
    = '22023:unknown product', 'product of B';
  assert pa.try($q$select pa.save(jsonb_build_object('targets', jsonb_build_array(jsonb_build_object('categoryId', pt.c('51'), 'exclude', false))))$q$)
    = '22023:unknown category', 'category of B';
  assert pa.try($q$select pa.save(jsonb_build_object('id', gen_random_uuid()))$q$) like 'P0002:%', 'unknown id';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.promotions where tenant_id = pt.t('a')) = 3, 'a refused save left a row';
  raise notice 'PASS PA-04 invalid payloads, foreign products and categories and unknown ids are refused; nothing is stored';
end $$;

-- PA-05 edit and switch: changes replace the filters, a save without a change writes no audit row, switching off and
-- on is audited and the price run follows it; a promotion of another tenant cannot be changed.
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; p jsonb; begin
  p := pa.find(public.get_promotions_v1(pt.t('a')), pa.id('getraenke'));
  v := public.save_promotion_v1(pt.t('a'), (p - 'createdAt' - 'updatedAt' - 'uses' - 'discountCents' - 'deletable' - 'codes')
    || jsonb_build_object('percent', 25, 'targets', jsonb_build_array(jsonb_build_object('productId', pt.p('03'), 'exclude', false))), 'admin_ui');
  p := pa.find(v, pa.id('getraenke'));
  assert (p ->> 'percent')::numeric = 25 and p -> 'targets' = jsonb_build_array(jsonb_build_object('productId', pt.p('03'), 'categoryId', null, 'exclude', false, 'role', 'qualifier')),
    'edited ' || p::text;
  -- The same again: nothing changes.
  v := public.save_promotion_v1(pt.t('a'), (p - 'createdAt' - 'updatedAt' - 'uses' - 'discountCents' - 'deletable' - 'codes'), 'admin_ui');
  assert pa.find(v, pa.id('getraenke')) ->> 'updatedAt' = p ->> 'updatedAt', 'a save without change touched the row';
  v := public.set_promotion_active_v1(pt.t('a'), pa.id('getraenke'), false, 'admin_ui');
  assert not (pa.find(v, pa.id('getraenke')) ->> 'isActive')::boolean, 'not switched off';
  v := public.set_promotion_active_v1(pt.t('a'), pa.id('getraenke'), false, 'admin_ui');
  perform pt.as_user(pt.u('94'));
  assert pa.try(format('select public.set_promotion_active_v1(pt.t(''b''), %L, true, ''admin_ui'')', pa.id('getraenke'))) like 'P0002:%', 'B switches A';
  assert pa.try(format('select public.delete_promotion_v1(pt.t(''b''), %L, ''admin_ui'')', pa.id('getraenke'))) like 'P0002:%', 'B deletes A';
  assert pa.try(format('select pa.save(jsonb_build_object(''id'', %L::text), pt.t(''b''))', pa.id('getraenke'))) like 'P0002:%', 'B edits A';
end $$;
reset role;
do $$ declare q jsonb; begin
  assert pa.audits('promotion.updated') = 2, 'updated audits: ' || pa.audits('promotion.updated');
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'promotion.updated'
    and previous ->> 'isActive' = 'true' and next ->> 'isActive' = 'false' and previous - 'isActive' = next - 'isActive'), 'switch audit';
  assert (select is_active from public.promotions where id = pa.id('getraenke')) = false, 'B changed A';
  perform pt.as_user(null);
  q := pt.quote(pt.t('a'), '{}', pt.cart());
  assert pt.applied(q) = '{}', 'switched-off promotion applied ' || q::text;
  raise notice 'PASS PA-05 edits replace the filters, unchanged saves and repeated switches write nothing, switching is audited and followed by the price run; other tenants cannot touch it';
end $$;

-- PA-06 coupon codes: normalised, unique per tenant (the same code in tenant B is fine), only for coupon promotions; a
-- coupon with codes stays a coupon; a switched-off code is unknown at the checkout.
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; v_code uuid; begin
  v := pa.code(jsonb_build_object('promotionId', pa.id('willkommen'), 'code', ' will kommen ', 'maxUses', 50));
  v_code := pa.keep('code', (v ->> 'savedId')::uuid);
  assert pa.find(v, pa.id('willkommen')) -> 'codes' -> 0 ->> 'code' = 'WILLKOMMEN'
    and (pa.find(v, pa.id('willkommen')) -> 'codes' -> 0 ->> 'maxUses')::int = 50, 'code ' || v::text;
  assert pa.try($q$select pa.code(jsonb_build_object('promotionId', pa.id('willkommen'), 'code', 'willkommen'))$q$) = '23505:coupon code taken', 'duplicate';
  assert pa.try($q$select pa.code(jsonb_build_object('promotionId', pa.id('getraenke'), 'code', 'AUTO'))$q$) = '22023:not a coupon promotion', 'automatic';
  assert pa.try($q$select pa.code(jsonb_build_object('promotionId', pa.id('willkommen'), 'code', 'AB'))$q$) = '22023:invalid coupon code', 'short';
  assert pa.try($q$select pa.code(jsonb_build_object('promotionId', pa.id('willkommen'), 'code', 'ÄPFEL'))$q$) = '22023:invalid coupon code', 'umlaut';
  assert pa.try($q$select pa.code(jsonb_build_object('promotionId', pa.id('willkommen'), 'code', 'GUT', 'maxUses', 0))$q$) = '22023:invalid coupon code', 'max 0';
  assert pa.try($q$select pa.code(jsonb_build_object('code', 'OHNE'))$q$) = '22023:invalid coupon code', 'no promotion';
  assert pa.try($q$select pa.code(jsonb_build_object('promotionId', gen_random_uuid(), 'code', 'IRGENDWO'))$q$) like 'P0002:%', 'unknown promotion';
  assert pa.try($q$select pa.code(jsonb_build_object('id', pa.id('code'), 'promotionId', pa.id('getraenke'), 'code', 'WILLKOMMEN'))$q$) like 'P0002:%', 'moved';
  assert pa.try(format('select pa.save(%L::jsonb)', (pa.find(public.get_promotions_v1(pt.t('a')), pa.id('willkommen'))
    - 'createdAt' - 'updatedAt' - 'uses' - 'discountCents' - 'deletable' - 'codes') || '{"trigger": "automatic"}')) = '22023:promotion has codes', 'coupon became automatic';
  perform pt.as_user(pt.u('94'));
  v := public.save_promotion_v1(pt.t('b'), pa.promo('{"trigger": "coupon", "name": "B", "publicLabel": "B"}'), 'admin_ui');
  v := pa.code(jsonb_build_object('promotionId', v ->> 'savedId', 'code', 'WILLKOMMEN'), pt.t('b'));
  assert jsonb_array_length(v -> 'promotions') = 1, 'B sees A';
  assert pa.try(format('select pa.code(jsonb_build_object(''promotionId'', %L::text, ''code'', ''FREMD''), pt.t(''b''))', pa.id('willkommen'))) like 'P0002:%', 'B adds to A';
  assert pa.try(format('select pa.code(jsonb_build_object(''id'', %L::text, ''code'', ''FREMD''), pt.t(''b''))', pa.id('code'))) like 'P0002:%', 'B edits A''s code';
  assert pa.try(format('select public.delete_coupon_code_v1(pt.t(''b''), %L, ''admin_ui'')', pa.id('code'))) like 'P0002:%', 'B deletes A''s code';
end $$;
reset role;
do $$ declare q jsonb; begin
  assert pa.audits('coupon_code.created') = 2, 'code audits';
  perform pt.as_user(pt.u('02'));
  q := pt.quote(pt.t('a'), '{"couponCode": "willkommen"}', pt.cart());
  assert q -> 'coupon' ->> 'applied' = 'true' and (q ->> 'totalCents')::int = 1250, 'code applies ' || q::text;
  perform pt.as_user(pt.u('91'));
  perform pa.code(jsonb_build_object('id', pa.id('code'), 'code', 'WILLKOMMEN', 'maxUses', 50, 'isActive', false));
  perform pt.as_user(pt.u('02'));
  assert pt.quote(pt.t('a'), '{"couponCode": "WILLKOMMEN"}', pt.cart()) -> 'coupon' ->> 'reason' = 'unknown', 'switched-off code applies';
  perform pt.as_user(pt.u('91'));
  perform pa.code(jsonb_build_object('id', pa.id('code'), 'code', 'WILLKOMMEN', 'maxUses', 50, 'isActive', true));
  assert pa.audits('coupon_code.updated') = 2, 'code switch audits';
  raise notice 'PASS PA-06 codes are normalised, unique per tenant, only for coupons, switchable and audited; a coupon with codes stays a coupon; tenants stay apart';
end $$;

-- PA-07 uses: an order with the code is one use with its order number; a cancelled order does not count; a used
-- promotion or code cannot be deleted and a used code keeps its text; unused ones can be deleted (audited).
do $$ declare v jsonb; begin
  perform pt.as_user(pt.u('02'));
  v := pt.place(pt.t('a'), pt.cart(), '{"couponCode": "WILLKOMMEN"}', 'neu@example.invalid', '0151 7777777');
  assert (v ->> 'totalCents')::int = 1250, 'order ' || v::text;
  perform pa.keep('order', (v ->> 'orderId')::uuid);
end $$;
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; p jsonb; u jsonb; begin
  p := pa.find(public.get_promotions_v1(pt.t('a')), pa.id('willkommen'));
  assert (p ->> 'uses')::int = 1 and (p ->> 'discountCents')::int = 500 and (p -> 'codes' -> 0 ->> 'uses')::int = 1
    and not (p ->> 'deletable')::boolean and not (p -> 'codes' -> 0 ->> 'deletable')::boolean, 'uses ' || p::text;
  u := public.list_promotion_redemptions_v1(pt.t('a'), pa.id('willkommen'));
  assert jsonb_array_length(u -> 'redemptions') = 1 and not (u ->> 'hasMore')::boolean, 'list ' || u::text;
  u := u -> 'redemptions' -> 0;
  assert u ->> 'orderId' = pa.id('order')::text and u ->> 'orderNumber' is not null and u ->> 'code' = 'WILLKOMMEN' and u ->> 'source' = 'coupon'
    and (u ->> 'discountCents')::int = 500 and (u ->> 'orderTotalCents')::int = 1250 and (u ->> 'counts')::boolean and not u ? 'customerName', 'row ' || u::text;
  assert jsonb_array_length(public.list_promotion_redemptions_v1(pt.t('a'), pa.id('getraenke')) -> 'redemptions') = 0, 'other promotion';
  assert pa.try($q$select public.list_promotion_redemptions_v1(pt.t('a'), null, 0)$q$) like '22023:%', 'limit 0';
  assert pa.try(format('select public.delete_promotion_v1(pt.t(''a''), %L, ''admin_ui'')', pa.id('willkommen'))) = '23503:promotion in use', 'deleted used promotion';
  assert pa.try(format('select public.delete_coupon_code_v1(pt.t(''a''), %L, ''admin_ui'')', pa.id('code'))) = '23503:coupon code in use', 'deleted used code';
  assert pa.try(format('select pa.code(jsonb_build_object(''id'', %L::text, ''code'', ''ANDERS''))', pa.id('code'))) = '23503:coupon code in use', 'renamed used code';
  v := pa.code(jsonb_build_object('id', pa.id('code'), 'code', 'WILLKOMMEN', 'maxUses', null, 'isActive', true));
  assert pa.find(v, pa.id('willkommen')) -> 'codes' -> 0 -> 'maxUses' = 'null', 'limit of a used code not changed';
  perform pt.as_user(pt.u('94'));
  assert jsonb_array_length(public.list_promotion_redemptions_v1(pt.t('b'), pa.id('willkommen')) -> 'redemptions') = 0, 'B sees A''s uses';
end $$;
reset role;
update public.orders set status = 'cancelled' where id = pa.id('order');
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; p jsonb; v_extra uuid; begin
  p := pa.find(public.get_promotions_v1(pt.t('a')), pa.id('willkommen'));
  assert (p ->> 'uses')::int = 0, 'cancelled order counts';
  assert not (p ->> 'deletable')::boolean and not (p -> 'codes' -> 0 ->> 'deletable')::boolean, 'cancelled order made deletable ' || p::text;
  assert not (public.list_promotion_redemptions_v1(pt.t('a')) -> 'redemptions' -> 0 ->> 'counts')::boolean, 'cancelled row counts';
  v := pa.code(jsonb_build_object('promotionId', pa.id('willkommen'), 'code', 'TIPPFEHLER'));
  v_extra := (v ->> 'savedId')::uuid;
  assert (pa.find(v, pa.id('willkommen')) -> 'codes' -> 1 ->> 'deletable')::boolean, 'unused code not deletable ' || v::text;
  v := public.delete_coupon_code_v1(pt.t('a'), v_extra, 'admin_ui');
  assert jsonb_array_length(pa.find(v, pa.id('willkommen')) -> 'codes') = 1, 'unused code not deleted';
  v := public.delete_promotion_v1(pt.t('a'), pa.id('liefern'), 'admin_ui');
  assert pa.find(v, pa.id('liefern')) is null, 'unused promotion not deleted';
end $$;
reset role;
do $$ begin
  assert pa.audits('promotion.deleted') = 1 and pa.audits('coupon_code.deleted') = 1, 'delete audits';
  assert (select previous ->> 'name' from public.tenant_admin_audit_events where action = 'promotion.deleted') = 'Gratis liefern', 'delete audit content';
  assert (select count(*) from public.promotion_redemptions where order_id = pa.id('order')) = 1, 'the order lost its redemption';
  raise notice 'PASS PA-07 uses and the usage list count like the limits; used promotions and codes stay and keep their text; unused ones are deleted and audited';
end $$;

-- PA-09 the reward types (202610241301): buy_x_get_y with buy, get, percent, repeatable and qualifier / reward targets
-- is stored, returned, audited and priced; a free_product keeps its reward targets when saved again as it came back;
-- values and roles the table or the types refuse are refused.
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; p jsonb; q jsonb; v_id uuid; v_free uuid; v_case text; v_bad text := ''; v_result text; begin
  v := pa.save(jsonb_build_object('name', 'Pide + Cola', 'publicLabel', 'Pide kaufen, Cola gratis', 'type', 'buy_x_get_y', 'percent', null,
    'buyQuantity', 1, 'getQuantity', 1, 'rewardPercent', 100, 'repeatable', false,
    'targets', jsonb_build_array(jsonb_build_object('productId', pt.p('02'), 'exclude', false, 'role', 'qualifier'),
      jsonb_build_object('productId', pt.p('03'), 'exclude', false, 'role', 'reward'))));
  v_id := (v ->> 'savedId')::uuid; p := pa.find(v, v_id);
  assert p ->> 'type' = 'buy_x_get_y' and (p ->> 'buyQuantity')::int = 1 and (p ->> 'getQuantity')::int = 1
    and (p ->> 'rewardPercent')::numeric = 100 and not (p ->> 'repeatable')::boolean and p -> 'percent' = 'null'::jsonb
    and p -> 'targets' = jsonb_build_array(jsonb_build_object('productId', pt.p('02'), 'categoryId', null, 'exclude', false, 'role', 'qualifier'),
      jsonb_build_object('productId', pt.p('03'), 'categoryId', null, 'exclude', false, 'role', 'reward')), 'stored ' || p::text;
  assert (select next -> 'targets' -> 1 ->> 'role' from public.tenant_admin_audit_events where action = 'promotion.created' and target = v_id::text) = 'reward', 'audit';
  q := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('02'), pt.l('03')));
  assert (q ->> 'discountCents')::int = 250 and pt.line_discounts(q) = '{0,250}', 'priced ' || q::text;
  v := public.set_promotion_active_v1(pt.t('a'), v_id, false, 'admin_ui');
  v := pa.save(jsonb_build_object('name', 'Getränk gratis', 'publicLabel', 'ab 25 € Getränk nach Wahl', 'type', 'free_product', 'percent', null,
    'minOrderCents', 2500, 'getQuantity', 1, 'rewardPercent', 100,
    'targets', jsonb_build_array(jsonb_build_object('categoryId', pt.c('03'), 'exclude', false, 'role', 'reward'))));
  v_free := (v ->> 'savedId')::uuid; p := pa.find(v, v_free);
  v := public.save_promotion_v1(pt.t('a'), (p - 'id' - 'createdAt' - 'updatedAt' - 'uses' - 'discountCents' - 'deletable' - 'codes')
    || jsonb_build_object('id', v_free, 'publicLabel', 'Ab 25 € ein Getränk gratis'), 'admin_ui');
  assert pa.find(v, v_free) -> 'targets' = jsonb_build_array(jsonb_build_object('productId', null, 'categoryId', pt.c('03'), 'exclude', false, 'role', 'reward'))
    and pa.find(v, v_free) ->> 'publicLabel' = 'Ab 25 € ein Getränk gratis', 'saved again ' || pa.find(v, v_free)::text;
  foreach v_case in array array[
      '{"type": "buy_x_get_y", "percent": null, "getQuantity": 1, "rewardPercent": 100}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "rewardPercent": 100}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "getQuantity": 1}',
      '{"type": "buy_x_get_y", "percent": 10, "buyQuantity": 1, "getQuantity": 1, "rewardPercent": 100}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 100, "getQuantity": 1, "rewardPercent": 100}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "getQuantity": 1.5, "rewardPercent": 100}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "getQuantity": 1, "rewardPercent": 0}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "getQuantity": 1, "rewardPercent": 100.5}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "getQuantity": 1, "rewardPercent": 100, "repeatable": "yes"}',
      '{"type": "free_product", "percent": null, "buyQuantity": 1, "getQuantity": 1, "rewardPercent": 100}',
      '{"type": "free_product", "percent": null, "getQuantity": 1, "rewardPercent": 100, "repeatable": true}',
      '{"getQuantity": 1}', '{"rewardPercent": 50}', '{"repeatable": true}',
      '{"targets": [{"productId": "b2000000-0000-4000-8001-000000000003", "exclude": false, "role": "reward"}]}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "getQuantity": 1, "rewardPercent": 100, "targets": [{"productId": "b2000000-0000-4000-8001-000000000003", "exclude": false, "role": "trigger"}]}',
      '{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "getQuantity": 1, "rewardPercent": 100, "targets": [{"productId": "b2000000-0000-4000-8001-000000000003", "exclude": false, "role": "reward"}, {"productId": "b2000000-0000-4000-8001-000000000003", "exclude": true, "role": "reward"}]}'] loop
    v_result := pa.try(format('select pa.save(%L::jsonb)', v_case));
    if v_result <> '22023:invalid promotion' then v_bad := v_bad || ' ' || v_case || ' => ' || v_result; end if;
  end loop;
  assert v_bad = '', v_bad;
  assert pa.try($q$select pa.save('{"type": "buy_x_get_y", "percent": null, "buyQuantity": 1, "getQuantity": 1, "rewardPercent": 100, "targets": [{"productId": "b2000000-0000-4000-8001-000000000003", "exclude": false, "role": "qualifier"}, {"productId": "b2000000-0000-4000-8001-000000000003", "exclude": false, "role": "reward"}]}'::jsonb)$q$) = 'OK',
    'the same product as qualifier and reward';
  raise notice 'PASS PA-09 buy_x_get_y and free_product: values and roles stored, returned, audited and priced; saved again they keep their reward targets; invalid values and roles refused';
end $$;
reset role;

-- PA-10 "nur mit Kundenkonto" (202611261001): requiresAccount is off for a new coupon, saved, returned and audited when
-- switched; absent or null keeps it (older clients reset nothing); refused for an automatic promotion and as a
-- non-boolean; switching a coupon to automatic clears it. The promotions are deleted again (PA-08 counts them).
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; v_id uuid; v_new uuid; v_coupon jsonb := '{"name": "Konto 20", "publicLabel": "20 % mit Konto", "trigger": "coupon", "usageLimitPerCustomer": 1}'; begin
  v := pa.save(v_coupon);
  v_id := pa.keep('konto', (v ->> 'savedId')::uuid);
  assert pa.find(v, v_id) -> 'requiresAccount' = 'false'::jsonb, 'a new coupon requires no account ' || pa.find(v, v_id)::text;
  v := pa.save(v_coupon || jsonb_build_object('id', v_id, 'requiresAccount', true));
  assert pa.find(v, v_id) -> 'requiresAccount' = 'true'::jsonb, 'switched on ' || pa.find(v, v_id)::text;
  v := pa.save(v_coupon || jsonb_build_object('id', v_id, 'name', 'Konto 20 %'));
  assert pa.find(v, v_id) -> 'requiresAccount' = 'true'::jsonb, 'absent keeps it';
  v := pa.save(v_coupon || jsonb_build_object('id', v_id, 'requiresAccount', null));
  assert pa.find(v, v_id) -> 'requiresAccount' = 'true'::jsonb, 'null keeps it';
  assert pa.try($q$select pa.save('{"requiresAccount": true}')$q$) = '22023:invalid promotion', 'automatic promotion with requiresAccount';
  assert pa.try($q$select pa.save('{"trigger": "coupon", "requiresAccount": "ja"}')$q$) = '22023:invalid promotion', 'not a boolean';
  v := pa.save(v_coupon || '{"requiresAccount": true}'::jsonb);
  v_new := pa.keep('konto-neu', (v ->> 'savedId')::uuid);
  assert pa.find(v, v_new) -> 'requiresAccount' = 'true'::jsonb, 'a new coupon saved with it on';
  v := pa.save(v_coupon || jsonb_build_object('id', v_new, 'trigger', 'automatic'));
  assert pa.find(v, v_new) -> 'requiresAccount' = 'false'::jsonb, 'switched to automatic: cleared';
  v := pa.save(v_coupon || jsonb_build_object('id', v_new, 'requiresAccount', false));
  assert pa.find(v, v_new) -> 'requiresAccount' = 'false'::jsonb, 'back to a coupon: still off';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.tenant_admin_audit_events where action = 'promotion.updated' and target = pa.id('konto')::text
    and previous ->> 'requiresAccount' = 'false' and next ->> 'requiresAccount' = 'true') = 1, 'switching it on is audited once';
  assert (select requires_account from public.promotions where id = pa.id('konto')), 'stored';
end $$;
select pt.as_user(pt.u('91')); set role authenticated;
do $$ begin
  perform public.delete_promotion_v1(pt.t('a'), pa.id('konto'), 'admin_ui');
  perform public.delete_promotion_v1(pt.t('a'), pa.id('konto-neu'), 'admin_ui');
  raise notice 'PASS PA-10 nur mit Kundenkonto: off for a new coupon; saved, returned and audited; absent or null keeps it; refused for automatic promotions and as a non-boolean; cleared when a coupon becomes automatic';
end $$;
reset role;

-- PA-08 limits per tenant and an inactive tenant: at most 200 promotions; an inactive tenant reads but cannot edit.
do $$ begin
  insert into public.promotions(tenant_id, name, public_label, trigger, type, percent)
  select pt.t('a'), 'Füller ' || n, 'Füller', 'automatic', 'percent_off', 1 from generate_series(1, 198) n;
end $$;
select pt.as_user(pt.u('91')); set role authenticated;
do $$ begin
  assert pa.try($q$select pa.save()$q$) = '23514:too many promotions', 'limit';
end $$;
reset role;
update public.tenants set is_active = false where id = pt.t('a');
select pt.as_user(pt.u('91')); set role authenticated;
do $$ begin
  assert not (public.get_promotions_v1(pt.t('a')) ->> 'canEdit')::boolean, 'inactive tenant can edit';
  assert pa.try(format('select public.set_promotion_active_v1(pt.t(''a''), %L, true, ''admin_ui'')', pa.id('getraenke'))) like '42501:%', 'inactive tenant switches';
end $$;
reset role;
update public.tenants set is_active = true where id = pt.t('a');
do $$ begin raise notice 'PASS PA-08 at most 200 promotions per tenant; an inactive tenant reads but cannot edit'; end $$;
