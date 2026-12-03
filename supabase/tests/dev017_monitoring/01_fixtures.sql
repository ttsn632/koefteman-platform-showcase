-- DEV-017 SQL fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A has exactly one known count per health signal plus boundary rows that must NOT count;
-- tenant B has nothing to report; tenant C is suspended and has one failed e-mail.
create schema m17;
insert into public.tenants(id,name,slug,currency,is_active) values
 ('d0170000-0000-4000-8000-00000000000a','M17 Alpha','m17-alpha','EUR',true),
 ('d0170000-0000-4000-8000-00000000000b','M17 Beta','m17-beta','EUR',true),
 ('d0170000-0000-4000-8000-00000000000c','M17 Gamma','m17-gamma','EUR',false);
insert into auth.users(id,email) values
 ('d0170000-0000-4000-8000-0000000000a1','m17-owner-a@example.invalid'),
 ('d0170000-0000-4000-8000-0000000000a2','m17-admin-a@example.invalid'),
 ('d0170000-0000-4000-8000-0000000000a3','m17-staff-a@example.invalid'),
 ('d0170000-0000-4000-8000-0000000000a4','m17-kitchen-a@example.invalid'),
 ('d0170000-0000-4000-8000-0000000000b1','m17-owner-b@example.invalid'),
 ('d0170000-0000-4000-8000-0000000000c1','m17-owner-c@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('d0170000-0000-4000-8000-00000000000a','d0170000-0000-4000-8000-0000000000a1','owner'),
 ('d0170000-0000-4000-8000-00000000000a','d0170000-0000-4000-8000-0000000000a2','admin'),
 ('d0170000-0000-4000-8000-00000000000a','d0170000-0000-4000-8000-0000000000a3','staff'),
 ('d0170000-0000-4000-8000-00000000000a','d0170000-0000-4000-8000-0000000000a4','kitchen'),
 ('d0170000-0000-4000-8000-00000000000b','d0170000-0000-4000-8000-0000000000b1','owner'),
 ('d0170000-0000-4000-8000-00000000000c','d0170000-0000-4000-8000-0000000000c1','owner');

create table m17.actors(name text primary key,user_id uuid);
insert into m17.actors values ('owner_a','d0170000-0000-4000-8000-0000000000a1'),('admin_a','d0170000-0000-4000-8000-0000000000a2'),
 ('staff_a','d0170000-0000-4000-8000-0000000000a3'),('kitchen_a','d0170000-0000-4000-8000-0000000000a4'),
 ('owner_b','d0170000-0000-4000-8000-0000000000b1'),('owner_c','d0170000-0000-4000-8000-0000000000c1'),
 ('stranger','d0170000-0000-4000-8000-0000000000ff'),('anon',null),('service',null);

-- Runs p_sql as p_actor inside a subtransaction that is always rolled back; returns the value or ERR:<sqlstate>.
create function m17.become(p_actor text) returns void language plpgsql as $$
declare v_uid uuid := (select user_id from m17.actors where name=p_actor); v_role text; begin
 v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
 perform set_config('request.jwt.claim.sub',coalesce(v_uid::text,''),true);
 perform set_config('request.jwt.claims',json_build_object('sub',v_uid,'role',v_role)::text,true);
 execute format('set local role %I',v_role);
end $$;
create function m17.try(p_actor text,p_sql text) returns text language plpgsql as $$
declare v text; begin
 begin
  perform m17.become(p_actor);
  begin execute p_sql into v; exception when others then v := 'ERR:'||sqlstate; end;
  raise exception using errcode='MM000',message=coalesce(v,'<null>');
 exception when sqlstate 'MM000' then v := sqlerrm;
 end;
 return v;
end $$;
-- Same, but keeps the effects.
create function m17.step(p_actor text,p_sql text) returns text language plpgsql as $$
declare v text; begin
 begin
  perform m17.become(p_actor);
  execute p_sql into v;
 exception when others then v := 'ERR:'||sqlstate;
 end;
 reset role;
 return v;
end $$;

create function m17.ord(p_tenant uuid,p_method public.payment_method,p_status public.order_status,p_payment public.payment_status,p_age interval)
returns uuid language plpgsql as $$
declare v uuid; begin
 insert into public.orders(tenant_id,customer_name,customer_email,payment_method,status,payment_status,subtotal_cents,total_cents,created_at,updated_at)
 values(p_tenant,'M17 Kunde','kunde@example.invalid',p_method,p_status,p_payment,1500,1500,now()-p_age,now()-p_age) returning id into v;
 return v;
end $$;
create function m17.attempt(p_tenant uuid,p_provider text,p_status text,p_ref text,p_age interval,p_order_payment public.payment_status default 'pending',
 p_lease interval default null,p_outcome text default null,p_capture_age interval default null)
returns uuid language plpgsql as $$
declare o uuid := m17.ord(p_tenant,p_provider::public.payment_method,case when p_order_payment='paid' then 'confirmed' else 'new' end::public.order_status,
  p_order_payment,p_age); v uuid; begin
 insert into public.checkout_attempts(order_id,tenant_id,provider,status,amount_cents,currency,provider_account,provider_reference,
  created_at,updated_at,reconcile_lease_until,reconcile_outcome,reconciled_at,capture_started_at)
 values(o,p_tenant,p_provider,p_status,1500,'EUR','acct_m17',p_ref,now()-p_age,now()-p_age,now()+p_lease,p_outcome,
  case when p_outcome is not null then now()-interval '1 hour' end,now()-p_capture_age) returning id into v;
 return v;
end $$;
create function m17.outbox(p_order uuid,p_event text,p_age interval,p_error text default null,p_failed interval default null,p_processed boolean default false)
returns uuid language plpgsql as $$
declare v uuid; begin
 insert into public.order_notification_outbox(tenant_id,order_id,event,created_at,last_error,failed_at,processed_at,attempts)
 select tenant_id,p_order,p_event,now()-p_age,p_error,now()-p_failed,case when p_processed then now() end,1
 from public.orders where id=p_order returning id into v;
 return v;
end $$;

do $$
declare a uuid := 'd0170000-0000-4000-8000-00000000000a'; b uuid := 'd0170000-0000-4000-8000-00000000000b';
 c uuid := 'd0170000-0000-4000-8000-00000000000c'; o uuid; begin
 -- checkoutStuck = 4: a1, a2, a8, a9. reconciliationOverdue = 2: a1, a2. checkoutNeedsReview = 1: a6.
 perform m17.attempt(a,'stripe','ready','cs_m17_a1','45 minutes',p_outcome=>'provider_open');      -- a1 stuck, overdue
 perform m17.attempt(a,'paypal','reserved',null,'2 hours');                                        -- a2 stuck, overdue (abandon window passed)
 perform m17.attempt(a,'stripe','ready','cs_m17_a3','10 minutes');                                 -- a3 too young
 perform m17.attempt(a,'stripe','ready','cs_m17_a4','25 hours',p_lease=>'1 hour');                 -- a4 outside the 24 h window, leased
 perform m17.attempt(a,'stripe','ready','cs_m17_a5','2 hours','paid');                             -- a5 order already paid
 perform m17.attempt(a,'stripe','ready','cs_m17_a6','26 hours',p_lease=>'2 hours',p_outcome=>'provider_mismatch'); -- a6 needs review
 perform m17.attempt(a,'stripe','ready','cs_m17_a7','26 hours','paid',p_outcome=>'abandon_rejected');               -- a7 paid: no review
 perform m17.attempt(a,'stripe','ready','cs_m17_a8','2 hours',p_lease=>'30 minutes');              -- a8 stuck, leased (not overdue)
 perform m17.attempt(a,'paypal','ready','PAYPAL-M17-A9','1 hour');                                 -- a9 approved, never returned: stuck only
 -- paymentAlertsOpen = 2.
 o := m17.ord(a,'stripe','confirmed','paid','3 hours');
 update public.orders set payment_late_confirmed_at=now()-interval '1 hour' where id=o;
 o := m17.ord(a,'stripe','cancelled','paid','3 hours');
 update public.orders set payment_on_cancelled_at=now()-interval '1 hour' where id=o;
 o := m17.ord(a,'stripe','confirmed','paid','3 hours');
 update public.orders set payment_late_confirmed_at=now()-interval '2 hours',payment_alert_acknowledged_at=now(),payment_alert_decision='prepare' where id=o;
 -- ordersUnacknowledged = 2: a cash order and a paid online order, both 30 minutes in 'new'.
 perform m17.ord(a,'cash','new','pending','30 minutes');
 perform m17.ord(a,'stripe','new','paid','30 minutes');
 perform m17.ord(a,'cash','new','pending','5 minutes');     -- too young
 perform m17.ord(a,'cash','new','pending','25 hours');      -- outside the 24 h window
 perform m17.ord(a,'cash','new','failed','30 minutes');     -- not actionable
 perform m17.ord(a,'paypal','new','pending','30 minutes');  -- online, not paid yet
 perform m17.ord(a,'cash','confirmed','pending','30 minutes');
 -- outboxFailed = 1, outboxStuck = 1.
 o := m17.ord(a,'cash','delivered','paid','2 days');
 perform m17.outbox(o,'order_confirmed','2 hours','resend_422','1 hour');          -- failed within 24 h
 perform m17.outbox(o,'preparation_started','2 days','resend_422','30 hours');     -- failed, too old
 perform m17.outbox(o,'order_ready','2 days','legacy_unprocessed','1 hour');       -- legacy: excluded
 perform m17.outbox(o,'delivered','2 hours',null,null,true);                        -- sent
 perform m17.outbox(o,'delivery_started','2 hours','resend_503');                   -- stuck
 perform m17.outbox(o,'order_paid','30 minutes','resend_503');                      -- retrying, not stuck yet
 -- Tenant B: nothing to report (a fresh cash order and its fresh order_placed mail).
 perform m17.ord(b,'cash','confirmed','pending','2 minutes');
 -- Tenant C (suspended): one failed mail.
 o := m17.ord(c,'cash','delivered','paid','1 day');
 perform m17.outbox(o,'order_confirmed','3 hours','resend_500','2 hours');
end $$;

grant usage on schema m17 to service_role,authenticated,anon;
grant select on m17.actors to service_role,authenticated,anon;
