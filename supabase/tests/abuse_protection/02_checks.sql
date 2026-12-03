-- Abuse protection sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- A-01 grants: the limiter tables and helpers are closed; the Worker RPC and the expiry are service role only;
-- the settings RPCs are for signed-in members; the diagnostics RPC is public.
do $$ begin
 assert not has_table_privilege('anon','public.rate_limit_rules','select') and not has_table_privilege('authenticated','public.rate_limit_rules','select'),'rules readable';
 assert not has_table_privilege('anon','public.rate_limit_counters','select') and not has_table_privilege('authenticated','public.rate_limit_counters','select'),'counters readable';
 assert not has_table_privilege('authenticated','public.rate_limit_denials','select'),'denials readable';
 assert not has_table_privilege('authenticated','public.rate_limit_secret','select') and not has_table_privilege('anon','public.rate_limit_secret','select'),'secret readable';
 assert not has_function_privilege('anon','public.rate_limit_hit(uuid,text,text,text)','execute')
  and not has_function_privilege('authenticated','public.rate_limit_hit(uuid,text,text,text)','execute'),'limiter callable';
 assert has_function_privilege('service_role','public.consume_rate_limit_v1(text,text,uuid)','execute')
  and not has_function_privilege('anon','public.consume_rate_limit_v1(text,text,uuid)','execute')
  and not has_function_privilege('authenticated','public.consume_rate_limit_v1(text,text,uuid)','execute'),'Worker limiter grants';
 assert has_function_privilege('service_role','public.expire_unpaid_online_orders_v1(integer,integer)','execute')
  and not has_function_privilege('anon','public.expire_unpaid_online_orders_v1(integer,integer)','execute')
  and not has_function_privilege('authenticated','public.expire_unpaid_online_orders_v1(integer,integer)','execute'),'expiry grants';
 assert has_function_privilege('authenticated','public.get_abuse_protection_v1(uuid)','execute')
  and not has_function_privilege('anon','public.get_abuse_protection_v1(uuid)','execute')
  and has_function_privilege('authenticated','public.set_abuse_protection_v1(uuid,jsonb,text)','execute')
  and not has_function_privilege('anon','public.set_abuse_protection_v1(uuid,jsonb,text)','execute'),'settings grants';
 assert has_function_privilege('anon','public.rate_limit_diagnostics_v1()','execute'),'diagnostics grant';
 assert has_function_privilege('anon','public.create_public_order_secure_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)','execute'),'order RPC grant';
 raise notice 'PASS A-01 grants: limiter state closed, Worker limiter and expiry service role only, settings for members';
end $$;

-- A-02 a direct database session (no PostgREST request) is never limited: 30 orders with one address go through.
select ap.no_api();
set role anon;
do $$ begin
 for i in 1..30 loop perform ap.order('ab500000-0000-4000-8000-00000000000a','direct@example.invalid'); end loop;
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.orders where customer_email='direct@example.invalid')=30,'direct orders';
 assert not exists(select 1 from public.rate_limit_counters),'direct session counted';
 raise notice 'PASS A-02 direct database sessions are not limited (30 orders, no counter)';
end $$;

-- A-03 API requests: the 16th order from one client address in ten minutes is refused with 429 and the wait and
-- creates no order. The e-mail address is not counted: one address orders 15 times from one client, and the same
-- address still orders from another client after the first one was refused (nobody can lock a customer out).
select ap.api('198.51.100.10');
set role anon;
do $$ declare v jsonb; begin
 for i in 1..15 loop
  v := ap.order('ab500000-0000-4000-8000-00000000000a', case when i%2=0 then ' Repeat@Example.invalid ' else 'repeat@example.invalid' end);
  assert v ? 'orderId','order '||i||' refused: '||v::text;
 end loop;
 v := ap.order('ab500000-0000-4000-8000-00000000000a','someone.else@example.invalid');
 assert v->>'code'='rate_limited' and v->>'hint'='rate_limited' and not v ? 'orderId','16th order not refused: '||v::text;
 assert (v->>'retryAfterSeconds')::int between 1 and 600,'retry after '||v::text;
 assert current_setting('response.status')='429','status '||current_setting('response.status');
 assert current_setting('response.headers')::jsonb->0->>'Retry-After'=v->>'retryAfterSeconds','retry-after header '||current_setting('response.headers');
end $$;
reset role;
select ap.api('198.51.100.11');
set role anon;
do $$ declare v jsonb; begin
 v := ap.order('ab500000-0000-4000-8000-00000000000a','REPEAT@example.invalid');
 assert v ? 'orderId','same e-mail refused from another client: '||v::text;
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.orders where lower(btrim(customer_email))='repeat@example.invalid')=16,'repeat orders';
 assert not exists(select 1 from public.orders where customer_email='someone.else@example.invalid'),'refused order was created';
 raise notice 'PASS A-03 the 16th order per client in 10 min gets 429 with Retry-After and creates nothing; e-mail addresses are not limited';
end $$;

-- A-04 fifteen orders per client address in ten minutes for one restaurant; the next one is refused. Another
-- address, the other restaurant, and another IPv6 /64 are counted separately; the same /64 shares the count.
select ap.elapse();
select ap.api('203.0.113.7');
set role anon;
do $$ declare v jsonb; begin
 for i in 1..15 loop
  v := ap.order('ab500000-0000-4000-8000-00000000000a','ip'||i||'@example.invalid');
  assert v ? 'orderId','order '||i||' refused: '||v::text;
 end loop;
 v := ap.order('ab500000-0000-4000-8000-00000000000a','ip16@example.invalid');
 assert v->>'code'='rate_limited','16th order from one address not refused: '||v::text;
 v := ap.order('ab500000-0000-4000-8000-00000000000b','ip16@example.invalid');
 assert v ? 'orderId','other restaurant refused: '||v::text;
end $$;
reset role;
select ap.api('203.0.113.8');
set role anon;
do $$ begin assert ap.order('ab500000-0000-4000-8000-00000000000a','ip17@example.invalid') ? 'orderId','other address refused'; end $$;
reset role;
select ap.api('2001:db8:1:2::1');
set role anon;
do $$ begin for i in 1..15 loop perform ap.order('ab500000-0000-4000-8000-00000000000a','v6-'||i||'@example.invalid'); end loop; end $$;
reset role;
select ap.api('2001:db8:1:2:ffff::9');
set role anon;
do $$ begin assert ap.order('ab500000-0000-4000-8000-00000000000a','v6-16@example.invalid')->>'code'='rate_limited','same /64 not shared'; end $$;
reset role;
select ap.api('2001:db8:1:3::1');
set role anon;
do $$ begin
 assert ap.order('ab500000-0000-4000-8000-00000000000a','v6-17@example.invalid') ? 'orderId','other /64 refused';
 raise notice 'PASS A-04 15 orders per client address in 10 min per restaurant; other addresses, restaurants and /64s are separate';
end $$;
reset role;

-- A-05 without cf-connecting-ip the order limit is skipped (fails open); x-forwarded-for is never trusted.
select ap.elapse();
select ap.api(null, '{"x-forwarded-for":"192.0.2.1"}');
set role anon;
do $$ declare v jsonb; begin
 for i in 1..20 loop
  v := ap.order('ab500000-0000-4000-8000-00000000000a','noip@example.invalid');
  assert v ? 'orderId','order without client address refused: '||v::text;
 end loop;
 raise notice 'PASS A-05 without cf-connecting-ip the order limit is skipped, x-forwarded-for is ignored';
end $$;
reset role;

-- A-06 the daily window: 60 orders per client address and day, even when the 10-minute windows have elapsed.
select ap.elapse();
select ap.api('198.51.100.60');
set role anon;
do $$ begin for i in 1..15 loop perform ap.order('ab500000-0000-4000-8000-00000000000a','day'||i||'@example.invalid'); end loop; end $$;
reset role;
-- Drop only the 10-minute windows of this address: three more rounds of 15 reach the daily 60.
create temp table ap_day as select bucket from public.rate_limit_counters where expires_at - window_start = interval '1 day';
do $$ declare v jsonb; begin
 for round in 1..3 loop
  delete from public.rate_limit_counters where bucket not in (select bucket from ap_day);
  set local role anon;
  for i in 1..15 loop
   v := ap.order('ab500000-0000-4000-8000-00000000000a','day'||round||'-'||i||'@example.invalid');
   assert v ? 'orderId','round '||round||' order '||i||' refused: '||v::text;
  end loop;
  reset role;
 end loop;
 delete from public.rate_limit_counters where bucket not in (select bucket from ap_day);
 set local role anon;
 v := ap.order('ab500000-0000-4000-8000-00000000000a','day-61@example.invalid');
 assert v->>'code'='rate_limited','61st order of the day: '||v::text;
 reset role;
 raise notice 'PASS A-06 60 orders per client address and day; the 61st is refused although the 10-minute windows are fresh';
end $$;

-- A-07 nothing personal is stored: counters keep a 32-byte HMAC, denials keep tenant, action, subject and hour only;
-- orders are counted per client address only.
do $$ begin
 assert (select bool_and(length(bucket)=32) from public.rate_limit_counters),'bucket is not an HMAC';
 assert not exists(select 1 from public.rate_limit_counters c where position('203.0.113.7' in encode(c.bucket,'escape'))>0),'plain value in a bucket';
 assert (select array_agg(column_name::text order by column_name) from information_schema.columns
   where table_schema='public' and table_name='rate_limit_denials')='{action,denied,hour,subject,tenant_id}','denial columns';
 assert not exists(select 1 from public.rate_limit_denials where subject<>'ip'),'denial for another subject';
 assert (select sum(denied) from public.rate_limit_denials where tenant_id='ab500000-0000-4000-8000-00000000000a' and action='order_create' and subject='ip')=4,
  'ip denials '||(select sum(denied) from public.rate_limit_denials where subject='ip');
 raise notice 'PASS A-07 counters hold only an HMAC; denials are counted per tenant, action, subject and hour';
end $$;

-- A-08 diagnostics tell whether a request carries a usable client address, never the address itself.
select ap.api('198.51.100.99');
set role anon;
do $$ begin
 assert public.rate_limit_diagnostics_v1()='{"apiRequest":true,"clientAddressSeen":true}'::jsonb,'with address';
end $$;
reset role;
select ap.api('not-an-address');
set role anon;
do $$ begin assert public.rate_limit_diagnostics_v1()='{"apiRequest":true,"clientAddressSeen":false}'::jsonb,'invalid address'; end $$;
reset role;
select ap.no_api();
do $$ begin
 assert public.rate_limit_diagnostics_v1()='{"apiRequest":false,"clientAddressSeen":false}'::jsonb,'direct session';
 raise notice 'PASS A-08 diagnostics report only booleans';
end $$;

-- A-09 the Workers' limiter: invitation accept 10 per address in 10 minutes, preview 30, checkout start 30;
-- counted platform-wide per action; an unknown action is refused, an unusable address is not counted.
set role service_role;
do $$ declare v jsonb; begin
 for i in 1..10 loop
  v := public.consume_rate_limit_v1('invitation_accept','192.0.2.44');
  assert (v->>'allowed')::boolean and (v->>'retryAfterSeconds')::int=0,'accept '||i||': '||v::text;
 end loop;
 v := public.consume_rate_limit_v1('invitation_accept','192.0.2.44');
 assert not (v->>'allowed')::boolean and (v->>'retryAfterSeconds')::int between 1 and 600,'11th accept '||v::text;
 assert (public.consume_rate_limit_v1('invitation_preview','192.0.2.44')->>'allowed')::boolean,'preview shares the accept count';
 for i in 1..29 loop perform public.consume_rate_limit_v1('checkout_start','192.0.2.45','ab500000-0000-4000-8000-00000000000a'); end loop;
 assert (public.consume_rate_limit_v1('checkout_start','192.0.2.45','ab500000-0000-4000-8000-00000000000b')->>'allowed')::boolean,'30th checkout start';
 assert not (public.consume_rate_limit_v1('checkout_start','192.0.2.45','ab500000-0000-4000-8000-00000000000a')->>'allowed')::boolean,'31st checkout start, other tenant id';
 for i in 1..40 loop assert (public.consume_rate_limit_v1('invitation_accept','garbage')->>'allowed')::boolean,'unusable address counted'; end loop;
 begin perform public.consume_rate_limit_v1('order_create','192.0.2.44'); assert false,'order_create accepted';
 exception when sqlstate '22023' then null; end;
end $$;
reset role;
do $$ begin
 assert (select sum(denied) from public.rate_limit_denials where tenant_id is null and action='invitation_accept')=1,'accept denial';
 raise notice 'PASS A-09 Worker limiter: accept 10, checkout start 30 per address and 10 min, platform-wide; unknown actions refused';
end $$;

-- A-09b address autocomplete (202610192201): address_lookup 120 per address in 10 minutes and 600 per day,
-- platform-wide, counted apart from the checkout start; no tenant rule can be set for it.
set role service_role;
do $$ declare v jsonb; begin
 for i in 1..120 loop
  v := public.consume_rate_limit_v1('address_lookup','192.0.2.46');
  assert (v->>'allowed')::boolean,'lookup '||i||': '||v::text;
 end loop;
 v := public.consume_rate_limit_v1('address_lookup','192.0.2.46');
 assert not (v->>'allowed')::boolean and (v->>'retryAfterSeconds')::int between 1 and 600,'121st lookup '||v::text;
 assert (public.consume_rate_limit_v1('checkout_start','192.0.2.46')->>'allowed')::boolean,'checkout start shares the lookup count';
 assert (public.consume_rate_limit_v1('address_lookup','192.0.2.47')->>'allowed')::boolean,'other address';
end $$;
reset role;
do $$ begin
 assert (select array_agg(max_hits order by window_seconds) from public.rate_limit_rules
   where tenant_id is null and action='address_lookup' and subject='ip')=array[120,600],'address_lookup defaults';
 assert (select sum(denied) from public.rate_limit_denials where tenant_id is null and action='address_lookup')=1,'lookup denial';
 begin
  insert into public.rate_limit_rules(tenant_id,action,subject,max_hits,window_seconds)
  values ('ab500000-0000-4000-8000-00000000000a','address_lookup','ip',5,600);
  assert false,'tenant rule for address_lookup accepted';
 exception when check_violation then null; end;
 begin
  insert into public.rate_limit_rules(tenant_id,action,subject,max_hits,window_seconds) values (null,'bogus','ip',5,600);
  assert false,'unknown action accepted';
 exception when check_violation then null; end;
 raise notice 'PASS A-09b address lookup: 120 per address and 10 min, 600 per day, platform-wide';
end $$;

-- A-10 settings: owners and admins read and change the order limits of their own restaurant; every change is audited;
-- the kitchen, another restaurant's owner and anon are refused; invalid rules are refused; null returns to the defaults.
select ap.no_api();
set role authenticated;
select ap.as_user('ab500000-0000-4000-8000-000000000101');
do $$ declare v jsonb; begin
 v := public.get_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a');
 assert v->'orderCreate'->>'custom'='false' and v->>'canEdit'='true','defaults '||v::text;
 assert jsonb_array_length(v->'orderCreate'->'rules')=2 and v->'orderCreate'->'rules'->0->>'source'='platform','default rules '||v::text;
 assert (v->'denied'->>'last24h')::int=4 and (v->'denied'->>'last7d')::int=4,'denials '||v::text;
 v := public.set_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a',
   '{"orderCreate":[{"subject":"ip","maxHits":2,"windowSeconds":600}]}','admin_ui');
 assert v->'orderCreate'->>'custom'='true','custom '||v::text;
 assert v->'orderCreate'->'rules'='[{"subject":"ip","maxHits":2,"windowSeconds":600,"source":"tenant"}]'::jsonb,'own rules '||v::text;
end $$;
do $$ declare bad jsonb; begin
 foreach bad in array array[
   '{"orderCreate":[{"subject":"ip","maxHits":0,"windowSeconds":600}]}',
   '{"orderCreate":[{"subject":"ip","maxHits":5,"windowSeconds":30}]}',
   '{"orderCreate":[{"subject":"ip","maxHits":5,"windowSeconds":90000}]}',
   '{"orderCreate":[{"subject":"device","maxHits":5,"windowSeconds":600}]}',
   '{"orderCreate":[{"subject":"email","maxHits":5,"windowSeconds":600}]}',
   '{"orderCreate":[{"subject":"ip","maxHits":"5","windowSeconds":600}]}',
   '{"orderCreate":[{"subject":"ip","maxHits":5.5,"windowSeconds":600}]}',
   '{"orderCreate":[{"subject":"ip","maxHits":5,"windowSeconds":600,"x":1}]}',
   '{"orderCreate":[{"subject":"ip","maxHits":5,"windowSeconds":600},{"subject":"ip","maxHits":9,"windowSeconds":600}]}',
   '{"orderCreate":[{"subject":"ip","maxHits":1,"windowSeconds":60},{"subject":"ip","maxHits":2,"windowSeconds":120},{"subject":"ip","maxHits":3,"windowSeconds":180},{"subject":"ip","maxHits":4,"windowSeconds":240}]}',
   '{"orderCreate":{}}', '{"checkoutStart":[]}', '{}', 'null']::jsonb[] loop
  begin
   perform public.set_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a', bad, 'admin_ui');
   raise exception 'accepted %', bad;
  exception when sqlstate '22023' then null;
  end;
 end loop;
 begin perform public.set_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a','{"orderCreate":null}','robot');
  raise exception 'unknown source accepted'; exception when sqlstate '22023' then null; end;
end $$;
select ap.as_user('ab500000-0000-4000-8000-000000000103');
do $$ begin
 begin perform public.get_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a'); raise exception 'kitchen read';
 exception when sqlstate '42501' then null; end;
 begin perform public.set_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a','{"orderCreate":null}','admin_ui'); raise exception 'kitchen write';
 exception when sqlstate '42501' then null; end;
end $$;
select ap.as_user('ab500000-0000-4000-8000-000000000111');
do $$ begin
 begin perform public.set_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a','{"orderCreate":null}','api'); raise exception 'other owner write';
 exception when sqlstate '42501' then null; end;
 begin perform public.get_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a'); raise exception 'other owner read';
 exception when sqlstate '42501' then null; end;
end $$;
reset role;
select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','',false);
-- The tenant rule applies to tenant A only: two orders per client address, then refused; B keeps the defaults.
select ap.elapse();
select ap.api('198.51.100.200');
set role anon;
do $$ begin
 assert ap.order('ab500000-0000-4000-8000-00000000000a','t1@example.invalid') ? 'orderId','first';
 assert ap.order('ab500000-0000-4000-8000-00000000000a','t2@example.invalid') ? 'orderId','second';
 assert ap.order('ab500000-0000-4000-8000-00000000000a','t3@example.invalid')->>'code'='rate_limited','tenant rule ignored';
 for i in 1..3 loop assert ap.order('ab500000-0000-4000-8000-00000000000b','tb'||i||'@example.invalid') ? 'orderId','tenant B limited by A rule'; end loop;
end $$;
reset role;
select ap.no_api();
set role authenticated;
select ap.as_user('ab500000-0000-4000-8000-000000000102');
do $$ declare v jsonb; begin
 v := public.set_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a','{"orderCreate":null}','ai');
 assert v->'orderCreate'->>'custom'='false' and jsonb_array_length(v->'orderCreate'->'rules')=2,'reset '||v::text;
 -- Saving the same settings again writes no audit row.
 perform public.set_abuse_protection_v1('ab500000-0000-4000-8000-00000000000a','{"orderCreate":null}','ai');
end $$;
reset role;
select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','',false);
do $$ begin
 assert (select count(*) from public.tenant_admin_audit_events where tenant_id='ab500000-0000-4000-8000-00000000000a' and action='abuse_protection.updated')=2,'audit rows';
 assert exists(select 1 from public.tenant_admin_audit_events where action='abuse_protection.updated' and source='admin_ui'
   and actor_user_id='ab500000-0000-4000-8000-000000000101' and actor_role='owner' and next->>'custom'='true' and previous->>'custom'='false'),'owner audit';
 assert exists(select 1 from public.tenant_admin_audit_events where action='abuse_protection.updated' and source='ai'
   and actor_user_id='ab500000-0000-4000-8000-000000000102' and actor_role='admin' and next->>'custom'='false'),'admin audit';
 assert not exists(select 1 from public.rate_limit_rules where tenant_id is not null),'tenant rules left';
 raise notice 'PASS A-10 owners and admins set and reset their order limits (audited, validated); kitchen and other tenants refused';
end $$;

-- A-11 expiry of unpaid online orders: only new, unpaid Stripe/PayPal orders older than 4 hours without a live checkout.
select ap.no_api();
create temp table ap_cases(name text primary key, order_id uuid);
grant select on ap_cases to service_role;
do $$ declare v jsonb; c text; begin
 foreach c in array array['stale_stripe','live_token','paypal_recent_attempt','paypal_old_attempt','paypal_capture_started',
   'stripe_ready','reserved','confirmed','paid','cash','young','failed_payment'] loop
  -- Cash needs a customer account (202611091001): the cash order is placed by a signed-in shop customer.
  if c='cash' then perform ap.as_user('ab500000-0000-4000-8000-000000000201'); end if;
  v := ap.order('ab500000-0000-4000-8000-00000000000a', c||'@expiry.example.invalid',
    case when c='cash' then 'cash' when c like 'paypal%' then 'paypal' else 'stripe' end);
  perform set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','',false);
  insert into ap_cases values (c, (v->>'orderId')::uuid);
 end loop;
end $$;
update public.orders o set created_at = now() - case when c.name='young' then interval '1 hour' else interval '5 hours' end
 from ap_cases c where o.id=c.order_id;
-- The guest token of every order but live_token has expired.
update public.checkout_capabilities k set expires_at = now() - interval '4 hours' from ap_cases c where k.order_id=c.order_id and c.name<>'live_token';
insert into public.checkout_attempts(order_id,tenant_id,provider,status,amount_cents,currency,provider_account,provider_reference,created_at,capture_started_at)
select c.order_id,'ab500000-0000-4000-8000-00000000000a',
  case when c.name like 'paypal%' then 'paypal' else 'stripe' end,
  case c.name when 'stripe_ready' then 'ready' when 'reserved' then 'reserved' when 'failed_payment' then 'failed' else 'ready' end,
  1290,'EUR',case when c.name like 'paypal%' then 'PAYPALABUSEA' else 'acct_abuse_a' end,
  case when c.name='reserved' then null else 'ref-'||c.name end,
  now() - case when c.name='paypal_recent_attempt' then interval '2 hours' else interval '5 hours' end,
  case when c.name='paypal_capture_started' then now() - interval '4 hours' end
from ap_cases c where c.name in ('paypal_recent_attempt','paypal_old_attempt','paypal_capture_started','stripe_ready','reserved','failed_payment');
-- Accepted while unpaid, as staff could before 202611111001 (such rows are still in the database).
alter table public.orders disable trigger orders_unpaid_online_status_guard;
update public.orders o set status='confirmed' from ap_cases c where o.id=c.order_id and c.name='confirmed';
alter table public.orders enable trigger orders_unpaid_online_status_guard;
update public.orders o set payment_status='paid' from ap_cases c where o.id=c.order_id and c.name='paid';
update public.orders o set payment_status='failed' from ap_cases c where o.id=c.order_id and c.name='failed_payment';
create temp table ap_outbox_before as select count(*) n from public.order_notification_outbox;
set role service_role;
do $$ declare v jsonb; begin
 v := public.expire_unpaid_online_orders_v1(100, 10);
 assert (v->>'expired')::int=3,'expired '||v::text;
 v := public.expire_unpaid_online_orders_v1();
 assert (v->>'expired')::int=0,'second run '||v::text;
end $$;
reset role;
do $$ declare v_expired text; begin
 select string_agg(c.name, ',' order by c.name) into v_expired from ap_cases c join public.orders o on o.id=c.order_id
  where o.status='cancelled' and o.payment_expired_at is not null;
 assert v_expired='failed_payment,paypal_old_attempt,stale_stripe','expired orders: '||coalesce(v_expired,'none');
 assert not exists(select 1 from ap_cases c join public.orders o on o.id=c.order_id where o.status='cancelled' and o.payment_expired_at is null),'cancelled without marker';
 assert (select count(*) from public.order_notification_outbox)=(select n from ap_outbox_before),'expiry sent a notification';
 assert not exists(select 1 from ap_cases c join public.orders o on o.id=c.order_id where c.name='paypal_old_attempt'
   and public.customer_payment_open(o)),'expired order still payable';
 raise notice 'PASS A-11 expiry cancels stale unpaid online orders only (stripe without checkout, old PayPal approval, failed payment); no notification';
end $$;

-- A-12 a cancelled (expired) PayPal order can no longer be reserved for capture.
set role service_role;
do $$ declare v jsonb; begin
 v := public.reserve_paypal_capture_v2((select order_id from ap_cases where name='paypal_old_attempt'),'ab500000-0000-4000-8000-00000000000a','ref-paypal_old_attempt');
 assert coalesce(v->>'outcome','')<>'reserved','expired order reserved: '||coalesce(v::text,'null');
 raise notice 'PASS A-12 an expired PayPal order cannot be captured any more (%)', coalesce(v->>'outcome','null');
end $$;
reset role;
