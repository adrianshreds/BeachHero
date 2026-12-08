#!/usr/bin/env bash
# ONE-COMMAND APP ROLLBACK: switch to the newest older release and restart. Usage: sudo ./rollback.sh   (or  ./rollback.sh <release-dir-name>)
# Reports success only after the target answers 200. If it does not, it returns to the release that was current (only when that one carries the
# installed proof) and health-checks it (exit 1 when back and healthy); exit 2 with the next step when neither answers 200.
# Database migrations are forward-only: this rolls CODE back only. DNS rollback is separate (DNS-CUTOVER.md).
# HERO-16: takes the one maintenance lock, refuses while the restore marker exists or the startup gate is closed, and only switches to a release
# whose deploy/recovery/restore-proof.sh is byte-identical to the installed guard (restore-proof.sh release requires that pair).
. "$(dirname "$0")/lib.sh"; need_root; maint_lock
CUR=$(readlink -f $BH_HOME/current)
if [ -n "${1:-}" ]; then TARGET=$BH_HOME/releases/$1; else TARGET=$(ls -1dt $BH_HOME/releases/* | grep -vxF "$CUR" | head -1); fi
[ -d "${TARGET:-}" ] || { echo "no older release to roll back to"; exit 1; }
if [ -e "$BH_PIN" ]; then
  cmp -s "$TARGET/deploy/recovery/restore-proof.sh" "$BH_PROOF" || { echo "REFUSED: $TARGET does not carry the installed restore proof ($BH_PROOF); pick a release that does (./rollback.sh <name>) or deploy one with 60-deploy.sh"; exit 1; }
fi
echo "rolling back: $CUR -> $TARGET"
ln -sfn "$TARGET" $BH_HOME/current.new && mv -T $BH_HOME/current.new $BH_HOME/current
systemctl restart beachhero || true
app_healthy && { echo "rolled back and healthy"; exit 0; }
echo "ROLLBACK TARGET NOT HEALTHY: $TARGET (last code $HEALTH_LAST)"; journalctl -u beachhero -n 20 --no-pager || true
# Return to the release that was current, but only when it is compatible with the installed guard (the same pairing rule as above);
# the installed proof and hooks were never changed by this script, so nothing else needs putting back.
if [ -z "$CUR" ] || [ ! -d "$CUR" ]; then echo "ROLLBACK FAILED: no previously current release to return to; the site is DOWN on $TARGET. Next: deploy a known-good paired release with 60-deploy.sh"; exit 2; fi
if [ -e "$BH_PIN" ] && ! cmp -s "$CUR/deploy/recovery/restore-proof.sh" "$BH_PROOF"; then
  echo "ROLLBACK FAILED: the previously current $CUR does not carry the installed restore proof, so it is not returned to; the site is DOWN on $TARGET. Next: ./rollback.sh <name of a paired release> or 60-deploy.sh"; exit 2
fi
echo "returning to the previously current release: $TARGET -> $CUR"
ln -sfn "$CUR" $BH_HOME/current.new && mv -T $BH_HOME/current.new $BH_HOME/current
systemctl restart beachhero || true
app_healthy && { echo "RETURNED: $CUR is current again and healthy; the rollback to $TARGET did not happen (exit 1)"; exit 1; }
journalctl -u beachhero -n 20 --no-pager || true
echo "ROLLBACK FAILED: neither $TARGET nor the previously current $CUR answered 200 (last code $HEALTH_LAST); current is $CUR and the site is DOWN."
echo "  Next: read the journal above; ./rollback.sh <name of another paired release> or 60-deploy.sh with a known-good paired release"
exit 2
