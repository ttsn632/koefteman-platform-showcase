-- State for the numbers from 100 (202611172101): the production state the migration expects. Restaurant A plays
-- Köfteman (slug 'koefteman'): entries 1 and 2 are the owner's tests from 17.11.2026 (1 = the food truck entry of
-- aa_teen with its in-person consent, UTM values and a guardian row kept only for the raffle; 2 = the online entry of
-- aa_new), 3 is a real participant (aa_social). Restaurant B has its own entry number 1, which must stay. Every other
-- entry is deleted. Entry 2 is dated 18.11. here, so the migration refuses first; run.sh then dates it 17.11.
-- Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

update public.tenants set slug = 'koefteman' where id = 'c5000000-0000-4000-8000-00000000000a';
delete from public.student_raffle_entries where customer_id not in (sr.customer('aa_teen'), sr.customer('aa_new'), sr.customer('aa_social'));
update public.student_raffle_entries set participant_number = participant_number + 1000;
update public.student_raffle_entries set participant_number = case customer_id when sr.customer('aa_teen') then 1
  when sr.customer('aa_new') then 2 else 3 end;
update public.student_raffle_entries set created_at = timestamptz '2026-11-17 23:02 Europe/Berlin', utm_source = 'tiktok', utm_medium = 'cpc', utm_campaign = 'test'
where participant_number = 1;
update public.student_raffle_entries set created_at = timestamptz '2026-11-18 08:00 Europe/Berlin' where participant_number = 2;
update public.student_raffle_entries set created_at = timestamptz '2026-11-18 17:45 Europe/Berlin' where participant_number = 3;
insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version, entry_source, created_at)
values ('c5000000-0000-4000-8000-00000000000b', 'c5000000-0000-4000-8000-000000000211', 1, false, 'teilnahme-2026-11-17', 'onsite',
  timestamptz '2026-11-17 12:00 Europe/Berlin');
insert into public.customer_guardian_consents(customer_id, tenant_id, guardian_name, guardian_email, for_raffle, raffle_confirmed_at)
values (sr.customer('aa_teen'), 'c5000000-0000-4000-8000-00000000000a', 'Erika Eltern', 'erika@example.invalid', true, now());
-- What must stay: every other guardian row, the kept entries as they are, the test accounts' orders and age checks.
create table sr.kept_guardians as select * from public.customer_guardian_consents where customer_id <> sr.customer('aa_teen');
create table sr.kept_entries as select * from public.student_raffle_entries where not (tenant_id = 'c5000000-0000-4000-8000-00000000000a' and participant_number in (1, 2));
create table sr.kept_accounts as select c.id, (select count(*) from public.orders o where o.customer_id = c.id) as orders,
  (select age_group from public.customer_age_checks a where a.customer_id = c.id) as age_group
  from public.customers c where c.id in (sr.customer('aa_teen'), sr.customer('aa_new'));
do $$ begin
  assert (select string_agg(participant_number::text, ',' order by participant_number) from public.student_raffle_entries
    where tenant_id = 'c5000000-0000-4000-8000-00000000000a') = '1,2,3', 'A has 1, 2, 3';
  assert exists (select 1 from public.student_raffle_guardian_onsite g join public.student_raffle_entries e on e.id = g.entry_id
    where e.participant_number = 1 and e.tenant_id = 'c5000000-0000-4000-8000-00000000000a'), 'in-person consent of 1';
  assert (select sum(orders) from sr.kept_accounts) >= 1 and (select count(*) from sr.kept_accounts) = 2, 'test accounts with orders';
end $$;
