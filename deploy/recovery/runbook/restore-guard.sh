#!/usr/bin/env bash
# usage: restore-guard.sh on|capture|restore|off|status   (HERO-16; the supported recovery path for a DATABASE restore on this VPS)
# Every step holds the one maintenance lock ($BH_LOCK): a deploy, migration, rollback, account deletion or another restore step cannot run
# alongside, and if one is running the step refuses (wait for it, then run the step again).
#  on       opens a recovery session ($BH_PROOF begin writes the restore marker, root-only, holding the session id; it is the single
#           interlock): the app (beachhero.service), the sweep, draft expiry and media expiry are stopped; the expiry timer+service are
#           masked; an expiry mode of apply is forced to dry-run. While the marker exists the units are skipped (ConditionPathExists=!) and
#           refused (ExecStartPre=+ gate-check), and 60-deploy.sh, migrate.sh, rollback.sh, delete-account.sh and media-expiry-mode.sh apply
#           refuse.
#  capture  on the OLD primary, still running, BEFORE anything is restored: binds it to the recovery pin (same system identifier, data
#           directory, port and timeline; not behind its pgBackRest repository entry), FENCES the beachhero database (no new connection for any
#           role, the postgres superuser included; every session in it ended), and records the final WAL position once it is archived.
#           Refused (nothing fenced or recorded) for a source that is not the pinned primary or is unreachable.
#  restore  stops the fenced source, runs the pgBackRest restore (default target, captured timeline, --delta), starts and verifies.
#  off      $BH_PROOF release: proves the restore again, checks the installed guard and hooks are this release's, moves the pin, reopens the
#           database, removes the marker. Then the timers come back with the expiry mode still dry-run (or off): the next normal expiry run is
#           a dry run. Review it, then media-expiry-mode.sh apply (own approval; refused without a dry run logged after this release).
# Aborted incident (nothing restored): capture, then off on the untouched old primary: it proves itself (same timeline, past the final
#    position, fence in effect). Without a capture, off refuses by design.
# Whole-host restores (a Hostinger backup or snapshot of the VPS) are NOT supported: see deploy/recovery/runbook/README.md.
# Before HERO-16 is deployed ($BH_PROOF not installed and no pin): on/off/status keep the pre-HERO-16 behaviour and say so; capture/restore refuse.
. "$(dirname "$0")/lib.sh"; need_root
EXP=beachhero-media-expiry; ENVF=$BH_ETC/media-sweep.env
UNITS="beachhero beachhero-media-sweep beachhero-draft-expiry $EXP"
mode_now() { sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' $ENVF 2>/dev/null | tail -1; }
force_dry_run() { if [ "$(mode_now)" = apply ]; then sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=dry-run/' $ENVF; echo "expiry mode was apply: forced to dry-run"; fi; }
if [ ! -x $BH_PROOF ]; then
  [ ! -e "$BH_PIN" ] || { echo "FAIL: $BH_PIN exists but $BH_PROOF is missing (HERO-16 was installed here): reinstall it (60-deploy.sh); nothing changed"; exit 1; }
  maint_lock open
  NOTE="no restore proof available ($BH_PROOF not installed: HERO-16 not deployed): recovery stays manual"
  case "${1:-status}" in
    on)
      prev=$(mode_now)
      [ -e "$BH_MARKER" ] || { install -m 0600 /dev/null "$BH_MARKER"; echo "expiry-mode-before=${prev:-unset}" >"$BH_MARKER"; }
      force_dry_run
      systemctl stop $EXP.timer $EXP.service 2>/dev/null || true
      systemctl mask $EXP.timer $EXP.service
      echo "restore guard ON: sweep, draft-expiry and media-expiry disabled ($EXP timer+service stopped and masked)"; echo "$NOTE";;
    off)
      rm -f "$BH_MARKER"
      [ ! -e "$BH_MARKER" ] || { echo "FAIL: marker still present; expiry stays masked"; exit 1; }
      for u in beachhero-media-sweep beachhero-draft-expiry; do
        [ -e /etc/systemd/system/$u.service.d/restore-guard.conf ] || { echo "FAIL: $u has no restore-guard drop-in (run 60-deploy.sh); expiry stays masked"; exit 1; }
      done
      systemctl unmask $EXP.timer $EXP.service
      systemctl is-enabled $EXP.timer 2>&1 | grep -qx masked && { echo "FAIL: $EXP.timer still masked"; exit 1; }
      [ "$(mode_now)" != apply ] || { echo "FAIL: expiry mode is apply right after a restore; set it back with media-expiry-mode.sh dry-run"; systemctl mask $EXP.timer $EXP.service; exit 1; }
      systemctl enable --now $EXP.timer
      echo "restore guard OFF: guard check passed; $EXP.timer re-enabled in mode $(mode_now | grep . || echo 'unset (dry-run)')"; echo "$NOTE";;
    capture|restore) echo "FAIL: $NOTE"; exit 1;;
    status) if [ -e "$BH_MARKER" ]; then echo "ON ($(cat "$BH_MARKER"))"; else echo off; fi; echo "$NOTE"
      echo "$EXP.timer: $(systemctl is-enabled $EXP.timer 2>&1 || true) / $(systemctl is-active $EXP.timer 2>&1 || true)";;
    *) echo "usage: $0 on|capture|restore|off|status" >&2; exit 2;;
  esac
  exit 0
fi
units_stopped() {
  local u; for u in $UNITS; do ! systemctl is-active --quiet $u.service || { echo "FAIL: $u.service is still running; stop it first"; exit 1; }; done
}
case "${1:-status}" in
  on)
    maint_lock open
    for u in $UNITS; do
      grep -qs "gate-check" /etc/systemd/system/$u.service.d/restore-guard.conf || { echo "FAIL: $u has no restore-guard hook with gate-check (run 60-deploy.sh)"; exit 1; }
    done
    prev=$(mode_now)
    $BH_PROOF begin "${prev:-unset}"
    force_dry_run
    systemctl stop beachhero.service beachhero-media-sweep.timer beachhero-draft-expiry.timer $EXP.timer \
      beachhero-media-sweep.service beachhero-draft-expiry.service $EXP.service 2>/dev/null || true
    systemctl mask $EXP.timer $EXP.service
    echo "restore guard ON: app stopped; sweep, draft-expiry and media-expiry disabled ($EXP timer+service stopped and masked)."
    echo "NEXT, before anything is restored: ./restore-guard.sh capture (needs the old primary running; if it cannot run, there is no proof and the guard stays on)";;
  capture)
    maint_lock open; units_stopped
    $BH_PROOF capture;;
  restore)
    maint_lock open; units_stopped
    $BH_PROOF restore || { echo "FAIL: restore not proven complete; guard stays ON, app and expiry stay stopped (./restore-guard.sh status)"; exit 1; };;
  off)
    maint_lock open
    if [ ! -e "$BH_MARKER" ]; then echo "restore guard is not on"; $BH_PROOF gate-check; exit $?; fi
    $BH_PROOF release || { echo "FAIL: restore not proven or the installed guard is not this release's; guard stays ON, app and expiry stay stopped"; exit 1; }
    [ ! -e "$BH_MARKER" ] || { echo "FAIL: marker still present; expiry stays masked"; exit 1; }
    $BH_PROOF gate-check || { echo "FAIL: gate still closed; expiry stays masked"; exit 1; }
    [ "$(mode_now)" != apply ] || { echo "FAIL: expiry mode is apply right after a restore; set it back with media-expiry-mode.sh dry-run; expiry stays masked"; exit 1; }
    systemctl unmask $EXP.timer $EXP.service
    systemctl is-enabled $EXP.timer 2>&1 | grep -qx masked && { echo "FAIL: $EXP.timer still masked"; exit 1; }
    systemctl enable --now $EXP.timer beachhero-media-sweep.timer beachhero-draft-expiry.timer
    echo "restore guard OFF: restore proven, guard check passed; timers re-enabled ($EXP in mode $(mode_now | grep . || echo 'unset (dry-run)')). Start the app: systemctl start beachhero"
    echo "NEXT: the next expiry run (timer, or systemctl start $EXP.service) is a DRY RUN. Review its journal, then media-expiry-mode.sh apply if wanted";;
  status)
    if [ -e "$BH_MARKER" ]; then echo ON; else echo off; fi
    $BH_PROOF status
    echo "$EXP.timer: $(systemctl is-enabled $EXP.timer 2>&1 || true) / $(systemctl is-active $EXP.timer 2>&1 || true)";;
  *) echo "usage: $0 on|capture|restore|off|status" >&2; exit 2;;
esac
