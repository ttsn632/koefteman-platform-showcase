-- Customer mail template fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurant A (active): owner, admin, staff. B: another restaurant with its owner. S: suspended, with its owner.
-- 'nomail' owns A too but has no usable login address. Ids: tenants c5000000-…-00000000000{a,b,5}, users …-0000000005xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active,currency,timezone,phone,email,address_line1,postal_code,city,logo_url) values
 ('c5000000-0000-4000-8000-00000000000a','CM Grill A','cm-a',true,'EUR','Europe/Berlin','+49 931 1','hallo@grill-a.invalid','Hauptstr. 1','97070','Würzburg','https://grill-a.invalid/logo.png'),
 ('c5000000-0000-4000-8000-00000000000b','CM Grill B','cm-b',true,'EUR','Europe/Berlin',null,null,null,null,null,null),
 ('c5000000-0000-4000-8000-000000000005','CM Grill S','cm-s',true,'EUR','Europe/Berlin',null,null,null,null,null,null);
insert into auth.users(id,email,created_at) values
 ('c5000000-0000-4000-8000-000000000501','owner-a@example.invalid',now()),
 ('c5000000-0000-4000-8000-000000000502','admin-a@example.invalid',now()),
 ('c5000000-0000-4000-8000-000000000503','staff-a@example.invalid',now()),
 ('c5000000-0000-4000-8000-000000000511','owner-b@example.invalid',now()),
 ('c5000000-0000-4000-8000-000000000551','owner-s@example.invalid',now()),
 ('c5000000-0000-4000-8000-000000000509',null,now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000501','owner'),
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000502','admin'),
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000503','staff'),
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000509','owner'),
 ('c5000000-0000-4000-8000-00000000000b','c5000000-0000-4000-8000-000000000511','owner'),
 ('c5000000-0000-4000-8000-000000000005','c5000000-0000-4000-8000-000000000551','owner');
update public.tenants set is_active=false where id='c5000000-0000-4000-8000-000000000005';

-- Harness: cm.step(actor, sql) runs one statement as a PostgREST caller and keeps its effects. Result: the statement's
-- single value, or ERR:<sqlstate>[:<hint>]. 'anon' and 'service' map to those roles, every other actor is a user.
create schema cm;
create table cm.actors(name text primary key, user_id uuid not null);
insert into cm.actors values ('owner_a','c5000000-0000-4000-8000-000000000501'),('admin_a','c5000000-0000-4000-8000-000000000502'),
 ('staff_a','c5000000-0000-4000-8000-000000000503'),('owner_b','c5000000-0000-4000-8000-000000000511'),
 ('owner_s','c5000000-0000-4000-8000-000000000551'),('nomail','c5000000-0000-4000-8000-000000000509');
create function cm.uid(p_actor text) returns uuid language sql stable as $$ select user_id from cm.actors where name=p_actor $$;
create function cm.become(p_actor text) returns void language plpgsql as $$
declare v_uid uuid := cm.uid(p_actor); v_role text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role='authenticated' and v_uid is null then raise exception 'unknown actor %',p_actor; end if;
  perform set_config('request.jwt.claim.sub',coalesce(v_uid::text,''),true);
  perform set_config('request.jwt.claims',json_build_object('sub',v_uid,'role',v_role)::text,true);
  execute format('set local role %I',v_role);
end $$;
create function cm.step(p_actor text, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform cm.become(p_actor);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := 'ERR:'||sqlstate||case when v_hint ~ '^[a-z_]+$' then ':'||v_hint else '' end;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','',true);
  return v;
end $$;
-- set_customer_mail_template_v1 as p_actor; returns the stored template or the error.
create function cm.set(p_actor text, p_tenant text, p_key text, p_template jsonb, p_channel text default 'admin_ui') returns text language sql as $$
  select cm.step(p_actor, format('select public.set_customer_mail_template_v1(%L,%L,%L::jsonb,%L)::text',p_tenant,p_key,p_template,p_channel));
$$;
create function cm.test_mail(p_actor text, p_tenant text, p_key text default 'order_ready_pickup') returns text language sql as $$
  select cm.step(p_actor, format('select public.begin_customer_mail_test_v1(%L,%L,''admin_ui'')::text',p_tenant,p_key));
$$;
