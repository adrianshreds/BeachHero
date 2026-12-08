#!/usr/bin/env bash
# Apply the release's db/migrations with the app's own tool (apps/web/scripts/db-migrate.mts: records beachhero_migrations.applied,
# refuses changed files, advisory lock), then create/refresh the logins with db/provision-roles.sql. Run as root.
# usage: migrate.sh <release dir>. Connects as the postgres superuser over the unix socket (peer auth); no password is on any command line.
# HERO-16: takes the one maintenance lock (inherited from 60-deploy.sh) and refuses while the restore marker exists or the startup gate is closed:
# a fenced or unproven database is never migrated and no login is re-provisioned during a recovery.
. "$(dirname "$0")/lib.sh"; need_root; maint_lock
REL=${1:?release dir}
(cd "$REL/apps/web" && sudo -u postgres env BEACHHERO_ADMIN_DB_URL="postgresql://postgres@%2Fvar%2Frun%2Fpostgresql/$BH_DB" /usr/local/bin/node --experimental-strip-types scripts/db-migrate.mts)   # URL via env: argv URLs are refused (295885d+)
# provision-roles.sql (3996c7e+) reads the passwords from the psql process ENVIRONMENT (\getenv): not argv, not stdin text.
# Root reads the root-only files; the variables exist only in this one psql process.
BEACHHERO_APP_PASSWORD=$(cat $BH_ETC/db-app.pw) BEACHHERO_AUTH_PASSWORD=$(cat $BH_ETC/db-auth.pw) BEACHHERO_SWEEP_PASSWORD=$(cat $BH_ETC/db-sweep.pw) \
  sudo --preserve-env=BEACHHERO_APP_PASSWORD,BEACHHERO_AUTH_PASSWORD,BEACHHERO_SWEEP_PASSWORD -u postgres \
  psql -v ON_ERROR_STOP=1 -X -q -d "$BH_DB" -f "$REL/db/provision-roles.sql"
# Better Auth tables: the release's own idempotent operator script (package.json "auth-schema"), run as the service user with the app env,
# so bh_better_auth_app owns its schema. A release without it is refused: the app cannot sign anyone in without those tables.
CMD=$(cd "$REL/apps/web" && /usr/local/bin/node -p "(require('./package.json').scripts||{})['auth-schema']||''")
[ -n "$CMD" ] || { echo "FAIL: release has no 'auth-schema' script in apps/web/package.json"; exit 1; }
sudo -u "$BH_USER" env REL="$REL" CMD="$CMD" PATH=/usr/local/bin:/usr/bin:/bin bash -c 'set -a; . /etc/beachhero/app.env; set +a; cd "$REL/apps/web" && eval "$CMD"' \
  || { echo "FAIL: auth-schema"; exit 1; }
echo "migrations current, logins provisioned, auth schema installed"
