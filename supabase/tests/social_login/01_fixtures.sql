-- Social sign-in (Google, Apple) fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurants A and B are active, S is suspended. Users carry the metadata Supabase Auth stores for each kind of
-- sign-up: e-mail/password (name, phone), Google (name, full_name), Apple (full_name at most, often a relay address).
-- Ids: tenants f1000000-…-00000000000{a,b,5}, users f1000000-…-0000000001xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,domain,is_active) values
 ('f1000000-0000-4000-8000-00000000000a','SL Restaurant A','sl-a','shop-a.example.invalid',true),
 ('f1000000-0000-4000-8000-00000000000b','SL Restaurant B','sl-b','shop-b.example.invalid',true),
 ('f1000000-0000-4000-8000-000000000005','SL Restaurant S','sl-s','shop-s.example.invalid',true);
insert into auth.users(id,email,raw_user_meta_data,created_at) values
 ('f1000000-0000-4000-8000-000000000101','anna@example.invalid','{"name":"Anna Passwort","phone":"0170 1111111"}',now()),
 ('f1000000-0000-4000-8000-000000000102','gina@example.invalid','{"name":"Gina Google","full_name":"Gina Google","email_verified":true,"iss":"https://accounts.google.com"}',now()),
 ('f1000000-0000-4000-8000-000000000103','x7f3k2qp9d@privaterelay.appleid.com','{"email_verified":true,"is_private_email":true,"iss":"https://appleid.apple.com"}',now()),
 ('f1000000-0000-4000-8000-000000000104','arne@example.invalid','{"name":"  ","full_name":"Arne Apfel","iss":"https://appleid.apple.com"}',now()),
 ('f1000000-0000-4000-8000-000000000105','susi@example.invalid','{"full_name":"Susi Später"}',now()),
 ('f1000000-0000-4000-8000-000000000106','neu@example.invalid','{"name":"Neu Kunde"}',now());
-- A guest order left a customer row with Gina's address and no account (auth_user_id null).
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone) values
 ('f1000000-0000-4000-8000-0000000002a1','f1000000-0000-4000-8000-00000000000a',null,'Gast Gina','gina@example.invalid','0170 9999999'),
-- Susi has an account row in S from before the suspension, still without a name.
 ('f1000000-0000-4000-8000-0000000002a2','f1000000-0000-4000-8000-000000000005','f1000000-0000-4000-8000-000000000105','','susi@example.invalid','');
update public.tenants set is_active = false where id = 'f1000000-0000-4000-8000-000000000005';

-- Harness: sl.ensure(user, tenant) calls ensure_customer_account as that signed-in PostgREST user and returns the
-- customer row as jsonb, or {"error": sqlstate, "message": …}. sl.meta(user, jsonb) merges what Supabase Auth
-- stores in the user's metadata when another identity signs in.
create schema sl;
create function sl.ensure(p_user uuid, p_tenant uuid) returns jsonb language plpgsql as $$
declare v jsonb; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select to_jsonb(c) into v from public.ensure_customer_account(p_tenant) c;
  exception when others then
    v := jsonb_build_object('error', sqlstate, 'message', sqlerrm);
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function sl.meta(p_user uuid, p_meta jsonb) returns void language sql as $$
  update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}') || p_meta where id = p_user;
$$;
