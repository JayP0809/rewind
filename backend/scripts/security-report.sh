#!/bin/sh
# Alerts about the server itself: refused sign-ins that cannot be matched to any workspace.
# No endpoint returns these, because Rewind has no server-wide role. Run it as the database
# owner, from backend/, with the local Compose database running.
set -eu
cd "$(dirname "$0")/.."
docker compose exec -T db psql -U "${REWIND_DB_USERNAME:-rewind}" -d rewind -c "
  select severity, rule, subject_key as reason, occurrences, first_activity_at, last_activity_at, status
  from security_alert where organization_id is null order by detected_at desc limit 50"
