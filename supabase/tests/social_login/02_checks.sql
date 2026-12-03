-- Social sign-in (Google, Apple): SQL checks for ensure_customer_account. Each block raises on failure and prints
-- PASS on success. Blocks keep their effects and build on each other.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- S-00 grants unchanged: only signed-in users call it, and without a session it refuses.
do $$ declare v jsonb; begin
  assert not has_function_privilege('anon','public.ensure_customer_account(uuid)','execute'),'anon may execute ensure_customer_account';
  assert has_function_privilege('authenticated','public.ensure_customer_account(uuid)','execute'),'authenticated may not execute ensure_customer_account';
  assert (select prosecdef from pg_proc where oid='public.ensure_customer_account(uuid)'::regprocedure),'ensure_customer_account is not security definer';
  v := sl.ensure(null, 'f1000000-0000-4000-8000-00000000000a');
  assert v->>'message' = 'authentication required', 'no session: ' || v;
  raise notice 'PASS S-00 grants unchanged; no session, no customer';
end $$;

-- S-01 first Google sign-in: a new customer with the Google name and address, no phone yet. The guest row with
-- the same e-mail stays a guest row (no linking by e-mail, DEV-004 F-02).
do $$ declare v jsonb; a constant uuid := 'f1000000-0000-4000-8000-00000000000a'; gina constant uuid := 'f1000000-0000-4000-8000-000000000102'; begin
  v := sl.ensure(gina, a);
  assert v->>'name' = 'Gina Google' and v->>'email' = 'gina@example.invalid' and v->>'phone' = '', 'Google customer: ' || v;
  assert (v->>'auth_user_id')::uuid = gina and (v->>'tenant_id')::uuid = a, 'Google customer owner: ' || v;
  assert v->>'id' <> 'f1000000-0000-4000-8000-0000000002a1', 'guest row adopted by e-mail';
  assert (select auth_user_id is null and name = 'Gast Gina' from public.customers where id = 'f1000000-0000-4000-8000-0000000002a1'), 'guest row changed';
  assert sl.ensure(gina, a)->>'id' = v->>'id', 'second Google sign-in created another customer';
  assert (select count(*) from public.customers where tenant_id = a and auth_user_id = gina) = 1, 'Google user has more than one customer in A';
  raise notice 'PASS S-01 Google sign-in creates one customer with name and e-mail from Google; guest rows are never adopted';
end $$;

-- S-02 Apple with "Hide My Email": the private relay address is the customer's e-mail. Apple sent no name, so the
-- row starts without one; later metadata never changes the existing row, and a name the customer then edits stays.
do $$ declare v jsonb; a constant uuid := 'f1000000-0000-4000-8000-00000000000a'; relay constant uuid := 'f1000000-0000-4000-8000-000000000103'; begin
  v := sl.ensure(relay, a);
  assert v->>'email' = 'x7f3k2qp9d@privaterelay.appleid.com' and v->>'name' = '' and v->>'phone' = '', 'Apple relay customer: ' || v;
  perform sl.meta(relay, '{"full_name":"Rita Relay"}');
  assert sl.ensure(relay, a) = v, 'existing customer changed from later metadata';
  update public.customers set name = 'R. Relay', phone = '0151 2222222' where id = (v->>'id')::uuid;
  perform sl.meta(relay, '{"full_name":"Rita Anders","phone":"0151 3333333"}');
  v := sl.ensure(relay, a);
  assert v->>'name' = 'R. Relay' and v->>'phone' = '0151 2222222', 'customer edits overwritten: ' || v;
  raise notice 'PASS S-02 Apple relay address works; an existing customer is never changed from metadata, customer edits stay';
end $$;

-- S-03 Apple with a name: only full_name is set (and name is blank), the customer gets full_name.
do $$ declare v jsonb; begin
  v := sl.ensure('f1000000-0000-4000-8000-000000000104', 'f1000000-0000-4000-8000-00000000000a');
  assert v->>'name' = 'Arne Apfel', 'Apple full_name not used: ' || v;
  raise notice 'PASS S-03 Apple full_name becomes the customer name';
end $$;

-- S-04 existing e-mail/password account, then Google with the same verified e-mail: Supabase links the Google
-- identity to the same auth user and merges Google's metadata. Same customer, name and phone unchanged.
do $$ declare v1 jsonb; v2 jsonb; a constant uuid := 'f1000000-0000-4000-8000-00000000000a'; anna constant uuid := 'f1000000-0000-4000-8000-000000000101'; begin
  v1 := sl.ensure(anna, a);
  assert v1->>'name' = 'Anna Passwort' and v1->>'phone' = '0170 1111111', 'password customer: ' || v1;
  perform sl.meta(anna, '{"name":"Anna Google","full_name":"Anna Google","email_verified":true,"iss":"https://accounts.google.com"}');
  v2 := sl.ensure(anna, a);
  assert v2->>'id' = v1->>'id', 'linked Google sign-in got another customer';
  assert v2->>'name' = 'Anna Passwort' and v2->>'phone' = '0170 1111111', 'linked sign-in changed the profile: ' || v2;
  assert (select count(*) from public.customers where auth_user_id = anna) = 1, 'more than one customer for the linked user';
  raise notice 'PASS S-04 a linked Google identity lands on the existing customer and keeps its profile';
end $$;

-- S-05 restaurants stay separate: the same person in B is a separate customer of B; A's row is untouched.
do $$ declare va jsonb; vb jsonb; anna constant uuid := 'f1000000-0000-4000-8000-000000000101'; begin
  va := to_jsonb(c) from public.customers c where tenant_id = 'f1000000-0000-4000-8000-00000000000a' and auth_user_id = anna;
  vb := sl.ensure(anna, 'f1000000-0000-4000-8000-00000000000b');
  assert vb->>'id' <> va->>'id' and (vb->>'tenant_id')::uuid = 'f1000000-0000-4000-8000-00000000000b', 'B reused A''s customer: ' || vb;
  assert vb->>'name' = 'Anna Google', 'B customer name: ' || vb;
  assert (select to_jsonb(c) from public.customers c where id = (va->>'id')::uuid) = va, 'A''s customer changed';
  raise notice 'PASS S-05 each restaurant keeps its own customer row';
end $$;

-- S-06 suspended restaurant: no new customers, and an existing row is returned as it is (no write).
do $$ declare v jsonb; s constant uuid := 'f1000000-0000-4000-8000-000000000005'; begin
  v := sl.ensure('f1000000-0000-4000-8000-000000000106', s);
  assert v->>'message' = 'Restaurant is not available', 'suspended restaurant created a customer: ' || v;
  v := sl.ensure('f1000000-0000-4000-8000-000000000105', s);
  assert v->>'id' = 'f1000000-0000-4000-8000-0000000002a2' and v->>'name' = '', 'suspended restaurant row: ' || v;
  raise notice 'PASS S-06 suspended restaurant: no new customer, existing row returned unchanged';
end $$;

-- S-07 a name and phone the customer cleared stay cleared, although the auth metadata still carries both.
do $$ declare v jsonb; a constant uuid := 'f1000000-0000-4000-8000-00000000000a'; anna constant uuid := 'f1000000-0000-4000-8000-000000000101'; begin
  v := sl.ensure(anna, a);
  assert v->>'name' <> '' and v->>'phone' <> '', 'Anna starts without name or phone: ' || v;
  update public.customers set name = '', phone = '' where id = (v->>'id')::uuid;
  v := sl.ensure(anna, a);
  assert v->>'name' = '' and v->>'phone' = '', 'cleared name or phone came back: ' || v;
  raise notice 'PASS S-07 a name or phone the customer cleared stays cleared';
end $$;
