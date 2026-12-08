#!/usr/bin/env bash
# ONE-COMMAND APP ROLLBACK: switch to the newest older release and restart. Usage: sudo ./rollback.sh   (or  ./rollback.sh <release-dir-name>)
# Reports success only under the rollback success contract in lib.sh (link switched, restart ok, the app runs the target, a complete bounded 200).
# Otherwise it returns to the release that was current (only when that one carries the installed proof) and verifies it the same way (exit 1);
# exit 2 with the observed state and the next step when neither is verified.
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
# done only under the rollback success contract in lib.sh: link switched, restart ok, the app runs the target, a complete bounded 200
if link_release "$TARGET" && start_release; then echo "rolled back and healthy (restart ok, running $SW_SERVING, complete HTTP 200)"; exit 0; fi
echo "ROLLBACK TARGET NOT VERIFIED: $TARGET"; echo "  $(switch_state)"; journalctl -u beachhero -n 20 --no-pager || true
# Return to the release that was current, but only when it is compatible with the installed guard (the same pairing rule as above);
# the installed proof and hooks were never changed by this script, so nothing else needs putting back.
if [ -z "$CUR" ] || [ ! -d "$CUR" ]; then echo "ROLLBACK FAILED: no previously current release to return to; current -> $(readlink -f $BH_HOME/current), treat the site as DOWN. Next: deploy a known-good paired release with 60-deploy.sh"; exit 2; fi
if [ -e "$BH_PIN" ] && ! cmp -s "$CUR/deploy/recovery/restore-proof.sh" "$BH_PROOF"; then
  echo "ROLLBACK FAILED: the previously current $CUR does not carry the installed restore proof, so it is not returned to; current -> $(readlink -f $BH_HOME/current), treat the site as DOWN. Next: ./rollback.sh <name of a paired release> or 60-deploy.sh"; exit 2
fi
echo "returning to the previously current release: $CUR"
if link_release "$CUR" && start_release; then echo "RETURNED: $CUR is current again, running and healthy (verified); the rollback to $TARGET did not happen (exit 1)"; exit 1; fi
journalctl -u beachhero -n 20 --no-pager || true
echo "ROLLBACK FAILED: neither $TARGET nor the previously current $CUR was verified running and serving; treat the site as DOWN."
echo "  return $(switch_state)"
echo "  Next: read the journal above; ./rollback.sh <name of another paired release> or 60-deploy.sh with a known-good paired release"
exit 2
