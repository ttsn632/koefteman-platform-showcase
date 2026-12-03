-- "Kasse heute" (202612022001_kitchen_till_today.sql). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- K-01 one function with the restaurant as its only parameter (no day, no range); signed-in members may call it, anon
-- may not.
do $$ begin
 assert (select count(*) from pg_proc where proname = 'get_kitchen_till_today_v1' and pronamespace = 'public'::regnamespace) = 1,
  'more than one get_kitchen_till_today_v1';
 assert (select pronargs from pg_proc where proname = 'get_kitchen_till_today_v1' and pronamespace = 'public'::regnamespace) = 1,
  'get_kitchen_till_today_v1 takes more than the restaurant';
 assert has_function_privilege('authenticated','public.get_kitchen_till_today_v1(uuid)','execute'), 'authenticated may not call it';
 assert not has_function_privilege('anon','public.get_kitchen_till_today_v1(uuid)','execute'), 'anon may call it';
 raise notice 'PASS K-01 one parameter (the restaurant), authenticated only';
end $$;

-- K-02 who may read A's till: kitchen, cashier, owner and admin of A; staff, the owner of B, no member and anon may not.
do $$ declare a text; v text; begin
 foreach a in array array['kitchen_a','cashier_a','owner_a','admin_a'] loop
  v := kt.as(a, $q$select public.get_kitchen_till_today_v1('f4000000-0000-4000-8000-00000000000a')->>'cashCents'$q$);
  assert v = '1700', a||' cash: '||coalesce(v,'');
 end loop;
 foreach a in array array['staff_a','owner_b','nobody','anon'] loop
  v := kt.as(a, $q$select public.get_kitchen_till_today_v1('f4000000-0000-4000-8000-00000000000a')::text$q$);
  assert v like 'ERR:42501%', a||' reads A''s till: '||coalesce(v,'');
 end loop;
 v := kt.as('kitchen_a', $q$select public.get_kitchen_till_today_v1(null)::text$q$);
 assert v like 'ERR:42501%', 'null restaurant: '||coalesce(v,'');
 raise notice 'PASS K-02 kitchen, cashier, owner and admin of the restaurant only';
end $$;

-- K-03 the figures of A today, counted like the HelloCash receipts: paid and neither cancelled nor refunded; cash, card
-- and online (Stripe, PayPal) apart; unpaid, only authorized, cancelled, refunded, yesterday, later and B left out;
-- cancelled and refunded orders of today counted as cancellations.
do $$ declare r jsonb; begin
 r := kt.as('kitchen_a', $q$select public.get_kitchen_till_today_v1('f4000000-0000-4000-8000-00000000000a')::text$q$)::jsonb;
 assert (r->>'cashCents')::int = 1700, 'cash: '||r::text;
 assert (r->>'cardCents')::int = 1500, 'card: '||r::text;
 assert (r->>'onlineCents')::int = 3700, 'online: '||r::text;
 assert (r->>'totalCents')::int = 6900, 'total: '||r::text;
 assert (r->>'orders')::int = 5, 'orders: '||r::text;
 assert (r->>'cancelled')::int = 3, 'cancelled: '||r::text;
 raise notice 'PASS K-03 paid gross by method, counted orders and cancellations of today';
end $$;

-- K-04 the day: the restaurant's local day from midnight; aggregates only (exactly these keys, no order, no customer).
do $$ declare r jsonb; v_keys text[]; begin
 r := kt.as('kitchen_a', $q$select public.get_kitchen_till_today_v1('f4000000-0000-4000-8000-00000000000a')::text$q$)::jsonb;
 assert r->>'day' = to_char((now() at time zone 'Europe/Berlin')::date, 'YYYY-MM-DD'), 'day A: '||r::text;
 assert (r->>'since')::timestamptz = kt.midnight('Europe/Berlin'), 'since A: '||r::text;
 select array_agg(k order by k) into v_keys from jsonb_object_keys(r) k;
 assert v_keys = array['cancelled','cardCents','cashCents','day','onlineCents','orders','since','totalCents'], 'keys: '||v_keys::text;
 r := kt.as('kitchen_t', $q$select public.get_kitchen_till_today_v1('f4000000-0000-4000-8000-00000000000c')::text$q$)::jsonb;
 assert r->>'day' = to_char((now() at time zone 'Asia/Tokyo')::date, 'YYYY-MM-DD'), 'day T: '||r::text;
 assert (r->>'since')::timestamptz = kt.midnight('Asia/Tokyo'), 'since T: '||r::text;
 assert (r->>'totalCents')::int = 0 and (r->>'orders')::int = 0 and (r->>'cancelled')::int = 0, 'empty T: '||r::text;
 raise notice 'PASS K-04 the local day of the restaurant, aggregates only, zeros when nothing was sold';
end $$;
