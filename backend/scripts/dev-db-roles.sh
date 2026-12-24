#!/bin/sh
# Creates or refreshes the least-privilege runtime login for the LOCAL Rewind database
# (Docker Compose service "db"). Safe to run repeatedly.
#
#   cd backend && ./scripts/dev-db-roles.sh
#
# - Adds REWIND_DB_APP_USERNAME and a generated REWIND_DB_APP_PASSWORD to backend/.env if
#   they are missing. Existing lines are never changed. The password is never printed.
# - Creates the rewind_runtime group role (if missing) and the login, member of that role.
#   Table privileges come from the Flyway migrations, which grant them to rewind_runtime.
# Hosted databases: create the same login with the provider's tools; never run this there.
set -eu
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "backend/.env is missing; copy .env.example first." >&2; exit 1; }
if ! grep -q '^REWIND_DB_APP_PASSWORD=' .env; then
  umask 077
  {
    printf '\n# Runtime login (least privilege), added by scripts/dev-db-roles.sh\n'
    grep -q '^REWIND_DB_APP_USERNAME=' .env || printf 'REWIND_DB_APP_USERNAME=rewind_app\n'
    printf 'REWIND_DB_APP_PASSWORD=%s\n' "$(openssl rand -hex 24)"
  } >> .env
  echo "Added the runtime login settings to backend/.env"
fi

set -a
. ./.env
set +a
APP_USER="${REWIND_DB_APP_USERNAME:-rewind_app}"
case "$APP_USER" in
  *[!a-z0-9_]* | "") echo "REWIND_DB_APP_USERNAME must use only a-z, 0-9 and _" >&2; exit 1 ;;
esac

# The SQL goes over stdin, so the password never appears in a process list.
docker compose exec -T db psql -q -v ON_ERROR_STOP=1 -U "${REWIND_DB_USERNAME:-rewind}" -d rewind <<SQL
do \$\$
begin
  if not exists (select 1 from pg_roles where rolname = 'rewind_runtime') then
    create role rewind_runtime nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = '${APP_USER}') then
    create role ${APP_USER} login;
  end if;
end
\$\$;
alter role ${APP_USER} with login nosuperuser nocreatedb nocreaterole noreplication password '${REWIND_DB_APP_PASSWORD}';
grant rewind_runtime to ${APP_USER};
SQL
echo "Runtime login ${APP_USER} is ready (member of rewind_runtime)."
