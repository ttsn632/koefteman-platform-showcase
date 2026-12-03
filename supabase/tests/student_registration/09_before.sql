-- Accounts that already qualify for the automatic raffle entry before 202611251851/202611251901 are applied (run.sh), to
-- check the backfill: two accounts with paid online Köfte-im-Brot orders (the earlier first order gets the lower
-- number), one with only Pommes, one with only a phone order, one whose only Köfte im Brot is cancelled, one with an
-- order dated before the account, and one that already has an entry (it keeps its number). Restaurant A stands in for
-- the staging test shop (slug 'staging-test'), so the migration switches the automatic entry on for it; restaurant B,
-- whose "Köfte im Brot" is on its lot list too, stays off. Synthetic data only.
\set ON_ERROR_STOP on
update public.tenants set slug = 'staging-test' where id = 'c5000000-0000-4000-8000-00000000000a';
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,created_at) values
 ('c5000000-0000-4000-8000-000000000a01','bf-first@example.invalid',now(),'{"name":"Berta Erste","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000a02','bf-second@example.invalid',now(),'{"name":"Bodo Zweite","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000a03','bf-pommes@example.invalid',now(),'{"name":"Paul Pommes","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000a04','bf-phone@example.invalid',now(),'{"name":"Tanja Telefon","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000a05','bf-cancel@example.invalid',now(),'{"name":"Steffi Storno","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000a06','bf-early@example.invalid',now(),'{"name":"Frieda Früh","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000a07','bf-signed@example.invalid',now(),'{"name":"Anna Angemeldet","age_group":"16_plus"}',now());
insert into sr.actors values
 ('bf_first','c5000000-0000-4000-8000-000000000a01'),('bf_second','c5000000-0000-4000-8000-000000000a02'),
 ('bf_pommes','c5000000-0000-4000-8000-000000000a03'),('bf_phone','c5000000-0000-4000-8000-000000000a04'),
 ('bf_cancel','c5000000-0000-4000-8000-000000000a05'),('bf_early','c5000000-0000-4000-8000-000000000a06'),
 ('bf_signed','c5000000-0000-4000-8000-000000000a07');
insert into public.customers(tenant_id, auth_user_id, name, email, created_at)
select 'c5000000-0000-4000-8000-00000000000a', u.id, u.raw_user_meta_data->>'name', u.email, now() - interval '20 days'
from auth.users u where u.id::text like 'c5000000-0000-4000-8000-000000000a0%';
update public.customers set created_at = now() - interval '3 days' where auth_user_id = 'c5000000-0000-4000-8000-000000000a06';

do $$ declare kib constant text := 'c5000000-0000-4000-8000-000000000901'; pommes constant text := 'c5000000-0000-4000-8000-000000000905'; begin
  -- bf_first's first order is the earliest, so it gets the lower number.
  perform sr.lk_order('bf_first', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 1)), p_at => now() - interval '10 days');
  perform sr.lk_order('bf_second', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 2)), p_at => now() - interval '8 days');
  perform sr.lk_order('bf_first', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 1)), p_at => now() - interval '2 days');
  perform sr.lk_order('bf_pommes', jsonb_build_array(jsonb_build_object('product', pommes, 'quantity', 2)), p_at => now() - interval '9 days');
  perform sr.lk_order('bf_phone', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 1)), p_channel => 'phone', p_at => now() - interval '9 days');
  perform sr.lk_order('bf_cancel', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 1)), p_status => 'cancelled', p_at => now() - interval '9 days');
  perform sr.lk_order('bf_early', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 1)), p_at => now() - interval '9 days');
  perform sr.lk_order('bf_signed', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 1)), p_at => now() - interval '9 days');
end $$;
-- bf_signed signed up on /gewinnspiel after its order (under the terms of then): under the old rule the order before the
-- sign-up gives no lot.
select sr.raffle_signup('bf_signed');
create table sr.bf_entries_before as select id, tenant_id, customer_id, participant_number, entry_source, terms_version from public.student_raffle_entries;
grant all on sr.bf_entries_before to public;
