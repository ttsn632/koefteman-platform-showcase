-- Existing raffle entries from /schueler, created under 202611162001 (before 202611172001 is applied): an adult (18+
-- declared there) with a paid online order, and a 16/17-year-old. 05_all_adults.sql checks what the new rules make of
-- them. Runs after 04_stamps.sql (A's earlier entries were deleted there). Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,created_at) values
 ('c5000000-0000-4000-8000-000000000701','old-adult@example.invalid',now(),'{"name":"Olga Altbestand","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000702','old-minor@example.invalid',now(),'{"name":"Max Altbestand","age_group":"16_plus"}',now());
insert into sr.actors values ('old_adult','c5000000-0000-4000-8000-000000000701'),('old_minor','c5000000-0000-4000-8000-000000000702');

do $$ declare r jsonb; begin
  r := sr.register('old_adult', '18_plus');
  assert r->>'status' = 'registered' and r->'raffle'->>'status' = 'active' and r->'raffle'->>'underEighteen' = 'false', 'old adult ' || r;
  r := sr.register('old_minor', '16_17');
  assert r->>'status' = 'registered' and r->'raffle'->>'status' = 'awaiting_guardian' and r->'raffle'->>'underEighteen' = 'true', 'old minor ' || r;
  -- A paid online order of 8 € (no stamp product) by the adult, after the registration.
  insert into public.orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,order_type,status,subtotal_cents,total_cents,channel)
  values ('c5000000-0000-4000-8000-00000000000a', sr.customer('old_adult'), 'Test', 'test@example.invalid', '0151 0', 'cash', 'paid', 'pickup', 'confirmed', 800, 800, 'online');
  assert (select count(*) from public.student_raffle_entries where tenant_id = 'c5000000-0000-4000-8000-00000000000a') = 2, 'two entries';
  raise notice 'PASS AA-00 existing /schueler entries under 202611162001: an adult (active there) and a 16/17-year-old (awaiting the in-person consent)';
end $$;
