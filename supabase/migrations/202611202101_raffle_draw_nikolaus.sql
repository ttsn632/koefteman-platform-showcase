-- Raffle deadline and draw on 05.12.2026 (docs/GEWINNSPIEL.md, owner's decision of 20.11.2026: "ziehung ist am 05.12.
-- zum nikolaus" ... "05.12 bis 17 uhr" ... "externes lossystem"). Builds on 202611131601 and 202611201801. Prepared
-- migration ONLY: apply to production only on the owner's word, at the same time as the shop and admin of the same pull
-- request (the shop sends the new terms version 'teilnahme-2026-11-20b').
--
-- * Entry deadline 05.12.2026 17:00 Berlin (was 16.12.2026 20:00) for every way in: online sign-up, the 18+
--   confirmation, the entry at the food truck and recording a parent's in-person consent; extra lots count from
--   orders placed until then. Everything that checks the deadline reads student_raffle_closes_at(), so the functions
--   themselves stay as they are.
-- * The draw is on 05.12.2026 after the deadline, with an external random draw service and the list "Kunden ->
--   Gewinnspiel -> Lose für die Ziehung (CSV)" (list_student_raffle_v1 stays available after the deadline). Deleting
--   the raffle data after the draw and the handover (delete_student_raffle_v1) is possible from the deadline on (was
--   18.12.2026 00:00); the latest deletion by the cron stays 31.01.2027.
-- * New terms version 'teilnahme-2026-11-20b' (the new dates; nothing else changed). Entries and their accepted
--   versions stay as they are.

create or replace function public.student_raffle_closes_at() returns timestamptz
language sql stable set search_path = public, pg_temp as $$ select timestamptz '2026-12-05 17:00:00 Europe/Berlin' $$;
create or replace function public.student_raffle_drawn_at() returns timestamptz
language sql stable set search_path = public, pg_temp as $$ select timestamptz '2026-12-05 17:00:00 Europe/Berlin' $$;
create or replace function public.student_raffle_terms_version() returns text
language sql stable set search_path = public, pg_temp as $$ select 'teilnahme-2026-11-20b' $$;
revoke all on function public.student_raffle_closes_at() from public, anon, authenticated;
revoke all on function public.student_raffle_drawn_at() from public, anon, authenticated;
revoke all on function public.student_raffle_terms_version() from public, anon, authenticated;
