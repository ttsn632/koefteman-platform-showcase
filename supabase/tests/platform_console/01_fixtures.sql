-- Platform console fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurant A has the platform admin as its owner; B is another restaurant (with a customer and a paid order nobody
-- accepted, so the health view reports it) where the platform admin is NOT a member; S is suspended.
-- Users: super (platform admin, owner of A), owner_b (owner of B), plain (no membership, not a platform admin).
-- Ids: tenants f5000000-…-00000000000{a,b,5}, users …-0000000005xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,domain,is_active) values
 ('f5000000-0000-4000-8000-00000000000a','PC Restaurant A','pc-a','bestellen.pc-a.example',true),
 ('f5000000-0000-4000-8000-00000000000b','PC Restaurant B','pc-b',null,true),
 ('f5000000-0000-4000-8000-000000000005','PC Restaurant S','pc-s',null,true);
insert into auth.users(id,email,created_at) values
 ('f5000000-0000-4000-8000-000000000501','super@example.invalid',now()),
 ('f5000000-0000-4000-8000-000000000511','owner-b@example.invalid',now()),
 ('f5000000-0000-4000-8000-000000000521','plain@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f5000000-0000-4000-8000-00000000000a','f5000000-0000-4000-8000-000000000501','owner'),
 ('f5000000-0000-4000-8000-00000000000b','f5000000-0000-4000-8000-000000000511','owner');
update public.tenants set is_active = false where id = 'f5000000-0000-4000-8000-000000000005';
insert into public.customers(id,tenant_id,name,email) values
 ('f5000000-0000-4000-8006-000000000001','f5000000-0000-4000-8000-00000000000b','PC Kundin B','kundin-b@example.invalid');
insert into public.orders(tenant_id,customer_name,customer_email,payment_method,status,payment_status,subtotal_cents,total_cents,created_at,updated_at)
values ('f5000000-0000-4000-8000-00000000000b','PC Kundin B','kundin-b@example.invalid','cash','new','pending',1500,1500,
  now() - interval '45 minutes', now() - interval '45 minutes');

-- ---------------------------------------------------------------------------------------------
-- Harness: pc.step(actor, aal, sql) runs one statement as a PostgREST caller with that session level and keeps its
-- effects. Result: the statement's single value, or ERR:<sqlstate>. 'anon' and 'service' map to those roles; every
-- other actor is an authenticated user from pc.actors.
-- ---------------------------------------------------------------------------------------------
create schema pc;
create table pc.actors(name text primary key, user_id uuid not null);
insert into pc.actors values
 ('super','f5000000-0000-4000-8000-000000000501'),('owner_b','f5000000-0000-4000-8000-000000000511'),
 ('plain','f5000000-0000-4000-8000-000000000521');
create function pc.uid(p_actor text) returns uuid language sql stable as $$ select user_id from pc.actors where name = p_actor $$;

create function pc.become(p_actor text, p_aal text) returns void language plpgsql as $$
declare v_uid uuid := pc.uid(p_actor); v_role text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', v_uid, 'role', v_role, 'aal', p_aal))::text, true);
  execute format('set local role %I', v_role);
end $$;

create function pc.step(p_actor text, p_aal text, p_sql text) returns text language plpgsql as $$
declare v text; begin
  begin
    perform pc.become(p_actor, p_aal);
    execute p_sql into v;
  exception when others then
    v := 'ERR:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
