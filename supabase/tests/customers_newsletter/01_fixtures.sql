-- Customer list and newsletter fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A (active) has one account per role, B is another restaurant, S is suspended. Ids: tenants
-- c4000000-…-00000000000{a,b,5}, users …-0000000001xx, customers …-0000000002xx.
-- A: account Anna (one order of her own, one guest order with her address), account Bert (no order), guest
-- "Gast Eins" (one counted, one cancelled order), a failed online payment and a counter sale without e-mail.
-- B: an order with Anna's address and a guest of its own (never visible in A).
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active,currency) values
 ('c4000000-0000-4000-8000-00000000000a','NL Restaurant A','nl-a',true,'EUR'),
 ('c4000000-0000-4000-8000-00000000000b','NL Restaurant B','nl-b',true,'EUR'),
 ('c4000000-0000-4000-8000-000000000005','NL Restaurant S','nl-s',true,'EUR');
insert into auth.users(id,email,created_at) values
 ('c4000000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('c4000000-0000-4000-8000-000000000102','admin-a@example.invalid',now()),
 ('c4000000-0000-4000-8000-000000000103','staff-a@example.invalid',now()),
 ('c4000000-0000-4000-8000-000000000104','kitchen-a@example.invalid',now()),
 ('c4000000-0000-4000-8000-000000000105','driver-a@example.invalid',now()),
 ('c4000000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('c4000000-0000-4000-8000-000000000151','owner-s@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('c4000000-0000-4000-8000-00000000000a','c4000000-0000-4000-8000-000000000101','owner'),
 ('c4000000-0000-4000-8000-00000000000a','c4000000-0000-4000-8000-000000000102','admin'),
 ('c4000000-0000-4000-8000-00000000000a','c4000000-0000-4000-8000-000000000103','staff'),
 ('c4000000-0000-4000-8000-00000000000a','c4000000-0000-4000-8000-000000000104','kitchen'),
 ('c4000000-0000-4000-8000-00000000000a','c4000000-0000-4000-8000-000000000105','driver'),
 ('c4000000-0000-4000-8000-00000000000b','c4000000-0000-4000-8000-000000000111','owner'),
 ('c4000000-0000-4000-8000-000000000005','c4000000-0000-4000-8000-000000000151','owner');
insert into public.tenant_email_settings(tenant_id,sender_name,sender_email,email_domain,domain_status,reply_to_email) values
 ('c4000000-0000-4000-8000-00000000000a','Restaurant A','news@restaurant-a.example.invalid','restaurant-a.example.invalid','verified','hallo@restaurant-a.example.invalid')
 on conflict (tenant_id) do update set sender_name=excluded.sender_name,sender_email=excluded.sender_email,email_domain=excluded.email_domain,
  domain_status=excluded.domain_status,reply_to_email=excluded.reply_to_email;

insert into public.customers(id,tenant_id,name,email,phone,created_at) values
 ('c4000000-0000-4000-8000-000000000201','c4000000-0000-4000-8000-00000000000a','Anna Account','anna@example.invalid','0151 1111111',now()-interval '30 days'),
 ('c4000000-0000-4000-8000-000000000202','c4000000-0000-4000-8000-00000000000a','Bert Ohnebestellung','bert@example.invalid',null,now()-interval '20 days'),
 ('c4000000-0000-4000-8000-000000000211','c4000000-0000-4000-8000-00000000000b','Anna in B','anna@example.invalid',null,now()-interval '30 days');
insert into public.orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,order_type,status,subtotal_cents,total_cents,created_at) values
 ('c4000000-0000-4000-8000-00000000000a','c4000000-0000-4000-8000-000000000201','Anna Account','anna@example.invalid','0151 1111111','cash','paid','pickup','delivered',1000,1000,now()-interval '10 days'),
 ('c4000000-0000-4000-8000-00000000000a',null,'Anna als Gast',' ANNA@Example.invalid ','0151 1111111','cash','pending','pickup','confirmed',2000,2000,now()-interval '2 days'),
 ('c4000000-0000-4000-8000-00000000000a',null,'Gast Eins','gast@example.invalid','0170 2222222','stripe','paid','delivery','delivered',1500,1500,now()-interval '5 days'),
 ('c4000000-0000-4000-8000-00000000000a',null,'Gast Eins','gast@example.invalid','0170 2222222','cash','pending','pickup','cancelled',9999,9999,now()-interval '1 day'),
 ('c4000000-0000-4000-8000-00000000000a',null,'Fehlzahlung','fail@example.invalid',null,'stripe','failed','pickup','new',800,800,now()-interval '3 days'),
 ('c4000000-0000-4000-8000-00000000000a',null,'Theke',null,null,'cash','paid','pickup','picked_up',500,500,now()-interval '4 days'),
 ('c4000000-0000-4000-8000-00000000000b',null,'Anna in B','anna@example.invalid',null,'cash','paid','pickup','delivered',5000,5000,now()-interval '6 days'),
 ('c4000000-0000-4000-8000-00000000000b',null,'B Gast','b-gast@example.invalid',null,'cash','paid','pickup','delivered',700,700,now()-interval '6 days');
update public.tenants set is_active = false where id = 'c4000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness: nl.step(actor, sql) runs one statement as a PostgREST caller and keeps its effects.
-- Result: the statement's single value, or ERR:<sqlstate>. 'anon' and 'service' map to those roles; every other
-- actor is an authenticated user from nl.actors.
-- ---------------------------------------------------------------------------------------------
create schema nl;
create table nl.actors(name text primary key, user_id uuid not null);
insert into nl.actors values
 ('owner_a','c4000000-0000-4000-8000-000000000101'),('admin_a','c4000000-0000-4000-8000-000000000102'),
 ('staff_a','c4000000-0000-4000-8000-000000000103'),('kitchen_a','c4000000-0000-4000-8000-000000000104'),
 ('driver_a','c4000000-0000-4000-8000-000000000105'),('owner_b','c4000000-0000-4000-8000-000000000111'),
 ('owner_s','c4000000-0000-4000-8000-000000000151');
create function nl.uid(p_actor text) returns uuid language sql stable as $$ select user_id from nl.actors where name = p_actor $$;

create function nl.become(p_actor text) returns void language plpgsql as $$
declare v_uid uuid := nl.uid(p_actor); v_role text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', v_role)::text, true);
  execute format('set local role %I', v_role);
end $$;

create function nl.step(p_actor text, p_sql text) returns text language plpgsql as $$
declare v text; begin
  begin
    perform nl.become(p_actor);
    execute p_sql into v;
  exception when others then
    v := 'ERR:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- The ordering Worker's calls (service role).
create function nl.request(p_tenant text, p_email text, p_source text default 'checkout', p_version text default 'nl-2026-10-28',
  p_ip text default null) returns jsonb language sql as $$
  select nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,%L)::text',
    p_tenant, p_email, p_source, p_version, p_ip))::jsonb
$$;
create function nl.confirm(p_token text, p_ip text default '2001:db8:1:2::7') returns jsonb language sql as $$
  select nl.step('service', format('select public.confirm_newsletter_subscription_v1(%L,%L)::text', p_token, p_ip))::jsonb
$$;
create function nl.unsubscribe(p_token text, p_source text default 'unsubscribe_link') returns jsonb language sql as $$
  select nl.step('service', format('select public.unsubscribe_newsletter_v1(%L,%L,%L)::text', p_token, p_source, '198.51.100.8'))::jsonb
$$;
-- Clears the rate-limit counters, so a block's requests are not limited by the ones before.
create function nl.unlimit() returns void language sql as $$ delete from public.rate_limit_counters $$;
create table nl.tokens(name text primary key, token text);
grant all on schema nl to public;
grant all on nl.tokens to public;
