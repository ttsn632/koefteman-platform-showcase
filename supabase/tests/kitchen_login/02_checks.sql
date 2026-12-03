-- Kitchen host sign-in limiter (202611111201). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- K-01 only the service role (the admin Worker) may count attempts; browsers cannot reset or probe the limiter.
do $$ declare r text; begin
 foreach r in array array['anon','authenticated'] loop
  assert not has_function_privilege(r,'public.consume_kitchen_login_limit_v1(text,text)','execute'),r||' may execute the limiter';
 end loop;
 assert has_function_privilege('service_role','public.consume_kitchen_login_limit_v1(text,text)','execute'),'service_role may not execute the limiter';
 raise notice 'PASS K-01 limiter executable by service_role only';
end $$;

-- K-02 one address: five attempts pass, the sixth is refused with a wait inside the 15-minute window; the address is
-- compared case-insensitively, so another spelling does not reset it. Another address on the same network still passes.
do $$ declare v jsonb; i integer; begin
 delete from public.rate_limit_counters;
 for i in 1..5 loop
  v := public.consume_kitchen_login_limit_v1('198.51.100.'||i, 'kueche@example.test');
  assert (v->>'allowed')::boolean, 'attempt '||i||' refused: '||v;
 end loop;
 v := public.consume_kitchen_login_limit_v1('198.51.100.9', ' KUECHE@Example.test ');
 assert not (v->>'allowed')::boolean, 'sixth attempt for the address allowed: '||v;
 assert (v->>'retryAfterSeconds')::integer between 1 and 900, 'wait outside the window: '||v;
 v := public.consume_kitchen_login_limit_v1('198.51.100.9', 'other@example.test');
 assert (v->>'allowed')::boolean, 'another address refused: '||v;
 raise notice 'PASS K-02 per-address lockout after 5 attempts in 15 minutes (case-insensitive)';
end $$;

-- K-03 one network: ten attempts on different addresses pass, the eleventh is refused; an IPv6 /64 counts as one
-- network.
do $$ declare v jsonb; i integer; begin
 delete from public.rate_limit_counters;
 for i in 1..10 loop
  v := public.consume_kitchen_login_limit_v1('2001:db8:1:2::'||i, 'guess'||i||'@example.test');
  assert (v->>'allowed')::boolean, 'attempt '||i||' refused: '||v;
 end loop;
 v := public.consume_kitchen_login_limit_v1('2001:db8:1:2:ffff::1', 'guess99@example.test');
 assert not (v->>'allowed')::boolean, 'eleventh attempt from the /64 allowed: '||v;
 v := public.consume_kitchen_login_limit_v1('203.0.113.7', 'guess99@example.test');
 assert (v->>'allowed')::boolean, 'another network refused: '||v;
 raise notice 'PASS K-03 per-network lockout after 10 attempts in 15 minutes (IPv6 /64)';
end $$;

-- K-04 nothing personal is stored: counters hold HMAC buckets only, refusals are counted without address or e-mail.
do $$ begin
 assert not exists(select 1 from public.rate_limit_counters where encode(bucket,'escape') like '%example.test%'
   or encode(bucket,'escape') like '%2001:db8%'), 'counter holds a readable value';
 assert exists(select 1 from public.rate_limit_denials where action='kitchen_login' and subject in ('ip','email') and tenant_id is null),
   'refusals not counted';
 raise notice 'PASS K-04 counters are HMACs, denials carry no address';
end $$;

-- K-05 without an address (no cf-connecting-ip) only the e-mail bucket counts; without either nothing is counted.
do $$ declare v jsonb; begin
 delete from public.rate_limit_counters;
 v := public.consume_kitchen_login_limit_v1(null, null);
 assert (v->>'allowed')::boolean and (v->>'retryAfterSeconds')::integer = 0, 'empty attempt refused: '||v;
 assert not exists(select 1 from public.rate_limit_counters), 'empty attempt counted';
 v := public.consume_kitchen_login_limit_v1('not an address', 'kueche@example.test');
 assert (v->>'allowed')::boolean, 'attempt without a valid address refused: '||v;
 assert (select count(*) from public.rate_limit_counters) = 2, 'expected the two e-mail windows only';
 raise notice 'PASS K-05 missing address counts the e-mail bucket only';
end $$;
