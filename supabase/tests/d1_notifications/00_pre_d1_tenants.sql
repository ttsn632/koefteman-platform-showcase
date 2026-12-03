-- Tenants that exist before the D1 migrations run (synthetic). One already has e-mail settings.
insert into public.tenants(id,name,slug) values
 ('d1000000-0000-4000-8000-000000000001','D1 Legacy One','d1-legacy-one'),
 ('d1000000-0000-4000-8000-000000000003','D1 Legacy Bare','d1-legacy-bare');
insert into public.tenant_email_settings(tenant_id,primary_email) values
 ('d1000000-0000-4000-8000-000000000001','kitchen@legacy-one.invalid');
-- Outbox rows from before D1: one never delivered (must not be retried automatically), one sent.
insert into public.orders(id,tenant_id,customer_name,customer_email,customer_phone,payment_method,order_type,status,subtotal_cents,total_cents) values
 ('d1000000-0000-4000-8000-0000000000b1','d1000000-0000-4000-8000-000000000001','D1 Legacy','legacy@example.invalid','+490001','cash','pickup','in_preparation',900,900);
insert into public.order_notification_outbox(id,tenant_id,order_id,event,created_at,processed_at,last_error,attempts,last_attempt_at) values
 ('d1000000-0000-4000-8000-0000000000c1','d1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-0000000000b1','preparation_started',now()-interval '20 days',null,null,1,now()-interval '20 days'),
 ('d1000000-0000-4000-8000-0000000000c2','d1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-0000000000b1','order_confirmed',now()-interval '20 days',now()-interval '20 days',null,1,now()-interval '20 days');
