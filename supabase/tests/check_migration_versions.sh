#!/usr/bin/env bash
# Fails when two migration files share a version or a file name does not start with a 12-digit version.
# The release runbook (DEV-002 B5) records one history row per version and skips a version it already knows,
# so a second file with the same version would be skipped silently in production. The SQL suites cannot see
# that because they apply every file without a migration history, so each suite runs this check first.
set -euo pipefail

DIR=$(cd "$(dirname "$0")/../migrations" && pwd)
status=0
for file in "$DIR"/*.sql; do
  name=$(basename "$file")
  [[ "$name" =~ ^[0-9]{12}_ ]] || { echo "migration name without 12-digit version: $name" >&2; status=1; }
done
dupes=$(ls "$DIR" | grep '\.sql$' | cut -d_ -f1 | sort | uniq -d)
for version in $dupes; do
  echo "duplicate migration version $version:" $(cd "$DIR" && ls "$version"_*.sql) >&2
  status=1
done
[ "$status" -eq 0 ] && echo "PASS migration versions unique ($(ls "$DIR"/*.sql | wc -l | tr -d ' ') files)"
exit "$status"
