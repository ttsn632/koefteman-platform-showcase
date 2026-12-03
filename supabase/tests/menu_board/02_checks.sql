-- TV-Speisekarte checks (202612021601_menu_board.sql, docs/TV_SPEISEKARTE.md). Each block raises on failure and prints
-- PASS on success. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- M-01 privileges: the tables are closed to the Data API roles; anon executes only claim and read; the admin RPCs need a
-- session; the helpers nobody.
do $$ declare t text; p text; f text; begin
 foreach t in array array['menu_board_pairings','menu_boards','menu_board_settings'] loop
  foreach p in array array['select','insert','update','delete'] loop
   assert not has_table_privilege('anon','public.'||t,p), 'anon '||p||' '||t;
   assert not has_table_privilege('authenticated','public.'||t,p), 'authenticated '||p||' '||t;
  end loop;
  assert (select relrowsecurity from pg_class where oid = ('public.'||t)::regclass), 'no RLS on '||t;
 end loop;
 foreach f in array array['public.claim_menu_board_v1(text)','public.get_menu_board_v1(text)'] loop
  assert has_function_privilege('anon',f,'execute'), 'anon cannot '||f;
 end loop;
 foreach f in array array['public.create_menu_board_pairing_v1(uuid,text,text)','public.list_menu_boards_v1(uuid,text)',
   'public.revoke_menu_board_v1(uuid,uuid,text)','public.get_menu_board_settings_v1(uuid,text)',
   'public.save_menu_board_settings_v1(uuid,jsonb,text)'] loop
  assert not has_function_privilege('anon',f,'execute'), 'anon may '||f;
  assert has_function_privilege('authenticated',f,'execute'), 'authenticated cannot '||f;
 end loop;
 foreach f in array array['public.menu_board_by_token(text)','public.menu_board_settings_json(uuid)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute')
   and not has_function_privilege('service_role',f,'execute'), 'internal function callable: '||f;
 end loop;
 assert mb.as('anon', 'select count(*)::text from public.menu_boards') like 'ERR:42501%', 'anon reads TVs';
 assert mb.as('owner_a', 'select count(*)::text from public.menu_board_pairings') like 'ERR:42501%', 'owner reads codes';
 raise notice 'PASS M-01 privileges: tables closed (RLS on), anon only claim and read, admin RPCs need a session, helpers internal';
end $$;

-- M-02 pairing: owners and admins of an active business only; a code is single use, expires, is rate-limited and kept as
-- a hash only; at most 5 open codes per business; audited.
do $$ declare a text; c text; r jsonb; i integer; begin
 foreach a in array array['staff_a','kitchen_a','cashier_a','driver_a','nobody','owner_b'] loop
  assert mb.pair(a, 'f6000000-0000-4000-8000-00000000000a') like 'ERR:42501%', a||' may pair a TV';
 end loop;
 assert mb.pair('owner_s', 'f6000000-0000-4000-8000-000000000005') like 'ERR:42501%', 'suspended business pairs';
 assert mb.pair('anon', 'f6000000-0000-4000-8000-00000000000a') like 'ERR:42501%', 'anon pairs';
 assert mb.pair('owner_a', 'f6000000-0000-4000-8000-00000000000a', '  ') like 'ERR:22023%', 'empty name';
 assert mb.pair('owner_a', 'f6000000-0000-4000-8000-00000000000a', repeat('x', 61)) like 'ERR:22023%', 'long name';
 r := mb.pair('admin_a', 'f6000000-0000-4000-8000-00000000000a', 'TV Innenraum')::jsonb;
 c := r ->> 'code';
 assert c ~ '^\d{6}$' and r ->> 'name' = 'TV Innenraum' and (r ->> 'expiresAt')::timestamptz > now() + interval '9 minutes', 'code: '||r::text;
 assert not exists (select 1 from public.menu_board_pairings where position(c in encode(code_hash, 'escape')) > 0), 'code stored in clear';
 perform mb.new_client();
 r := mb.claim(c);
 assert r ->> 'ok' = 'true' and r ->> 'token' ~ '^[0-9a-f]{64}$', 'claim: '||r::text;
 insert into mb.vals values ('innen', r ->> 'token');
 assert (select name from public.menu_boards where id = mb.board_id(r ->> 'token')) = 'TV Innenraum', 'name';
 assert not exists (select 1 from public.menu_boards where position((r ->> 'token') in encode(token_hash, 'hex')) > 0), 'token stored in clear';
 assert mb.claim(c) ->> 'reason' = 'invalid', 'code used twice';
 assert mb.claim('12345') ->> 'reason' = 'invalid' and mb.claim('abcdef') ->> 'reason' = 'invalid' and mb.claim(null) ->> 'reason' = 'invalid', 'malformed code';
 -- Expired.
 c := mb.pair('owner_a', 'f6000000-0000-4000-8000-00000000000a')::jsonb ->> 'code';
 update public.menu_board_pairings set expires_at = now() - interval '1 second' where code_hash = extensions.digest(c, 'sha256');
 assert mb.claim(c) ->> 'reason' = 'invalid', 'expired code';
 -- A code of a suspended business does not pair.
 update public.tenants set is_active = true where id = 'f6000000-0000-4000-8000-000000000005';
 c := mb.pair('owner_s', 'f6000000-0000-4000-8000-000000000005')::jsonb ->> 'code';
 update public.tenants set is_active = false where id = 'f6000000-0000-4000-8000-000000000005';
 perform mb.new_client();
 assert mb.claim(c) ->> 'reason' = 'invalid', 'suspended business code claimed';
 -- Rate limit: 10 attempts per network in 10 minutes.
 perform mb.new_client();
 for i in 1..10 loop perform mb.claim('000000'); end loop;
 r := mb.claim('000001');
 assert r ->> 'reason' = 'rate_limited' and (r ->> 'retryAfterSeconds')::int > 0, 'rate limit: '||r::text;
 -- A business keeps at most 5 open codes.
 for i in 1..7 loop perform mb.pair('owner_a', 'f6000000-0000-4000-8000-00000000000a'); end loop;
 assert (select count(*) from public.menu_board_pairings where tenant_id = 'f6000000-0000-4000-8000-00000000000a' and claimed_at is null) <= 5, 'open codes';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'menu_board.pairing_created'
   and tenant_id = 'f6000000-0000-4000-8000-00000000000a' and actor_user_id = 'f6000000-0000-4000-8000-000000000202'), 'pairing not audited';
 raise notice 'PASS M-02 pairing: owners/admins of an active business only, single use, expiry, rate limit, hashes only, audited';
end $$;

-- M-03 what the TV reads: its business, logo, shop domain, name and settings; no customer, order or staff data; nothing for
-- an unknown or malformed token; the list for owners/admins only, never another business's TVs.
do $$ declare r jsonb; t text := mb.val('innen'); l text; b text; begin
 r := mb.read(t);
 assert r ->> 'tenantId' = 'f6000000-0000-4000-8000-00000000000a' and r ->> 'tenantName' = 'MB Restaurant A'
   and r ->> 'boardName' = 'TV Innenraum' and r ->> 'shopDomain' = 'mb-a.example', 'read: '||r::text;
 assert r ->> 'logoUrl' = 'https://mb-a.example/brand/logo?v=logo-1700000000', 'uploaded logo: '||coalesce(r ->> 'logoUrl', 'null');
 assert r -> 'settings' = '{"hiddenCategoryIds": []}'::jsonb, 'default settings: '||(r -> 'settings')::text;
 assert (select array_agg(k order by k) from jsonb_object_keys(r) k) = array['boardName','logoUrl','settings','shopDomain','tenantId','tenantName'],
   'unexpected keys: '||r::text;
 assert position('Geheim' in r::text) = 0 and position('@' in r::text) = 0 and position('+49' in r::text) = 0, 'personal data: '||r::text;
 assert mb.read('ab' || repeat('0', 62)) = 'null'::jsonb and mb.read('nope') = 'null'::jsonb and mb.read(null) = 'null'::jsonb, 'unknown token reads';
 -- The read keeps the TV online (at most one write a minute).
 update public.menu_boards set last_seen_at = now() - interval '10 minutes' where id = mb.board_id(t);
 perform mb.read(t);
 assert (select last_seen_at > now() - interval '5 seconds' from public.menu_boards where id = mb.board_id(t)), 'last seen not updated';
 -- B: the logo by address; no shop domain.
 b := mb.new_board('TV B', 'f6000000-0000-4000-8000-00000000000b', 'owner_b');
 insert into mb.vals values ('b', b);
 r := mb.read(b);
 assert r ->> 'logoUrl' = 'https://cdn.example/mb-b.png' and r -> 'shopDomain' = 'null'::jsonb and r ->> 'tenantName' = 'MB Restaurant B', 'B: '||r::text;
 -- The list: A's own TVs only, for owners and admins.
 l := mb.as('admin_a', 'select public.list_menu_boards_v1(''f6000000-0000-4000-8000-00000000000a'')::text');
 assert jsonb_array_length(l::jsonb) = 1 and l::jsonb -> 0 ->> 'name' = 'TV Innenraum' and (l::jsonb -> 0 ->> 'online')::boolean, 'list: '||l;
 assert position(b in l) = 0 and position(t in l) = 0, 'list shows a token';
 assert mb.as('staff_a', 'select public.list_menu_boards_v1(''f6000000-0000-4000-8000-00000000000a'')::text') like 'ERR:42501%', 'staff lists TVs';
 assert mb.as('owner_b', 'select public.list_menu_boards_v1(''f6000000-0000-4000-8000-00000000000a'')::text') like 'ERR:42501%', 'B lists A';
 raise notice 'PASS M-03 the TV reads its business, logo, domain, name and settings only; no personal data; list scoped to owners/admins';
end $$;

-- M-04 the catalogue the TV reads as anon (the same public data as the shop): categories and products of the business,
-- never customers or orders.
do $$ declare r text; begin
 r := mb.as('anon', $q$select count(*)::text from public.products where tenant_id = 'f6000000-0000-4000-8000-00000000000a'$q$);
 assert r ~ '^\d+$' and r::int >= 3, 'anon cannot read products: '||r;
 r := mb.as('anon', $q$select count(*)::text from public.categories where tenant_id = 'f6000000-0000-4000-8000-00000000000a' and is_active$q$);
 assert r = '3', 'anon categories: '||r;
 r := mb.as('anon', $q$select public.get_storefront_menus_v1('f6000000-0000-4000-8000-00000000000a')::text$q$);
 assert r not like 'ERR:%', 'anon cannot read the menus: '||r;
 r := mb.as('anon', 'select count(*)::text from public.customers');
 assert r like 'ERR:42501%' or r = '0', 'anon reads customers: '||r;
 r := mb.as('anon', 'select count(*)::text from public.orders');
 assert r like 'ERR:42501%' or r = '0', 'anon reads orders: '||r;
 raise notice 'PASS M-04 the catalogue is public as for the shop; customers and orders stay closed to anon';
end $$;

-- M-05 settings: owners/admins only; only the business's own categories are kept; malformed input refused; audited; the
-- TV reads them at once.
do $$ declare r text; s jsonb; begin
 r := mb.as('staff_a', $q$select public.save_menu_board_settings_v1('f6000000-0000-4000-8000-00000000000a','{"hiddenCategoryIds":[]}')::text$q$);
 assert r like 'ERR:42501%', 'staff saves settings: '||r;
 r := mb.as('owner_b', $q$select public.get_menu_board_settings_v1('f6000000-0000-4000-8000-00000000000a')::text$q$);
 assert r like 'ERR:42501%', 'B reads A settings: '||r;
 foreach r in array array['[]','{"hiddenCategoryIds":"x"}','{"hiddenCategoryIds":[1]}','{"hiddenCategoryIds":["not-a-uuid"]}'] loop
  assert mb.as('owner_a', format($q$select public.save_menu_board_settings_v1('f6000000-0000-4000-8000-00000000000a',%L::jsonb)::text$q$, r)) like 'ERR:22023%', 'accepted '||r;
 end loop;
 -- Extras of A and Pizza of B: only Extras is kept.
 s := mb.as('admin_a', $q$select public.save_menu_board_settings_v1('f6000000-0000-4000-8000-00000000000a',
   '{"hiddenCategoryIds":["f6000000-0000-4000-8002-000000000002","f6000000-0000-4000-8002-000000000011"]}')::text$q$)::jsonb;
 assert s = '{"hiddenCategoryIds":["f6000000-0000-4000-8002-000000000002"]}'::jsonb, 'saved: '||s::text;
 assert mb.read(mb.val('innen')) -> 'settings' = s, 'TV does not read the settings';
 assert mb.as('owner_a', $q$select public.get_menu_board_settings_v1('f6000000-0000-4000-8000-00000000000a')::text$q$)::jsonb = s, 'get settings';
 assert mb.read(mb.val('b')) -> 'settings' = '{"hiddenCategoryIds": []}'::jsonb, 'B sees A settings';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'menu_board.settings_updated'
   and tenant_id = 'f6000000-0000-4000-8000-00000000000a'), 'settings not audited';
 raise notice 'PASS M-05 settings: owners/admins only, own categories only, validated, audited, read by the TV';
end $$;

-- M-06 "TV trennen" and a suspended business: the token stops at once; another business cannot disconnect; audited.
do $$ declare t text := mb.val('innen'); v_id uuid := mb.board_id(mb.val('innen')); s text; r text; begin
 r := mb.as('owner_b', format('select public.revoke_menu_board_v1(%L,%L)::text', 'f6000000-0000-4000-8000-00000000000a', v_id));
 assert r like 'ERR:42501%', 'B disconnects A: '||r;
 r := mb.as('owner_b', format('select public.revoke_menu_board_v1(%L,%L)::text', 'f6000000-0000-4000-8000-00000000000b', v_id));
 assert r = 'false', 'B disconnects A through its own business: '||r;
 assert mb.read(t) ->> 'boardName' = 'TV Innenraum', 'still paired';
 r := mb.as('owner_a', format('select public.revoke_menu_board_v1(%L,%L)::text', 'f6000000-0000-4000-8000-00000000000a', v_id));
 assert r = 'true', 'revoke: '||r;
 assert mb.read(t) = 'null'::jsonb, 'revoked TV still reads';
 assert mb.as('owner_a', 'select public.list_menu_boards_v1(''f6000000-0000-4000-8000-00000000000a'')::text')::jsonb = '[]'::jsonb, 'revoked TV listed';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'menu_board.revoked' and target = v_id::text), 'revoke not audited';
 -- Suspended: a TV of S stops reading.
 update public.tenants set is_active = true where id = 'f6000000-0000-4000-8000-000000000005';
 s := mb.new_board('TV S', 'f6000000-0000-4000-8000-000000000005', 'owner_s');
 assert mb.read(s) ->> 'tenantName' = 'MB Restaurant S', 'S before suspension';
 update public.tenants set is_active = false where id = 'f6000000-0000-4000-8000-000000000005';
 assert mb.read(s) = 'null'::jsonb, 'suspended business TV reads';
 raise notice 'PASS M-06 TV trennen stops the token at once, scoped to the business, audited; a suspended business TV stops';
end $$;
