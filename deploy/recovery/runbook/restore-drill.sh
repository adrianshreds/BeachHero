#!/usr/bin/env bash
# Restore the latest backup into a throwaway cluster on port 5499 and check it. Never touches the live cluster.
. "$(dirname "$0")/lib.sh"; need_root
PGV=${PGV:-17}; D=/var/tmp/bh-restore-drill
cleanup() { [ -s $D/drill.log ] && [ "${DRILL_OK:-0}" != 1 ] && tail -15 $D/drill.log; sudo -u postgres /usr/lib/postgresql/$PGV/bin/pg_ctl -D $D -m immediate stop >/dev/null 2>&1 || true; rm -rf $D; }
trap cleanup EXIT
rm -rf $D; install -d -o postgres -g postgres -m 0700 $D
sudo -u postgres pgbackrest --stanza=main --pg1-path=$D --delta --type=immediate --target-action=promote restore
OPTS="-c config_file=/etc/postgresql/$PGV/main/postgresql.conf -c data_directory=$D -c external_pid_file= -c port=5499 -c unix_socket_directories=/tmp -c archive_mode=off -c listen_addresses="
sudo -u postgres /usr/lib/postgresql/$PGV/bin/pg_ctl -D $D -o "$OPTS" -l $D/drill.log -w -t 120 start
sudo -u postgres psql -h /tmp -p 5499 -d ${BH_DB} -Atc "select 'restored db ok, tables='||count(*) from information_schema.tables where table_schema='public'"
# --- DB / media pairing proof -------------------------------------------------------------------------------
# Layout (apps/web/src/lib/storage/object-store.ts): originals/<aa>/<id>, renditions/<aa>/<id>, quarantine/<kind>/<id>; every file
# is named by its storage.objects.id. MEDIA defaults to the live tree; point it at a restored media tree to prove a full restore.
MEDIA=${MEDIA:-$BH_MEDIA}
W=$(mktemp -d)
sudo -u postgres psql -h /tmp -p 5499 -d ${BH_DB} -Atc "select lower(id::text) from storage.objects where not is_delete_marker" | sort -u >$W/rows
{ find "$MEDIA/originals" "$MEDIA/renditions" "$MEDIA/quarantine" -type f 2>/dev/null || true; } | sed 's|.*/||' | { grep -E '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' || true; } | sort -u >$W/files
ROWS=$(wc -l <$W/rows); FILES=$(wc -l <$W/files)
NOFILE=$(comm -23 $W/rows $W/files | wc -l)      # restored DB names media that is not on disk: data loss
NOROW=$(comm -13 $W/rows $W/files | wc -l)       # files newer than the restored DB: a DB-only restore + the sweep would DELETE these
echo "storage.objects rows in restored DB: $ROWS; media files on disk: $FILES"
echo "rows without a file: $NOFILE; files without a row: $NOROW"
rc=0
[ "$NOFILE" -eq 0 ] || { echo "FAIL: $NOFILE restored rows have no media file (ids below, max 10)"; comm -23 $W/rows $W/files | head -10; rc=1; }
if [ "$NOROW" -gt 0 ]; then
  echo "NOTE: $NOROW media files are newer than this backup. After a DB-only restore the sweep (draft expiry and media expiry) would delete them."
  echo "      Run ./restore-guard.sh on BEFORE starting the app after any restore, and off only after media and DB are reconciled."
fi
# guard check: while a restore is in progress the expiry must be quiesced. systemd cannot mask units installed in
# /etc/systemd/system, so the guard disables and verifies; the installed proof checks the same conditions capture needs.
if [ -e $BH_DATA/RESTORE-IN-PROGRESS ]; then
  if [ -x $BH_PROOF ]; then
    $BH_PROOF quiesced || { echo "FAIL: restore guard is ON but the media expiry is not quiesced (re-run ./restore-guard.sh on)"; rc=1; }
  else
    echo "FAIL: restore guard is ON but $BH_PROOF is not installed (deploy a HERO-16 release first)"; rc=1
  fi
fi
rm -rf $W
sudo -u postgres /usr/lib/postgresql/$PGV/bin/pg_ctl -D $D -m fast stop
rm -rf $D
[ $rc = 0 ] && echo "restore drill OK $(date -u +%FT%TZ)" || echo "restore drill FAILED"
exit $rc
