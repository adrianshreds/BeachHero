#!/usr/bin/env bash
# usage: restore-guard.sh on|capture|restore|off|status   (HERO-16; the supported recovery path for a DATABASE restore on this VPS)
# Every step holds the one maintenance lock ($BH_LOCK): a deploy, migration, rollback, account deletion or another restore step cannot run
# alongside, and if one is running the step refuses (wait for it, then run the step again). Every step can be run again after an interruption.
#  on       first checks that a recovery could be released on this host ($BH_PROOF check-candidate: the installed proof is the release copy
#           and the unit hooks are installed); if not it refuses BEFORE opening a session or stopping anything and names the repair. Then it
#           opens a recovery session ($BH_PROOF begin writes the restore marker, root-only, holding the session id; it is the single
#           interlock), forces an expiry mode of apply to dry-run, stops the app (beachhero.service), the sweep, draft expiry and media expiry,
#           disables the media expiry timer (so it cannot come back at boot) and verifies all of that ($BH_PROOF quiesced). An interrupted on
#           is completed by running on again; capture, restore and off refuse until it is complete. While the marker exists the units are
#           skipped (ConditionPathExists=!) and refused (ExecStartPre=+ gate-check), and 60-deploy.sh, migrate.sh, rollback.sh,
#           delete-account.sh and media-expiry-mode.sh apply refuse. (The units live in /etc/systemd/system, where systemctl mask fails
#           with "File ... already exists", so the guard disables and verifies instead of masking.)
#  capture  on the OLD primary, still running, BEFORE anything is restored: binds it to the recovery pin (same system identifier, data
#           directory, port and timeline; not behind its pgBackRest repository entry), FENCES the beachhero database (no new connection for any
#           role, the postgres superuser included; every session in it ended), and records the final WAL position once it is archived.
#           Refused (nothing fenced or recorded) for a source that is not the pinned primary or is unreachable, or while on is incomplete.
#  restore  stops the fenced source, runs the pgBackRest restore (default target, captured timeline, --delta), starts and verifies.
#  off      refuses an expiry mode of apply first, then $BH_PROOF release: proves the restore again, checks the installed guard and hooks are
#           this release's and the expiry is quiesced, moves the pin, reopens the database, removes the marker and leaves "reopen pending"
#           ($BH_REOPEN). Then the three timers come back with the expiry mode still dry-run (or off) and each is verified enabled and active;
#           only then is reopen pending removed. If a timer does not come back, off fails, reopen pending stays (every runbook entry except
#           this script refuses and status shows it) and off is simply run again. The next normal expiry run is a dry run: review it, then
#           media-expiry-mode.sh apply (own approval). While the expiry hold record exists ($BH_EXP_HELD: a deploy HOLD or an operator
#           pause), off decides under the expiry lock and leaves the media expiry timer held (not enabled or started); resume it afterwards
#           with media-expiry-mode.sh resume.
# Aborted incident (nothing restored): capture, then off on the untouched old primary: it proves itself (same timeline, past the final
#    position, fence in effect). Without a capture, off refuses by design.
# Whole-host restores (a Hostinger backup or snapshot of the VPS) are NOT supported: see deploy/recovery/runbook/README.md.
# Before HERO-16 is deployed ($BH_PROOF not installed and no pin): on/off/status keep the pre-HERO-16 behaviour and say so; capture/restore refuse.
. "$(dirname "$0")/lib.sh"; need_root
EXP=beachhero-media-expiry; ENVF=$BH_ETC/media-sweep.env
UNITS="beachhero beachhero-media-sweep beachhero-draft-expiry $EXP"
TIMERS="$EXP.timer beachhero-media-sweep.timer beachhero-draft-expiry.timer"
mode_now() { sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' $ENVF 2>/dev/null | tail -1; }
force_dry_run() { if [ "$(mode_now)" = apply ]; then sed -i 's/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=dry-run/' $ENVF; echo "expiry mode was apply: forced to dry-run"; fi; }
unit_state() { systemctl "$1" "$2" 2>/dev/null || true; }
# exp_timer_paused: the media expiry timer is verified paused only when it answers disabled AND inactive (or failed). Neither the hold record
# nor the mode says the timer is stopped, and the record alone never says the mode is non-deleting (lib.sh exp_mode_verdict does): callers
# report hold, mode and timer separately (sets EXP_E, EXP_A).
exp_timer_paused() { EXP_E=$(unit_state is-enabled $EXP.timer); EXP_A=$(unit_state is-active $EXP.timer)
  case "$EXP_E/$EXP_A" in disabled/inactive|disabled/failed) return 0;; esac; return 1; }
# exp_incomplete_hold: the hold record exists but the effective mode is NOT verified non-deleting (lib.sh exp_mode_verdict: apply, an
# unrecognised value, an unsafe or unreadable file). The record only records the intent; it does not block deletion, so nothing here calls
# it non-deleting. Reported, never repaired here (a later operator decision is not undone): the operator lowers the mode, then pauses again.
exp_incomplete_hold() {   # prefix; uses EXP_E/EXP_A (exp_timer_paused) and the exp_mode_verdict variables
  local p=0; case "$EXP_E/$EXP_A" in disabled/inactive|disabled/failed) p=1;; esac
  echo "$1expiry hold record is in place ($BH_EXP_HELD) but INCOMPLETE: deleting runs are NOT verified blocked ($BH_EXP_ENV mode: $EXP_MODE_TXT). $EXP.timer: is-enabled ${EXP_E:-no answer}, is-active ${EXP_A:-no answer}$([ $p = 1 ] && echo ' (disabled and inactive, but a manual start may DELETE)' || echo ': NOT verified paused, a scheduled, boot or manual start may DELETE')${2:-}"
  echo "NEXT: deletion is NOT verified off: run 'media-expiry-mode.sh dry-run', then 'media-expiry-mode.sh pause' until it says paused (the hold record is kept as it is)"
}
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
      systemctl disable $EXP.timer
      [ "$(unit_state is-active $EXP.timer)" != active ] && [ "$(unit_state is-active $EXP.service)" != active ] && [ "$(unit_state is-enabled $EXP.timer)" != enabled ] \
        && [ "$(mode_now)" != apply ] || { echo "FAIL: restore guard ON but $EXP is not stopped and disabled, or the mode is apply: run on again"; exit 1; }
      echo "restore guard ON: sweep, draft-expiry and media-expiry disabled ($EXP timer+service stopped, timer disabled)"; echo "$NOTE";;
    off)
      # the effective mode first (lib.sh exp_mode_verdict): apply, an unrecognised value or an unsafe file refuses before anything changes
      MV=0; exp_mode_verdict || MV=$?
      if [ $MV != 0 ]; then
        G=$({ [ -e "$BH_MARKER" ] || [ -L "$BH_MARKER" ]; } && echo "restore guard stays ON" || echo "the restore guard was not on")
        if exp_held; then exp_timer_paused || true; exp_incomplete_hold "FAIL: nothing changed ($G); the "
        elif [ $MV = 1 ]; then echo "FAIL: expiry mode is apply; set it back with media-expiry-mode.sh dry-run, then off again; nothing changed ($G)"
        else echo "FAIL: expiry mode is NOT verified non-deleting ($EXP_MODE_TXT); set it with media-expiry-mode.sh dry-run, then off again; nothing changed ($G)"; fi
        exit 1
      fi
      for u in beachhero-media-sweep beachhero-draft-expiry; do
        [ -e /etc/systemd/system/$u.service.d/restore-guard.conf ] || { echo "FAIL: $u has no restore-guard drop-in (run 60-deploy.sh); guard stays ON"; exit 1; }
      done
      rm -f "$BH_MARKER"
      [ ! -e "$BH_MARKER" ] || { echo "FAIL: marker still present; expiry stays disabled"; exit 1; }
      exp_lock || { echo "FAIL: the expiry lock $BH_EXP_LOCK is busy (pause or resume running); $EXP.timer not started: run off again"; exit 1; }
      # hold, effective mode and timer read together under the expiry lock, each reported for what it is
      MV=0; exp_mode_verdict || MV=$?
      if exp_held; then
        if [ $MV != 0 ]; then exp_timer_paused || true; exp_incomplete_hold "restore guard OFF: guard check passed (marker removed); the "; exp_unlock; echo "$NOTE"; exit 1
        elif exp_timer_paused; then echo "restore guard OFF: guard check passed; $EXP.timer stays held (expiry hold record $BH_EXP_HELD): $EXP_E/$EXP_A, mode $EXP_MODE_TXT: media-expiry-mode.sh resume$(exp_resume_note)"
        else echo "restore guard OFF: guard check passed; expiry hold in place (record $BH_EXP_HELD, mode $EXP_MODE_TXT, read under the expiry lock): every future run is non-deleting, but $EXP.timer is NOT verified paused (is-enabled: ${EXP_E:-no answer}, is-active: ${EXP_A:-no answer}): run media-expiry-mode.sh pause until it says paused"; fi
        exp_unlock; echo "$NOTE"; exit 0; fi
      [ $MV = 0 ] || { exp_unlock; echo "FAIL: expiry mode is NOT verified non-deleting ($EXP_MODE_TXT); $EXP.timer not started: set it with media-expiry-mode.sh dry-run, then off again"; exit 1; }
      systemctl enable --now $EXP.timer; exp_unlock
      [ "$(unit_state is-enabled $EXP.timer)" = enabled ] && [ "$(unit_state is-active $EXP.timer)" = active ] || { echo "FAIL: $EXP.timer is not enabled and active; run off again"; exit 1; }
      echo "restore guard OFF: guard check passed; $EXP.timer re-enabled in mode $EXP_MODE_TXT"; echo "$NOTE";;
    capture|restore) echo "FAIL: $NOTE"; exit 1;;
    status) if [ -e "$BH_MARKER" ]; then echo "ON ($(cat "$BH_MARKER"))"; else echo off; fi; echo "$NOTE"
      echo "$EXP.timer: $(unit_state is-enabled $EXP.timer) / $(unit_state is-active $EXP.timer)";;
    *) echo "usage: $0 on|capture|restore|off|status" >&2; exit 2;;
  esac
  exit 0
fi
units_stopped() {
  local u; for u in $UNITS; do ! systemctl is-active --quiet $u.service || { echo "FAIL: $u.service is still running: run ./restore-guard.sh on again"; exit 1; }; done
}
# Bring the three timers back and verify each (reopen pending exists, the marker is gone). Idempotent: off runs it again after a failure.
# The decision for the media expiry timer is made under the expiry lock: while the expiry hold record exists it stays held (not enabled or
# started) and only the other two timers are brought back; 'media-expiry-mode.sh resume' brings it back afterwards.
timers_back() {
  local t bad="" tt=$TIMERS
  $BH_PROOF gate-check || { echo "FAIL: gate closed; timers not started; reopen still pending ($BH_REOPEN): fix the cause, then ./restore-guard.sh off again"; exit 1; }
  [ "$(mode_now)" != apply ] || { echo "FAIL: expiry mode is apply right after a restore; set it back with media-expiry-mode.sh dry-run, then ./restore-guard.sh off again; timers not started, reopen still pending"; exit 1; }
  exp_lock || { echo "FAIL: the expiry lock $BH_EXP_LOCK is busy (pause or resume running); timers not started, reopen still pending: ./restore-guard.sh off again"; exit 1; }
  local mv=0; exp_mode_verdict || mv=$?
  [ $mv = 0 ] || { exp_unlock; echo "FAIL: expiry mode is $([ $mv = 1 ] && echo apply || echo "NOT verified non-deleting ($EXP_MODE_TXT)") right after a restore; set it back with media-expiry-mode.sh dry-run, then ./restore-guard.sh off again; timers not started, reopen still pending"; exit 1; }
  if exp_held; then tt="beachhero-media-sweep.timer beachhero-draft-expiry.timer"; EXP_KEPT=1; echo "note: $EXP.timer stays held (expiry hold record $BH_EXP_HELD); resume it after off with media-expiry-mode.sh resume"; fi
  systemctl enable --now $tt || echo "WARNING: systemctl enable --now did not succeed for every timer; checking each"
  exp_unlock
  for t in $tt; do
    [ "$(unit_state is-enabled $t)" = enabled ] && [ "$(unit_state is-active $t)" = active ] || bad="$bad $t($(unit_state is-enabled $t)/$(unit_state is-active $t))"
  done
  [ -z "$bad" ] || { echo "FAIL: timers not back:$bad. Reopen still pending ($BH_REOPEN): deploys, migrations, rollbacks, account deletion and expiry apply stay refused. Fix the cause, then ./restore-guard.sh off again"; exit 1; }
  reopened_record || { echo "FAIL: could not write the reopening record in $BH_STATE; reopen still pending ($BH_REOPEN): ./restore-guard.sh off again"; exit 1; }
  rm -f "$BH_REOPEN"
  RESUMED=$tt
}
# The reopening is complete only now (database reopened by release, every timer verified back): record when, root-only and atomically, as
# $BH_STATE/reopened.<session>. media-expiry-mode.sh apply accepts only a dry-run inventory completed after it.
reopened_record() {
  local s e t
  s=$(sed -n 's/^session=//p' "$BH_REOPEN" 2>/dev/null | head -1)
  [[ $s =~ ^[0-9a-f]{32}$ ]] || { echo "FAIL: $BH_REOPEN names no valid session" >&2; return 1; }
  e=$(date -u +%s); t=$(mktemp "$BH_STATE/.reopened.XXXXXX") || return 1
  if printf 'format=beachhero-reopened-v1\nsession=%s\nreopened_epoch=%s\nreopened_at=%s\n' "$s" "$e" "$(date -u -d "@$e" +%FT%TZ)" >"$t" \
     && chmod 0400 "$t" && mv -f "$t" "$BH_STATE/reopened.$s"; then
    echo "reopening recorded: session $s at $(date -u -d "@$e" +%FT%TZ) (expiry apply needs a dry-run inventory completed after this)"
  else rm -f "$t"; return 1; fi
}
case "${1:-status}" in
  on)
    maint_lock open
    for u in $UNITS; do
      grep -qs "gate-check" /etc/systemd/system/$u.service.d/restore-guard.conf || { echo "FAIL: $u has no restore-guard hook with gate-check (run 60-deploy.sh); nothing was stopped"; exit 1; }
    done
    if [ ! -e "$BH_MARKER" ] && ! $BH_PROOF check-candidate; then
      echo "FAIL: restore guard NOT turned on: a recovery could not be released with the release in place (above). Nothing was stopped or changed."
      echo "REPAIR (the database must be up, as capture needs it anyway), then run on again:"
      echo "  - ./rollback.sh <release> to a retained release whose deploy/recovery/restore-proof.sh is byte-identical to $BH_PROOF:"
      for r in "$BH_HOME"/releases/*; do cmp -s "$r/deploy/recovery/restore-proof.sh" "$BH_PROOF" 2>/dev/null && echo "      $(basename "$r")"; done
      echo "  - or deploy a HERO-16 release with 60-deploy.sh (it installs the proof and hooks of that release)."
      exit 1
    fi
    prev=$(mode_now)
    $BH_PROOF begin "${prev:-unset}"
    force_dry_run
    systemctl stop beachhero.service beachhero-media-sweep.timer beachhero-draft-expiry.timer $EXP.timer \
      beachhero-media-sweep.service beachhero-draft-expiry.service $EXP.service 2>/dev/null || true
    systemctl disable $EXP.timer || true
    units_stopped
    $BH_PROOF quiesced || { echo "FAIL: restore guard is ON (marker written) but not complete: run ./restore-guard.sh on again; capture, restore and off refuse until it completes"; exit 1; }
    echo "restore guard ON: app stopped; sweep, draft-expiry and media-expiry stopped ($EXP timer disabled, mode $(mode_now | grep . || echo 'unset (dry-run)'))."
    echo "NEXT, before anything is restored: ./restore-guard.sh capture (needs the old primary running; if it cannot run, there is no proof and the guard stays on)";;
  capture)
    maint_lock open; units_stopped
    $BH_PROOF capture;;
  restore)
    maint_lock open; units_stopped
    $BH_PROOF restore || { echo "FAIL: restore not proven complete; guard stays ON, app and expiry stay stopped (./restore-guard.sh status)"; exit 1; };;
  off)
    maint_lock open
    if [ -e "$BH_MARKER" ] || [ -L "$BH_MARKER" ]; then
      [ "$(mode_now)" != apply ] || { echo "FAIL: expiry mode is apply; set it back with media-expiry-mode.sh dry-run, then off again; guard stays ON"; exit 1; }
      $BH_PROOF release || { echo "FAIL: restore not proven, the installed guard is not this release's, or the expiry is not quiesced; guard stays ON, app and expiry stay stopped"; exit 1; }
      [ ! -e "$BH_MARKER" ] || { echo "FAIL: marker still present; timers stay stopped"; exit 1; }
    elif [ ! -e "$BH_REOPEN" ] && [ ! -L "$BH_REOPEN" ]; then
      echo "restore guard is not on and no release is pending"; $BH_PROOF gate-check
      # nothing to bring back: report the hold, the EFFECTIVE mode and the timer, read together under the expiry lock; a record alone is
      # never proof of a non-deleting mode (a pause whose mode write failed leaves an INCOMPLETE hold: exit 1, nothing changed here)
      LK=0; exp_lock && LK=1
      HELD=0; exp_held && HELD=1; MV=0; exp_mode_verdict || MV=$?; P=0; exp_timer_paused && P=1
      [ $LK = 1 ] && exp_unlock
      LKN=$([ $LK = 1 ] || echo " (read without the expiry lock: it stayed busy)")
      if [ $HELD = 1 ]; then
        [ $MV = 0 ] || { exp_incomplete_hold "" "$LKN"; exit 1; }
        if [ $P = 1 ]; then echo "$EXP.timer is held (expiry hold record $BH_EXP_HELD): $EXP_E/$EXP_A, mode $EXP_MODE_TXT$LKN; media-expiry-mode.sh resume brings it back"
        else echo "expiry hold in place (record $BH_EXP_HELD, mode $EXP_MODE_TXT$LKN): every future run is non-deleting, but $EXP.timer is NOT verified paused (is-enabled: ${EXP_E:-no answer}, is-active: ${EXP_A:-no answer}): run media-expiry-mode.sh pause until it says paused"; fi
        exit 0
      fi
      [ "$(unit_state is-enabled $EXP.timer)" = enabled ] || { echo "FAIL: $EXP.timer is $(unit_state is-enabled $EXP.timer), not enabled (enable it after review: systemctl enable --now $EXP.timer)"; exit 1; }
      [ $MV != 2 ] || { echo "FAIL: $EXP.timer is enabled, but the expiry mode is NOT verified non-deleting ($EXP_MODE_TXT): set it with media-expiry-mode.sh dry-run"; exit 1; }
      exit 0
    else echo "resuming: reopen pending ($BH_REOPEN): bringing the timers back"; fi
    EXP_KEPT=0; RESUMED=""
    timers_back
    # name what was really resumed; the expiry hold may have been in place before (kept) or a pause may have landed after the give-back.
    # The hold (non-deleting mode) and the timer's actual state are reported separately, read together under the expiry lock (a pause in
    # its locked part finishes first); "PAUSED" only when the timer answers disabled and inactive.
    LK=0; exp_lock && LK=1
    HELD=0; exp_held && HELD=1; P=0; exp_timer_paused && P=1; MV=0; exp_mode_verdict || MV=$?; M=$EXP_MODE_V; [ "$M" != unset ] || M='unset (dry-run)'
    [ $LK = 1 ] && exp_unlock
    RD="${RESUMED// /, }"; LKN=$([ $LK = 1 ] || echo " (read without the expiry lock: it stayed busy)")
    if [ $HELD = 1 ] && [ $MV != 0 ]; then
      exp_incomplete_hold "restore guard OFF: restore proven, guard check passed; timers resumed (enabled and active): $RD. Start the app: systemctl start beachhero. But the " "$LKN"
      exit 1
    elif [ $HELD = 1 ] && [ $P = 1 ]; then
      echo "restore guard OFF: restore proven, guard check passed; timers resumed (enabled and active): $RD. $EXP.timer stays PAUSED by the expiry hold ($BH_EXP_HELD: $(head -1 "$BH_EXP_HELD" 2>/dev/null | head -c 200))$([ "$EXP_KEPT" = 0 ] && echo ", put in place after it was resumed"): $EXP_E/$EXP_A, mode $M$LKN. Start the app: systemctl start beachhero"
      echo "NEXT: expiry stays paused until 'media-expiry-mode.sh resume' (an explicit decision); its first run after that is a DRY RUN. Review its journal, then media-expiry-mode.sh apply if wanted"
    elif [ $HELD = 1 ]; then
      echo "restore guard OFF: restore proven, guard check passed; timers resumed (enabled and active): $RD. Expiry hold: in place ($BH_EXP_HELD: $(head -1 "$BH_EXP_HELD" 2>/dev/null | head -c 200)), mode $M: every future expiry run is non-deleting. $EXP.timer: is-enabled ${EXP_E:-no answer}, is-active ${EXP_A:-no answer}: NOT verified paused, it may still start dry-run inventories$LKN. Start the app: systemctl start beachhero"
      echo "NEXT: expiry is NOT verified paused; run 'media-expiry-mode.sh pause' again (safe to repeat) until it says paused; deletion stays off while the hold is in place"
    elif [ $MV = 0 ]; then
      echo "restore guard OFF: restore proven, guard check passed; timers resumed (enabled and active): $RD ($EXP in mode $M; $EXP.timer $EXP_E/$EXP_A)$LKN. Start the app: systemctl start beachhero"
      echo "NEXT: the next expiry run (timer, or systemctl start $EXP.service) is a DRY RUN. Review its journal, then media-expiry-mode.sh apply if wanted"
    else
      echo "restore guard OFF: restore proven, guard check passed; timers resumed (enabled and active): $RD; but $EXP mode is $EXP_MODE_TXT, changed after the timers were verified ($EXP.timer $EXP_E/$EXP_A)$LKN. Start the app: systemctl start beachhero"
      echo "NEXT: the next expiry run is NOT verified a dry run$([ $MV = 1 ] && echo ': it may DELETE (a later apply is left as it is)'); back to non-deleting: media-expiry-mode.sh dry-run"
      [ $MV = 1 ] || exit 1
    fi;;
  status)
    if [ -e "$BH_MARKER" ]; then echo ON; elif [ -e "$BH_REOPEN" ]; then echo "OFF PENDING: timers not verified back; run ./restore-guard.sh off again"; else echo off; fi
    $BH_PROOF status
    for t in $TIMERS; do echo "$t: $(unit_state is-enabled $t) / $(unit_state is-active $t)"; done;;
  *) echo "usage: $0 on|capture|restore|off|status" >&2; exit 2;;
esac
