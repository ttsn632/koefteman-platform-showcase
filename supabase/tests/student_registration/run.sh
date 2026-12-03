#!/usr/bin/env bash
# Guardian confirmation, age rule and student registration (202611131601, docs/KUNDENKONTO_ALTER.md,
# docs/SCHUELERANGEBOT.md): SQL checks in a disposable PostgreSQL container WITHOUT network: grants, the self-registration (age band, terms version, confirmed e-mail, guardian details),
# the student mark and the raffle entry with its participant number, the guardian's double opt-in (link, rate limit,
# replaced and expired links, single use), the entry deadline, the owner/admin switch with audit, the student filter of
# list_customers_v1, the purge and the deletion after the draw, and two concurrent registrations getting distinct
# numbers; the age rule of new accounts (03_age_checks.sql); stamps, lots, in-person guardian consent and the draw
# overview of 202611162001 (04_stamps.sql). Those run on the schema as #233/#239 shipped it (every migration before
# 202611172001); then existing /schueler entries are created (05_before.sql), the remaining migrations are applied and
# 05_all_adults.sql checks the raffle for everyone from 18 (202611172001): what happens to the existing entries, the
# sign-up on /gewinnspiel, lots from paid online orders from 5 €, the entry at the food truck, exclusion, source and the
# public facts. Then the participant numbers from 100 (202611172101): without a Köfteman restaurant (staging) it deletes
# nothing and only installs the new numbering (tried and rolled back); with Köfteman it refuses (nothing changed) unless
# Köfteman has the owner's test entries 1 and 2 from before 18.11.2026, and otherwise removes exactly those two and
# keeps every other entry with its number (06_test_entry.sql, 06_numbers_from_100.sql). Then the lots per Köfte im Brot
# without a maximum (202611201801): its starting list of Köfte im Brot products (07_before.sql), the counting, the draw
# overview, the list RPC and the terms of 20.11. (07_lots_per_koefte.sql). Then the deadline and draw on 05.12.2026
# (202611202101): the new dates and terms, no way in after the deadline and the draw list kept (08_draw_date.sql). Then
# the age groups at every new account and the automatic raffle entry with lots from the account's creation
# (202611251851, 202611251901): accounts that already qualify are created first (09_before.sql), the backfill, the entry
# at commit of a paid online Köfte-im-Brot order, who never gets one, the window after the deadline and that a failing
# entry never blocks an order, and the objection before any entry (09_auto_from_account.sql). Then the age in years
# (202612011001): the derivation at its boundaries, the sign-up, adding and correcting the age, the raffle following a
# corrected age and /schueler with the age (10_age_years.sql). 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never
# have network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${STUDENT_REGISTRATION_PG_CONTAINER:-student-registration-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/student_registration"
WORK=$(mktemp -d)

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

docker run -d --name "$NAME" --network none -e POSTGRES_PASSWORD=local-only "$IMAGE" >/dev/null
[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$NAME")" = none ] || { echo "container has network access" >&2; exit 1; }
for _ in $(seq 1 90); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME")" = healthy ] && break
  sleep 1
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME")" = healthy ] || { echo "database did not become healthy" >&2; exit 1; }

psql() { docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
fail() { echo "FAIL $*" >&2; exit 1; }

# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
# Supabase Auth adds auth.users.email_confirmed_at with its own migrations; the image's bare auth schema lacks it.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres \
  -c 'alter table auth.users add column if not exists email_confirmed_at timestamptz' >/dev/null
# Migrations up to the raffle for everyone from 18 (202611172001), up to the numbers from 100 (202611172101) and the
# rest: the checks of #233/#239 and of the raffle for everyone from 18 run in between.
SPLIT=202611172001
NUMBERS=202611172101
LOTS=202611201801
DRAW=202611202101
AGE=202611251851
YEARS=202612011001
NUMBERS_FILE="$ROOT/supabase/migrations/${NUMBERS}_raffle_numbers_from_100.sql"
# apply FROM UNTIL: every migration with FROM <= version < UNTIL.
apply() {
  local file
  for file in "$ROOT"/supabase/migrations/*.sql; do
    local version; version=$(basename "$file" | cut -d_ -f1)
    if [ "$version" -lt "$1" ] || [ "$version" -ge "$2" ]; then continue; fi
    psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
  done
}
# What a refused numbers migration must leave as it was: entries, consents, helpers, the sign-up function.
snapshot() {
  psql -tA -c "select count(*), string_agg(participant_number::text, ',' order by participant_number) from public.student_raffle_entries" \
    -c "select count(*) from public.student_raffle_guardian_onsite" -c "select count(*) from public.customer_guardian_consents" \
    -c "select count(*) from pg_proc where proname in ('raffle_next_participant_number', 'raffle_first_participant_number')" \
    -c "select md5(prosrc) from pg_proc where proname = 'register_for_raffle_v1'"
}
# refuses NAME MESSAGE: the numbers migration fails with MESSAGE and changes nothing.
refuses() {
  local before; before=$(snapshot)
  if psql < "$NUMBERS_FILE" > "$WORK/refusal.log" 2>&1; then fail "$1: the migration did not refuse"; fi
  grep -q "$2" "$WORK/refusal.log" || { cat "$WORK/refusal.log" >&2; fail "$1: unexpected refusal"; }
  [ "$(snapshot)" = "$before" ] || fail "$1: the refused migration changed something"
  echo "PASS $1"
}
checks() {
  psql < "$HERE/$1" > "$WORK/out" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/out"; grep -v NOTICE "$WORK/out" >&2; fail "$2"; }
  sed -n 's/.*NOTICE:  //p' "$WORK/out"
}
apply 0 "$SPLIT"
echo "PASS SR-00 the migrations before $SPLIT applied on a fresh schema"
psql < "$HERE/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "fixtures"; }
checks 02_checks.sql checks
checks 03_age_checks.sql "age checks"
checks 04_stamps.sql "stamp checks"
checks 05_before.sql "existing entries"
apply "$SPLIT" "$NUMBERS"
echo "PASS SR-00b the migrations from $SPLIT up to $NUMBERS applied on top"
checks 05_all_adults.sql "raffle for everyone from 18"

# N-01 without a Köfteman restaurant (slug 'koefteman', e.g. staging) the numbers from 100 apply without deleting
# anything; with Köfteman they refuse unless it has the owner's test entries 1 and 2 from before 18.11.2026, and a
# refusal changes nothing.
before=$(snapshot)
entries=$(psql -tA -c 'select count(*) from public.student_raffle_entries')
[ "$entries" -gt 0 ] || fail "N-01a no raffle entries to keep"
[ "$(psql -tA -c "select count(*) from public.tenants where slug = 'koefteman'")" = 0 ] || fail "N-01a Köfteman exists already"
{ echo "begin;"
  echo "create temp table n01a_before as select id, tenant_id, participant_number from public.student_raffle_entries;"
  cat "$NUMBERS_FILE"
  cat <<'SQL'
do $$ begin
  assert (select count(*) from public.student_raffle_entries) = (select count(*) from n01a_before)
    and not exists (select id, tenant_id, participant_number from n01a_before
      except select id, tenant_id, participant_number from public.student_raffle_entries), 'N-01a entries unchanged';
  assert (select bool_and(public.raffle_next_participant_number(t.id) >= 100) from public.tenants t), 'N-01a next numbers from 100';
end $$;
rollback;
SQL
} | psql > "$WORK/staging.log" 2>&1 || { cat "$WORK/staging.log" >&2; fail "N-01a numbers from 100 without a Köfteman restaurant"; }
[ "$(snapshot)" = "$before" ] || fail "N-01a the rolled-back trial left something behind"
echo "PASS N-01a numbers from 100 apply without a Köfteman restaurant ($entries raffle entries elsewhere), nothing deleted"
psql < "$HERE/06_test_entry.sql" > "$WORK/test_entry" 2>&1 || { cat "$WORK/test_entry" >&2; fail "test entry"; }
refuses "N-01b numbers from 100 refused while entry 2 is from 18.11.2026 (not the owner's test), nothing changed" \
  "expected the owner's test entries number 1 and 2 of koefteman (signed up before 18.11.2026), found 1; nothing changed"
psql -c "update public.student_raffle_entries set created_at = timestamptz '2026-11-17 23:07 Europe/Berlin'
  where tenant_id = 'c5000000-0000-4000-8000-00000000000a' and participant_number = 2" > /dev/null
apply "$NUMBERS" "$LOTS"
echo "PASS SR-00c the migrations from $NUMBERS up to $LOTS applied with the test entries 1 and 2 and the real number 3"
checks 06_numbers_from_100.sql "numbers from 100"
psql < "$HERE/07_before.sql" > "$WORK/lots_before" 2>&1 || { cat "$WORK/lots_before" >&2; fail "products before the lots per Köfte im Brot"; }
apply "$LOTS" "$DRAW"
echo "PASS SR-00d the migrations from $LOTS up to $DRAW applied on top"
checks 07_lots_per_koefte.sql "lots per Köfte im Brot"
apply "$DRAW" "$AGE"
echo "PASS SR-00e the migrations from $DRAW up to $AGE applied on top"
checks 08_draw_date.sql "deadline and draw on 05.12.2026"
psql < "$HERE/09_before.sql" > "$WORK/auto_before" 2>&1 || { cat "$WORK/auto_before" >&2; fail "accounts before the automatic entry"; }
apply "$AGE" "$YEARS"
echo "PASS SR-00f the migrations from $AGE up to $YEARS applied on top"
checks 09_auto_from_account.sql "age groups and automatic raffle entry"
apply "$YEARS" 999999999999
echo "PASS SR-00g the migrations from $YEARS applied on top ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files in all)"
checks 10_age_years.sql "age in years"

# R-01 two sign-ups on /gewinnspiel at the same time: distinct participant numbers (the advisory lock serialises the count).
register() {
  psql -tA -c "begin" -c "select sr.raffle_signup('$1')->'raffle'->>'participantNumber'" \
    -c "select pg_sleep(1)" -c "commit"
}
register race_a > "$WORK/r1" & first=$!
register race_b > "$WORK/r2" & second=$!
wait "$first"; wait "$second"
numbers=$(cat "$WORK/r1" "$WORK/r2" | grep -E '^[0-9]+$' | sort -n | tr '\n' ' ')
for n in $numbers; do [ "$n" -ge 100 ] || fail "R-01 number below 100: $numbers"; done
[ "$(echo "$numbers" | wc -w | tr -d ' ')" = 2 ] || fail "R-01 numbers missing: $numbers"
[ "$(echo "$numbers" | tr ' ' '\n' | grep -v '^$' | sort -u | wc -l | tr -d ' ')" = 2 ] || fail "R-01 duplicate numbers: $numbers"
echo "PASS R-01 two concurrent sign-ups get distinct participant numbers from 100 ($numbers)"
echo "ALL GUARDIAN, AGE RULE AND STUDENT REGISTRATION SQL CHECKS PASSED"
