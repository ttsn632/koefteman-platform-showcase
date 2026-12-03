-- Kundendisplay (202611281301). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- CD-01 Data API privileges: every table closed to anon and authenticated; anon executes only claim and read; the
-- Theke RPCs need a session; the internal helpers are nobody's.
do $$ declare t text; p text; begin
 foreach t in array array['customer_display_pairings','customer_displays','customer_display_states','customer_display_settings'] loop
  foreach p in array array['select','insert','update','delete'] loop
   assert not has_table_privilege('anon','public.'||t,p), 'anon '||p||' '||t;
   assert not has_table_privilege('authenticated','public.'||t,p), 'authenticated '||p||' '||t;
  end loop;
 end loop;
 assert has_function_privilege('anon','public.claim_customer_display_v1(text)','execute'), 'anon cannot claim';
 assert has_function_privilege('anon','public.get_customer_display_v1(text)','execute'), 'anon cannot read';
 foreach p in array array['public.create_customer_display_pairing_v1(uuid,text,text)','public.publish_customer_display_v1(uuid,text,jsonb,text)',
   'public.revoke_customer_displays_v1(uuid,text,text)'] loop
  assert not has_function_privilege('anon',p,'execute'), 'anon may execute '||p;
  assert has_function_privilege('authenticated',p,'execute'), 'authenticated may not execute '||p;
 end loop;
 foreach p in array array['public.customer_display_clean_state(jsonb)','public.customer_display_cents(jsonb)','public.customer_display_text(jsonb,integer)'] loop
  assert not has_function_privilege('anon',p,'execute'), 'anon may execute '||p;
  assert not has_function_privilege('authenticated',p,'execute'), 'authenticated may execute '||p;
 end loop;
 raise notice 'PASS CD-01 privileges: tables closed, anon only claims and reads by token';
end $$;

-- CD-02 pairing: owner, admin, staff, cashier and kitchen of A (the Theke's roles, tenant_desk_role) create a 6-digit code valid 10 minutes; driver, someone without
-- membership, kitchen of B for A, the suspended restaurant and anon are refused; a bad counter key is refused.
do $$ declare a text; v text; begin
 foreach a in array array['owner_a','admin_a','staff_a','cashier_a','kitchen_a'] loop
  v := cd.pair(a, 'f3000000-0000-4000-8000-00000000000a', 'theke-'||a);
  assert v::jsonb ->> 'code' ~ '^\d{6}$', a||' pairing: '||v;
  assert (v::jsonb ->> 'expiresAt')::timestamptz between now() + interval '9 minutes' and now() + interval '11 minutes', a||' expiry: '||v;
 end loop;
 foreach a in array array['driver_a','nobody','kitchen_b'] loop
  v := cd.pair(a, 'f3000000-0000-4000-8000-00000000000a', 'theke-x-123');
  assert v = 'ERR:42501', a||' pairs for A: '||v;
 end loop;
 v := cd.pair('kitchen_s', 'f3000000-0000-4000-8000-000000000005', 'theke-s-123');
 assert v = 'ERR:42501', 'suspended restaurant pairs: '||v;
 v := cd.as('anon', $q$select public.create_customer_display_pairing_v1('f3000000-0000-4000-8000-00000000000a','theke-anon-1')::text$q$);
 assert v = 'ERR:42501', 'anon pairs: '||v;
 v := cd.pair('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'bad key!');
 assert v = 'ERR:22023', 'bad counter key: '||v;
 assert (select count(*) from public.tenant_admin_audit_events where action = 'customer_display.pairing_created') = 5, 'pairings not audited';
 raise notice 'PASS CD-02 pairing only by desk staff of an active restaurant';
end $$;

-- CD-03 claim: the code gives one token once; a second claim, a wrong code and an expired code give nothing; a new code
-- for the same Theke replaces the open one.
do $$ declare c text; c2 text; r jsonb; begin
 perform cd.new_client();
 c := cd.pair('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01')::jsonb ->> 'code';
 c2 := cd.pair('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01')::jsonb ->> 'code';
 if c <> c2 then
  r := cd.claim(c);
  assert r ->> 'reason' = 'invalid', 'the replaced code still works: '||r::text;
 end if;
 r := cd.claim(c2);
 assert (r ->> 'ok')::boolean and r ->> 'token' ~ '^[0-9a-f]{64}$', 'claim: '||r::text;
 create temp table tok(name text primary key, token text);
 grant select on tok to public;
 insert into tok values ('a1', r ->> 'token');
 r := cd.claim(c2);
 assert r ->> 'reason' = 'invalid', 'second claim: '||r::text;
 r := cd.claim('12345');
 assert r ->> 'reason' = 'invalid', 'short code: '||r::text;
 c := cd.pair('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-old-01')::jsonb ->> 'code';
 update public.customer_display_pairings set expires_at = now() - interval '1 second' where counter_key = 'theke-old-01';
 r := cd.claim(c);
 assert r ->> 'reason' = 'invalid', 'expired code: '||r::text;
 assert not exists (select 1 from public.customer_displays where token_hash = convert_to((select token from tok where name = 'a1'), 'UTF8')), 'token stored in clear';
 assert (select count(*) from public.customer_displays) = 1, 'displays: '||(select count(*) from public.customer_displays);
 raise notice 'PASS CD-03 code single use, expiring, replaced by a new one; token stored as hash only';
end $$;

-- CD-04 rate limit: the eleventh attempt from one network within 10 minutes is refused, even with the right code.
do $$ declare c text; r jsonb; i int; begin
 perform cd.new_client();
 for i in 1..10 loop
  r := cd.claim('000000');
  assert r ->> 'reason' in ('invalid'), 'attempt '||i||': '||r::text;
 end loop;
 c := cd.pair('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rate-01')::jsonb ->> 'code';
 r := cd.claim(c);
 assert r ->> 'reason' = 'rate_limited' and (r ->> 'retryAfterSeconds')::int > 0, 'eleventh attempt: '||r::text;
 perform cd.new_client();
 r := cd.claim(c);
 assert (r ->> 'ok')::boolean, 'another network with the right code: '||r::text;
 raise notice 'PASS CD-04 pairing attempts rate-limited per network';
end $$;

-- CD-05 publish and read: desk staff publish; the display reads its own Theke of its own restaurant only; customer data
-- never reaches the state, whatever the client sends.
do $$ declare v text; r jsonb; s jsonb; begin
 v := cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01', $j${
   "phase":"cart","totalCents":1590,"depositCents":25,
   "customerName":"Max Mustermann","customerPhone":"+49 170 0000000","notes":"Klingel kaputt","address":"Musterweg 1",
   "items":[{"name":"Köfte im Brot","details":["Knoblauch","ohne Zwiebeln"],"quantity":2,"unitCents":690,"lineCents":1380,
             "preparationNote":"für Max, Tel. 0170","customerName":"Max"},
            {"name":"Ayran","details":[],"quantity":1,"unitCents":210,"lineCents":210,"phone":"0170"}],
   "orderNumber":77}$j$);
 assert v = '1', 'publish returns the paired displays: '||v;
 r := cd.read((select token from tok where name = 'a1'));
 assert r ->> 'tenantId' = 'f3000000-0000-4000-8000-00000000000a' and r ->> 'tenantName' = 'CD Restaurant A', 'read: '||r::text;
 s := r -> 'state';
 assert s ->> 'phase' = 'cart' and (s ->> 'totalCents')::int = 1590 and (s ->> 'depositCents')::int = 25, 'state: '||s::text;
 assert jsonb_array_length(s -> 'items') = 2 and s #>> '{items,0,name}' = 'Köfte im Brot' and s #> '{items,0,details}' = '["Knoblauch","ohne Zwiebeln"]'::jsonb
   and (s #>> '{items,0,quantity}')::int = 2 and (s #>> '{items,0,unitCents}')::int = 690 and (s #>> '{items,0,lineCents}')::int = 1380, 'items: '||s::text;
 assert not (s ? 'orderNumber'), 'order number outside thanks: '||s::text;
 assert r::text !~* 'Mustermann|Max|0170|Klingel|Musterweg|customer|phone|note|address', 'customer data reached the display: '||r::text;
 assert (select state::text from public.customer_display_states where counter_key = 'theke-main-01') !~* 'Max|0170|Klingel|Musterweg', 'customer data stored';
 -- Phases: thanks carries the order number; anything unknown is idle; idle carries nothing.
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01', '{"phase":"thanks","orderNumber":123,"items":[]}');
 s := cd.read((select token from tok where name = 'a1')) -> 'state';
 assert s ->> 'phase' = 'thanks' and (s ->> 'orderNumber')::int = 123, 'thanks: '||s::text;
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01', '{"phase":"<script>","items":[{"name":"x"}]}');
 s := cd.read((select token from tok where name = 'a1')) -> 'state';
 assert s = '{"phase":"idle"}'::jsonb, 'unknown phase: '||s::text;
 -- Bounded: 60 items, 12 details, 80/120 characters, quantity 1..99; garbage numbers are 0; more than 64 KB is refused.
 v := cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01', jsonb_build_object('phase','card','totalCents','abc',
   'items', (select jsonb_agg(jsonb_build_object('name', repeat('K', 200), 'quantity', 500, 'unitCents', 1.5,
     'details', case when i = 1 then (select jsonb_agg(repeat('d', 300)) from generate_series(1, 20)) else '[]'::jsonb end)) from generate_series(1, 80) i)));
 assert v = '1', 'bounded publish: '||v;
 v := cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-other-2', jsonb_build_object('phase','cart','items',
   (select jsonb_agg(jsonb_build_object('name', repeat('K', 1000))) from generate_series(1, 70))));
 assert v = 'ERR:22023', 'oversize state: '||v;
 s := cd.read((select token from tok where name = 'a1')) -> 'state';
 assert s ->> 'phase' = 'card' and jsonb_array_length(s -> 'items') = 60 and jsonb_array_length(s #> '{items,0,details}') = 12
   and length(s #>> '{items,0,name}') = 80 and length(s #>> '{items,0,details,0}') = 120 and (s #>> '{items,0,quantity}')::int = 99
   and (s #>> '{items,0,unitCents}')::int = 0 and (s ->> 'totalCents')::int = 0, 'bounds: '||left(s::text, 300);
 -- Other actors: B's kitchen cannot publish to A; driver and anon neither.
 assert cd.publish('kitchen_b', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01', '{"phase":"cart"}') = 'ERR:42501', 'kitchen_b publishes to A';
 assert cd.publish('driver_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01', '{"phase":"cart"}') = 'ERR:42501', 'driver publishes';
 v := cd.as('anon', $q$select public.publish_customer_display_v1('f3000000-0000-4000-8000-00000000000a','theke-main-01','{"phase":"cart"}')::text$q$);
 assert v = 'ERR:42501', 'anon publishes: '||v;
 -- Another Theke of A and Theke of B do not reach this display.
 perform cd.publish('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-other-1', '{"phase":"cart","items":[{"name":"Fremd"}]}');
 perform cd.publish('kitchen_b', 'f3000000-0000-4000-8000-00000000000b', 'theke-main-01', '{"phase":"cart","items":[{"name":"Fremd B"}]}');
 s := cd.read((select token from tok where name = 'a1')) -> 'state';
 assert s::text !~ 'Fremd', 'another Theke reached the display: '||s::text;
 raise notice 'PASS CD-05 publish by desk staff, cleaned, read per Theke and restaurant; no customer data';
end $$;

-- CD-06 the display writes nothing: as anon it cannot reach a table, and a token is no key for any Theke RPC.
do $$ declare v text; begin
 v := cd.as('anon', $q$insert into public.customer_display_states(tenant_id,counter_key,state) values ('f3000000-0000-4000-8000-00000000000a','theke-main-01','{}') returning 'x'$q$);
 assert v = 'ERR:42501', 'anon writes a state: '||v;
 v := cd.as('anon', $q$update public.customer_displays set revoked_at = null returning 'x'$q$);
 assert v = 'ERR:42501', 'anon changes displays: '||v;
 v := cd.as('anon', $q$select count(*)::text from public.customer_display_states$q$);
 assert v = 'ERR:42501', 'anon reads states: '||v;
 raise notice 'PASS CD-06 the display can write nothing';
end $$;

-- CD-07 stale and invalid: a state older than 30 minutes is idle; a malformed or unknown token reads null; a suspended
-- restaurant's display reads null.
do $$ declare r jsonb; begin
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01', '{"phase":"cart","items":[{"name":"Alt"}]}');
 update public.customer_display_states set updated_at = now() - interval '31 minutes' where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and counter_key = 'theke-main-01';
 r := cd.read((select token from tok where name = 'a1'));
 assert r -> 'state' = '{"phase":"idle"}'::jsonb, 'stale state: '||r::text;
 assert cd.read('nope') = 'null'::jsonb, 'malformed token';
 assert cd.read(repeat('0', 64)) = 'null'::jsonb, 'unknown token';
 update public.tenants set is_active = false where id = 'f3000000-0000-4000-8000-00000000000a';
 assert cd.read((select token from tok where name = 'a1')) = 'null'::jsonb, 'suspended restaurant still shows';
 update public.tenants set is_active = true where id = 'f3000000-0000-4000-8000-00000000000a';
 raise notice 'PASS CD-07 stale state idle; unknown token and suspended restaurant read nothing';
end $$;

-- CD-08 revoke: desk staff of A disconnect every display of their Theke at once; the token reads null afterwards;
-- B cannot revoke A's displays.
do $$ declare v text; begin
 assert cd.as('kitchen_b', $q$select public.revoke_customer_displays_v1('f3000000-0000-4000-8000-00000000000a','theke-main-01')::text$q$) = 'ERR:42501', 'kitchen_b revokes A';
 assert cd.read((select token from tok where name = 'a1')) <> 'null'::jsonb, 'display gone before revoke';
 v := cd.as('staff_a', $q$select public.revoke_customer_displays_v1('f3000000-0000-4000-8000-00000000000a','theke-main-01')::text$q$);
 assert v = '1', 'revoked: '||v;
 assert cd.read((select token from tok where name = 'a1')) = 'null'::jsonb, 'revoked token still reads';
 assert cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-main-01', '{"phase":"idle"}') = '0', 'displays after revoke';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'customer_display.revoked'), 'revoke not audited';
 raise notice 'PASS CD-08 revoke ends the token at once, only within the restaurant';
end $$;

-- CD-09 idle hints: Köfteman's three hints come with the migration when it exists; other restaurants have none.
do $$ declare r jsonb; c text; begin
 perform cd.new_client();
 c := cd.pair('kitchen_b', 'f3000000-0000-4000-8000-00000000000b', 'theke-main-01')::jsonb ->> 'code';
 r := cd.read(cd.claim(c) ->> 'token');
 assert r -> 'hints' = '[]'::jsonb and r ->> 'tenantName' = 'CD Restaurant B', 'B: '||r::text;
 assert r -> 'state' ->> 'phase' = 'cart' and r::text ~ 'Fremd B', 'B reads its own Theke: '||r::text;
 raise notice 'PASS CD-09 hints per restaurant; a second restaurant reads its own Theke';
end $$;
