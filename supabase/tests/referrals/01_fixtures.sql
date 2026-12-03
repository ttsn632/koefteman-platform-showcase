-- Referral fixtures on top of ../promotions/01_fixtures.sql (tenant A and B, U1 to U4, owner 91, staff 92, kitchen 93,
-- owner 94 of B). Synthetic data only. The invitees sign up in the shop: an auth user whose customer row the claim
-- creates (ensure_customer_account, name and phone from the sign-up data).
--   U51 B (the friend of A = U1), U52 an alias of U1's e-mail, U53 U1's phone in another notation, U54 on U1's device,
--   U55 to U59 more friends for minimum, cancellation, brake and approval, U60 a friend of U2 on U2's connection,
--   U61 a friend of U2 delivering to U2's address, U62 a friend with the optional invitee reward, U63 a friend of U2
--   ordering with U2's phone, U64 a friend ordering with the alias of an earlier guest's e-mail, U65 the alias of an
--   earlier guest's gmail address.
-- Reward templates of A: "Gratis Köfte" (coupon, 7.50 off, the referrer's reward) and "Willkommen" (coupon, 3.00 off,
-- the optional invitee reward); "Herbst" is automatic (not allowed as a reward); B has its own coupon.
\set ON_ERROR_STOP on
insert into auth.users(id,email,raw_user_meta_data,created_at)
select pt.u(n), e, jsonb_build_object('name', 'Freund ' || n, 'phone', ph), now() from (values
 ('51','b@example.invalid','0151 2000051'), ('52','U1+freunde@Example.invalid','0151 2000052'), ('53','u53@example.invalid','+49 151 1000001'),
 ('54','u54@example.invalid','0151 2000054'), ('55','u55@example.invalid','0151 2000055'), ('56','u56@example.invalid','0151 2000056'),
 ('57','u57@example.invalid','0151 2000057'), ('58','u58@example.invalid','0151 2000058'), ('59','u59@example.invalid','0151 2000059'),
 ('60','u60@example.invalid','0151 2000060'), ('61','u61@example.invalid','0151 2000061'), ('62','u62@example.invalid','0151 2000062'),
 ('63','u63@example.invalid','0151 2000063'), ('64','u64@example.invalid','0151 2000064'), ('65','johndoe+1@gmail.com','0151 2000065')) x(n, e, ph);
-- U2 lives at Strasse 1, 10115 (the delivery address pt.place uses is "Straße 1").
insert into public.customer_addresses(tenant_id,customer_id,label,address_line1,postal_code,city) values
 (pt.t('a'),pt.cu('02'),'Zuhause','Strasse 1','10115','Berlin');

create schema rf;
grant usage on schema rf to anon, authenticated, service_role;
create table rf.ids(k text primary key, v uuid);
grant select, insert, update on rf.ids to anon, authenticated;
create function rf.id(p_k text) returns uuid language sql stable as $$ select v from rf.ids where k = p_k $$;
create function rf.keep(p_k text, p_v uuid) returns uuid language sql as $$
 insert into rf.ids values (p_k, p_v) on conflict (k) do update set v = excluded.v returning v $$;
-- 'OK' or '<sqlstate>:<message>' of a statement, run as the current role.
create function rf.try(p_sql text) returns text language plpgsql as $$
declare v_state text; v_message text; begin
 execute p_sql; return 'OK';
exception when others then
 get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
 return v_state || ':' || v_message;
end $$;
-- The client connection PostgREST would pass on (null: no API request).
create function rf.connection(p_ip text) returns void language sql as $$
 select set_config('request.headers', case when p_ip is null then '' else json_build_object('cf-connecting-ip', p_ip)::text end, false) $$;
-- claim_referral_v1 for that shop account.
create function rf.claim(p_user text, p_code text, p_device text default null, p_tenant uuid default pt.t('a')) returns jsonb language plpgsql as $$
begin perform pt.as_user(pt.u(p_user)); return public.claim_referral_v1(p_tenant, p_code, p_device); end $$;
create function rf.my(p_user text, p_device text default null) returns jsonb language plpgsql as $$
begin perform pt.as_user(pt.u(p_user)); return public.get_my_referral_v1(pt.t('a'), p_device); end $$;
create function rf.code(p_user text) returns text language sql stable as $$
 select c.code from public.referral_codes c join public.customers cu on cu.id = c.customer_id where cu.tenant_id = pt.t('a') and cu.auth_user_id = pt.u(p_user) $$;
create function rf.customer(p_user text) returns uuid language sql stable as $$
 select id from public.customers where tenant_id = pt.t('a') and auth_user_id = pt.u(p_user) $$;
-- The account's phone as the checkout form has it: the customer row, else the sign-up data.
create function rf.phone(p_user text) returns text language sql stable as $$
 select coalesce(nullif((select phone from public.customers where tenant_id = pt.t('a') and auth_user_id = pt.u(p_user)), ''),
   (select raw_user_meta_data ->> 'phone' from auth.users where id = pt.u(p_user))) $$;
-- An order of that shop account like the shop places it; returns the order id (raises on refusal).
create function rf.order(p_user text, p_items jsonb default pt.cart(), p_context jsonb default '{}', p_type text default 'pickup') returns uuid
language plpgsql as $$ declare v jsonb; begin
 perform pt.as_user(pt.u(p_user));
 v := pt.place(pt.t('a'), p_items, p_context, (select email from auth.users where id = pt.u(p_user)),
   rf.phone(p_user), 'cash', p_type);
 if not v ? 'orderId' then raise exception 'order refused: %', v; end if;
 return (v ->> 'orderId')::uuid;
end $$;
create function rf.try_order(p_user text, p_items jsonb default pt.cart(), p_context jsonb default '{}') returns text language plpgsql as $$
begin
 perform pt.as_user(pt.u(p_user));
 return pt.try_place(pt.t('a'), p_items, p_context, (select email from auth.users where id = pt.u(p_user)),
   rf.phone(p_user));
end $$;
create function rf.refusal(p_user text, p_code_user text) returns text language sql stable as $$
  select f.reason from public.referral_claim_refusals f join public.referral_codes c on c.id = f.referral_code_id
  where f.invitee_customer_id = rf.customer(p_user) and c.customer_id = pt.cu(p_code_user) $$;
create function rf.referral(p_user text) returns public.referrals language sql stable as $$
 select * from public.referrals where invitee_customer_id = rf.customer(p_user) $$;
-- The statuses of the grants of the invitee's referral (one transaction has one now(): sorted, the active one last).
create function rf.grants(p_user text, p_recipient text default 'referrer') returns text[] language sql stable as $$
 select coalesce(array_agg(g.status order by g.status = 'active', g.status), '{}') from public.referral_reward_grants g
 where g.referral_id = (rf.referral(p_user)).id and g.recipient = p_recipient $$;
create function rf.active_code(p_user text, p_recipient text default 'referrer') returns text language sql stable as $$
 select c.code from public.referral_reward_grants g join public.coupon_codes c on c.id = g.coupon_code_id
 where g.referral_id = (rf.referral(p_user)).id and g.recipient = p_recipient and g.status = 'active' $$;
create function rf.settings(p_patch jsonb default '{}') returns jsonb language plpgsql as $$
begin
 perform pt.as_user(pt.u('91'));
 return public.save_referral_settings_v1(pt.t('a'), jsonb_build_object('isEnabled', true, 'minOrderCents', 1500,
   'referrerPromotionId', rf.id('reward'), 'inviteePromotionId', null, 'maxRewardsPerPeriod', 5, 'rewardPeriodDays', 30,
   'requiresApproval', false) || p_patch, 'admin_ui');
end $$;
grant execute on all functions in schema rf to anon, authenticated, service_role;

select rf.keep('reward', pt.promo(pt.t('a'), 'Gratis Köfte', 'coupon', 'amount_off', 750));
select rf.keep('welcome', pt.promo(pt.t('a'), 'Willkommen', 'coupon', 'amount_off', 300));
select rf.keep('auto', pt.promo(pt.t('a'), 'Herbst', 'automatic', 'percent_off', 10, '{"is_active": false}'));
select rf.keep('reward_b', pt.promo(pt.t('b'), 'B Gratis', 'coupon', 'amount_off', 250));
