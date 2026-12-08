#!/usr/bin/env bash
# usage: delete-account.sh <account-uuid>   (HERO-16: the supported operator way to delete an account on the VPS)
# Takes the one maintenance lock and refuses while the restore marker exists or the startup gate is closed, then runs the release's
# apps/web/scripts/delete-account.mts (which also refuses on the marker by itself). During a recovery the database is fenced
# (restore-proof.sh capture): no connection to beachhero is accepted for any role, so a deletion started any other way fails too.
# The owner login comes from BEACHHERO_OPERATOR_DB_URL in the caller's environment, as documented in DEVELOPMENT.md (never on argv);
# the media root is fixed.
. "$(dirname "$0")/lib.sh"; need_root; maint_lock
ID=${1:?account uuid}
[[ $ID =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "REFUSED: not an account uuid"; exit 2; }
[ -n "${BEACHHERO_OPERATOR_DB_URL:-}" ] || { echo "REFUSED: BEACHHERO_OPERATOR_DB_URL is not set (the database owner login, local socket)"; exit 2; }
cd $BH_HOME/current/apps/web
env -i PATH=/usr/local/bin:/usr/bin:/bin BEACHHERO_OPERATOR_DB_URL="$BEACHHERO_OPERATOR_DB_URL" BEACHHERO_MEDIA_ROOT=$BH_MEDIA \
  /usr/local/bin/node --experimental-strip-types scripts/delete-account.mts "$ID"
