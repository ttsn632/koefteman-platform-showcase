-- Chef-Briefing fixtures (202612021001_owner_briefing.sql). Synthetic data only; run in a disposable, networkless
-- database. Restaurant A (active, Europe/Berlin) has one account per role; B is another restaurant, S is suspended.
-- The reported day is Tuesday 24.11.2026 (CET, UTC+1); the same weekday a week earlier is 17.11.2026.
-- Ids: tenants f3000000-…-00000000000{a,b,5}, users …-0000000002xx, devices …-0000000003xx, orders …-0000000004xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active,timezone) values
 ('f3000000-0000-4000-8000-00000000000a','CB Restaurant A','cb-a',true,'Europe/Berlin'),
 ('f3000000-0000-4000-8000-00000000000b','CB Restaurant B','cb-b',true,'Europe/Berlin'),
 ('f3000000-0000-4000-8000-000000000005','CB Restaurant S','cb-s',true,'Europe/Berlin');
insert into auth.users(id,email,created_at) values
 ('f3000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000251','owner-s@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000299','nobody@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000201','owner'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000202','admin'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000203','staff'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000204','kitchen'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000206','cashier'),
 ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000211','owner'),
 ('f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000251','owner');

-- Opening hours of A: Monday closed, Tuesday to Sunday 11–20.
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'f3000000-0000-4000-8000-00000000000a', w, w = 1, case when w = 1 then null else time '11:00' end, case when w = 1 then null else time '20:00' end
from generate_series(1,7) w;

-- Orders. A on 24.11.: counter cash 10 € and 7 € (23:30 Berlin, still the 24th), online paid 25 €, kiosk card 15 €,
-- counter cash still "ready" 8 € (counts as revenue, left open and unpaid), a cancelled phone order 9 €, an online order
-- whose payment never came 30 € (no order yet). 25.11. 00:30 Berlin (23:30 UTC on the 24th) belongs to the next day.
-- 21.11.: a card order still confirmed (left open, paid). 14.11.: one still new (older than seven days, left out).
-- 17.11. (a week earlier): counter cash 50 €. B: 999 € on the 24th that A must never see.
insert into public.orders(id,tenant_id,customer_name,customer_email,customer_phone,order_type,status,payment_method,payment_status,channel,subtotal_cents,total_cents,created_at) values
 ('f3000000-0000-4000-8000-000000000401','f3000000-0000-4000-8000-00000000000a','Gast Eins','gast1@example.invalid','+490000001','pickup','picked_up','cash','paid','counter',1000,1000,'2026-11-24 12:00+01'),
 ('f3000000-0000-4000-8000-000000000402','f3000000-0000-4000-8000-00000000000a','Gast Zwei','gast2@example.invalid','+490000002','delivery','delivered','stripe','paid','online',2500,2500,'2026-11-24 13:00+01'),
 ('f3000000-0000-4000-8000-000000000403','f3000000-0000-4000-8000-00000000000a','Kiosk','gast3@example.invalid',null,'pickup','picked_up','card','paid','kiosk',1500,1500,'2026-11-24 14:00+01'),
 ('f3000000-0000-4000-8000-000000000404','f3000000-0000-4000-8000-00000000000a','Gast Vier',null,'+490000004','pickup','cancelled','cash','pending','phone',900,900,'2026-11-24 15:00+01'),
 ('f3000000-0000-4000-8000-000000000405','f3000000-0000-4000-8000-00000000000a','Gast Fünf','gast5@example.invalid',null,'pickup','new','stripe','pending','online',3000,3000,'2026-11-24 16:00+01'),
 ('f3000000-0000-4000-8000-000000000406','f3000000-0000-4000-8000-00000000000a','Theke',null,null,'pickup','ready','cash','pending','counter',800,800,'2026-11-24 19:00+01'),
 ('f3000000-0000-4000-8000-000000000407','f3000000-0000-4000-8000-00000000000a','Theke',null,null,'pickup','picked_up','cash','paid','counter',700,700,'2026-11-24 23:30+01'),
 ('f3000000-0000-4000-8000-000000000408','f3000000-0000-4000-8000-00000000000a','Gast Acht',null,null,'pickup','new','cash','pending','counter',400,400,'2026-11-25 00:30+01'),
 ('f3000000-0000-4000-8000-000000000409','f3000000-0000-4000-8000-00000000000a','Gast Neun',null,null,'pickup','confirmed','card','paid','counter',1200,1200,'2026-11-21 12:00+01'),
 ('f3000000-0000-4000-8000-000000000410','f3000000-0000-4000-8000-00000000000a','Gast Zehn',null,null,'pickup','new','cash','pending','counter',600,600,'2026-11-14 12:00+01'),
 ('f3000000-0000-4000-8000-000000000411','f3000000-0000-4000-8000-00000000000a','Gast Elf',null,null,'pickup','picked_up','cash','paid','counter',5000,5000,'2026-11-17 12:00+01'),
 ('f3000000-0000-4000-8000-000000000421','f3000000-0000-4000-8000-00000000000b','Gast B',null,null,'pickup','picked_up','cash','paid','counter',99900,99900,'2026-11-24 12:00+01');

-- HACCP of A: two active cold stores and one switched off. On the 24th the opening round is complete (Hackfleisch out
-- of limit, with a corrective action), the closing round lacks Hackfleisch. B: one value out of limit.
insert into public.haccp_devices(id,tenant_id,name,kind,max_celsius,sort_order,is_active) values
 ('f3000000-0000-4000-8000-000000000301','f3000000-0000-4000-8000-00000000000a','Kühlschrank Küche','cooling',7,1,true),
 ('f3000000-0000-4000-8000-000000000302','f3000000-0000-4000-8000-00000000000a','Hackfleisch','minced_meat',2,2,true),
 ('f3000000-0000-4000-8000-000000000303','f3000000-0000-4000-8000-00000000000a','Alt','cooling',7,3,false),
 ('f3000000-0000-4000-8000-000000000311','f3000000-0000-4000-8000-00000000000b','Kühlung B','cooling',7,1,true);
insert into public.haccp_temperature_readings(tenant_id,kind,device_id,device_name,round,celsius,limit_type,limit_celsius,corrective_action,business_date,measured_at,recorded_role,recorded_by_name) values
 ('f3000000-0000-4000-8000-00000000000a','device','f3000000-0000-4000-8000-000000000301','Kühlschrank Küche','opening',4,'max',7,null,'2026-11-24','2026-11-24 10:40+01','kitchen','AK'),
 ('f3000000-0000-4000-8000-00000000000a','device','f3000000-0000-4000-8000-000000000302','Hackfleisch','opening',3,'max',2,'Ware umgelagert, nachgemessen','2026-11-24','2026-11-24 10:41+01','kitchen','AK'),
 ('f3000000-0000-4000-8000-00000000000a','device','f3000000-0000-4000-8000-000000000301','Kühlschrank Küche','closing',5,'max',7,null,'2026-11-24','2026-11-24 19:40+01','kitchen','AK'),
 ('f3000000-0000-4000-8000-00000000000b','device','f3000000-0000-4000-8000-000000000311','Kühlung B','opening',9,'max',7,'Techniker gerufen','2026-11-24','2026-11-24 10:40+01','owner','BB');

-- Belege of A: a receipt and a letter received on the 24th (review), an older one approved whose send failed. B: one.
insert into public.accounting_documents(id,tenant_id,source,status,file_path,file_name,mime_type,size_bytes,sha256,email_from,email_subject,document_type,send_state,created_at) values
 ('f3000000-0000-4000-8000-000000000501','f3000000-0000-4000-8000-00000000000a','email','review','f3000000-0000-4000-8000-00000000000a/f3000000-0000-4000-8000-000000000501.pdf','rechnung.pdf','application/pdf',100,repeat('a',64),'lieferant@example.invalid','Rechnung 4711','receipt',null,'2026-11-24 09:00+01'),
 ('f3000000-0000-4000-8000-000000000502','f3000000-0000-4000-8000-00000000000a','upload','review','f3000000-0000-4000-8000-00000000000a/f3000000-0000-4000-8000-000000000502.pdf','brief.pdf','application/pdf',100,repeat('b',64),null,null,'letter',null,'2026-11-24 10:00+01'),
 ('f3000000-0000-4000-8000-000000000503','f3000000-0000-4000-8000-00000000000a','upload','approved','f3000000-0000-4000-8000-00000000000a/f3000000-0000-4000-8000-000000000503.pdf','alt.pdf','application/pdf',100,repeat('c',64),null,null,'receipt','failed','2026-11-20 10:00+01'),
 ('f3000000-0000-4000-8000-000000000504','f3000000-0000-4000-8000-00000000000b','upload','review','f3000000-0000-4000-8000-00000000000b/f3000000-0000-4000-8000-000000000504.pdf','b.pdf','application/pdf',100,repeat('d',64),null,null,'receipt',null,'2026-11-24 10:00+01');

-- Personalbögen of A: one invited, one handed in, one checked, one invited who left before the day.
insert into public.staff_records(tenant_id,first_name,last_name,status,exit_date) values
 ('f3000000-0000-4000-8000-00000000000a','Erika','Muster','invited',null),
 ('f3000000-0000-4000-8000-00000000000a','Max','Muster','submitted',null),
 ('f3000000-0000-4000-8000-00000000000a','Lea','Muster','checked',null),
 ('f3000000-0000-4000-8000-00000000000a','Ali','Muster','invited','2026-11-01');

update public.tenants set is_active = false where id = 'f3000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness. cb.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT), as anon or as the
-- service role. Result: the statement's single value, or ERR:<sqlstate>[:<hint>] (hint: the RPC's reason).
-- ---------------------------------------------------------------------------------------------
create schema cb;
grant usage on schema cb to public;
create table cb.actors(name text primary key, user_id uuid not null);
insert into cb.actors values
 ('owner_a','f3000000-0000-4000-8000-000000000201'),('admin_a','f3000000-0000-4000-8000-000000000202'),
 ('staff_a','f3000000-0000-4000-8000-000000000203'),('kitchen_a','f3000000-0000-4000-8000-000000000204'),
 ('cashier_a','f3000000-0000-4000-8000-000000000206'),('owner_b','f3000000-0000-4000-8000-000000000211'),
 ('owner_s','f3000000-0000-4000-8000-000000000251'),('nobody','f3000000-0000-4000-8000-000000000299');
grant select on cb.actors to public;
create function cb.uid(p_actor text) returns uuid language sql stable as $$ select user_id from cb.actors where name = p_actor $$;

create function cb.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := 'ERR:' || sqlstate || case when v_hint ~ '^[a-z_]+$' then ':' || v_hint else '' end;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function cb.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return cb.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return cb.run('service_role', null, p_sql); end if;
  if cb.uid(p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return cb.run('authenticated', cb.uid(p_actor), p_sql);
end $$;
