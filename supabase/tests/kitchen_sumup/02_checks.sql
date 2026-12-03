-- Kitchen host Solo checkout limit (202611271401). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- KS-01 the two actions are platform-wide rules (60 starts, 1200 polls per network in 10 minutes); only the service
-- role (the admin Worker) may count them.
do $$ declare r text; begin
 assert exists(select 1 from public.rate_limit_rules where tenant_id is null and action='kitchen_sumup_start' and subject='ip'
   and max_hits=60 and window_seconds=600),'start rule';
 assert exists(select 1 from public.rate_limit_rules where tenant_id is null and action='kitchen_sumup_poll' and subject='ip'
   and max_hits=1200 and window_seconds=600),'poll rule';
 foreach r in array array['anon','authenticated'] loop
  assert not has_function_privilege(r,'public.consume_rate_limit_v1(text,text,uuid)','execute'),r||' may execute the limiter';
 end loop;
 assert has_function_privilege('service_role','public.consume_rate_limit_v1(text,text,uuid)','execute'),'service_role may not execute the limiter';
 raise notice 'PASS KS-01 platform rules for kitchen_sumup_start and kitchen_sumup_poll, limiter for service_role only';
end $$;

-- KS-02 one network: 60 starts pass, the 61st is refused with a wait inside the 10-minute window; an IPv6 /64 counts as
-- one network, another network still passes, and the polls of the refused network have their own bucket.
do $$ declare v jsonb; i integer; begin
 delete from public.rate_limit_counters;
 for i in 1..60 loop
  v := public.consume_rate_limit_v1('kitchen_sumup_start', '2001:db8:1:2::'||i);
  assert (v->>'allowed')::boolean, 'start '||i||' refused: '||v;
 end loop;
 v := public.consume_rate_limit_v1('kitchen_sumup_start', '2001:db8:1:2:ffff::1');
 assert not (v->>'allowed')::boolean, '61st start from the /64 allowed: '||v;
 assert (v->>'retryAfterSeconds')::integer between 1 and 600, 'wait outside the window: '||v;
 v := public.consume_rate_limit_v1('kitchen_sumup_start', '203.0.113.7');
 assert (v->>'allowed')::boolean, 'another network refused: '||v;
 v := public.consume_rate_limit_v1('kitchen_sumup_poll', '2001:db8:1:2::1');
 assert (v->>'allowed')::boolean, 'poll refused with the start bucket: '||v;
 raise notice 'PASS KS-02 kitchen_sumup_start refused after 60 per network in 10 minutes (IPv6 /64), polls counted apart';
end $$;

-- KS-03 polls: 1200 pass, the 1201st is refused.
do $$ declare v jsonb; i integer; begin
 delete from public.rate_limit_counters;
 for i in 1..1200 loop
  v := public.consume_rate_limit_v1('kitchen_sumup_poll', '198.51.100.7');
  assert (v->>'allowed')::boolean, 'poll '||i||' refused: '||v;
 end loop;
 v := public.consume_rate_limit_v1('kitchen_sumup_poll', '198.51.100.7');
 assert not (v->>'allowed')::boolean, '1201st poll allowed: '||v;
 raise notice 'PASS KS-03 kitchen_sumup_poll refused after 1200 per network in 10 minutes';
end $$;

-- KS-04 nothing personal is stored: counters hold HMAC buckets only, refusals are counted without address.
do $$ begin
 assert not exists(select 1 from public.rate_limit_counters where encode(bucket,'escape') like '%198.51.100%'
   or encode(bucket,'escape') like '%2001:db8%'), 'counter holds a readable address';
 assert exists(select 1 from public.rate_limit_denials where action in ('kitchen_sumup_start','kitchen_sumup_poll') and subject='ip'
   and tenant_id is null), 'refusals not counted';
 raise notice 'PASS KS-04 counters are HMACs, denials carry no address';
end $$;

-- KS-05 the earlier actions are kept: every action of the check constraint still inserts, the Worker actions of
-- consume_rate_limit_v1 still count, an unknown action is refused.
do $$ declare a text; v jsonb; begin
 foreach a in array array['order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote',
  'coupon_attempt','phone_code_send','newsletter_subscribe','print_poll','tracking_consent','kitchen_login','kitchen_sumup_start','kitchen_sumup_poll'] loop
  begin
   insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values (null, a, 'ip', 1, 61);
   delete from public.rate_limit_rules where action=a and window_seconds=61;
  exception when check_violation then raise exception 'action % refused by rate_limit_rules_action_check', a; end;
 end loop;
 foreach a in array array['checkout_start','invitation_preview','invitation_accept','address_lookup','print_poll'] loop
  v := public.consume_rate_limit_v1(a, '192.0.2.1');
  assert (v ? 'allowed'), a||' not counted: '||v;
 end loop;
 begin
  perform public.consume_rate_limit_v1('kitchen_sumup_other', '192.0.2.1');
  raise exception 'unknown action accepted';
 exception when invalid_parameter_value then null;
 end;
 raise notice 'PASS KS-05 earlier actions kept, unknown action refused';
end $$;
