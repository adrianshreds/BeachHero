#!/usr/bin/env bash
# usage: media-expiry-mode.sh status | dry-run | off | apply | pause | resume
# The supported way to change BEACHHERO_MEDIA_EXPIRY in /etc/beachhero/media-sweep.env (unset = dry-run). The only other writer is the expiry
# hold (lib.sh exp_hold_enforce: a deploy safety HOLD or 'pause'), which only ever lowers apply to dry-run.
# apply (turns published-media deletion on) needs its own approval flag, prints the recent dry-run journal first, and refuses during a restore.
# HERO-16: apply takes the one maintenance lock, refuses while the restore marker exists or the startup gate is closed, and needs a COMPLETED
# dry-run inventory of the expiry unit: a run of $U (one systemd invocation, from the journal's trusted _SYSTEMD_UNIT and
# _SYSTEMD_INVOCATION_ID fields) that printed its start banner and its "Media expiry dry run inventory complete (invocation <id>)" line
# after the reference time. The reference is the last COMPLETE reopening (restore-guard.sh off writes reopened.<session> only once every
# timer is verified back) when a restore was ever released, else 7 days ago (first activation). Not accepted: no history, off-mode runs,
# a banner without its completion line (crash, database error), a completion line outside a unit invocation, and runs from before the
# reopening. Accepted: a completed inventory that reported overdue items or a tripwire refusal (shown for review). apply also takes the
# expiry lock and REFUSES while the expiry hold record exists ($BH_EXP_HELD): resume first. Every apply refusal changes nothing and reports the
# effective mode and timer read under the expiry lock (a record whose mode is not verified is an INCOMPLETE hold: dry-run, then pause).
# pause: the supported operator pause, also during a deploy, HOLD or restore (it takes only the expiry lock, never the maintenance lock).
#   Under the expiry lock it writes the hold record (prior enablement and mode, a random hold_id), lowers apply to dry-run and verifies it, then disables and
#   stops the timer and verifies that. Because every automatic give-back of the timer decides inside the same lock and refuses while the
#   record exists, a pause is never undone by a deploy, whether it lands before the give-back or after it (it then waits for the lock).
#   It reports what it observed; it says "paused" only when the record, the non-deleting mode and the disabled, inactive timer are verified
#   AND the expiry service is verified inactive: a run already in flight keeps the mode it started with, so pause then waits for it (up to
#   BH_EXPIRY_WAIT, default 300 s, outside the expiry lock, never interrupting it). Still active or unknown: "INCOMPLETE" (exit 3), saying
#   that scheduled starts are blocked and an existing run may still be in flight; run pause again until it says "paused".
#   After the wait it takes the expiry lock again and decides there, changing nothing: "paused" (exit 0) needs the SAME hold (its hold_id),
#   the timer still disabled and inactive, a non-deleting mode and the service verified inactive. A resume or a newer hold during the wait:
#   "SUPERSEDED" (exit 4), reporting the current state; the old command never writes or claims the hold back. FAIL before the wait: exit 1.
#   Unknown answers are retried within the one BH_EXPIRY_WAIT budget (lib.sh exp_svc_settle), not on top of it; the budget bounds the retries,
#   not one slow systemctl call already running, nor the expiry lock waits (BH_EXP_LOCK_WAIT). BH_EXPIRY_WAIT is read as decimal seconds
#   (08 = 8) before anything changes; any other value waits the default 300 s and says so.
#   The mode is always the EFFECTIVE one (lib.sh exp_mode_verdict: dry-run, off or unset verified; apply, an unrecognised value or an
#   unsafe or unreadable file is never called non-deleting). A record whose mode is not verified is an INCOMPLETE hold: kept, reported, and
#   fixed with '$0 dry-run' then pause again.
# resume: the ONLY way to clear the hold. It takes the maintenance lock (refused while the restore marker exists, a reopening is pending or
#   the startup gate is closed) and the expiry lock, REFUSES while the mode is apply or not verified non-deleting, restores the enablement the record names (enabled, or
#   start only), verifies it, and only then removes the record. The mode stays non-deleting: deletion again needs 'apply' (own approval and a
#   completed dry-run inventory since the last reopening).
. "$(dirname "$0")/lib.sh"; need_root
F=$BH_EXP_ENV; U=beachhero-media-expiry.service; T=beachhero-media-expiry.timer
cur() { sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' $F 2>/dev/null | tail -1; }
setmode() { [ -e $F ] || { echo "FAIL: $F missing (run 40-service.sh)"; exit 1; }
  grep -q '^BEACHHERO_MEDIA_EXPIRY=' $F && sed -i "s/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=$1/" $F || echo "BEACHHERO_MEDIA_EXPIRY=$1" >>$F
  chown root:root $F; chmod 0600 $F;   # holds the bh_sweep DB password: root-only (systemd reads EnvironmentFile as root); never readable by the app user
  [ "$(stat -c '%a %U:%G' $F)" = '600 root:root' ] || { echo "FAIL: $F is not 600 root:root"; exit 1; }; echo "BEACHHERO_MEDIA_EXPIRY=$(cur)  ($(stat -c '%a %U:%G' $F))"; }
case "${1:-status}" in
  status) exp_mode_verdict || true; echo "mode: $EXP_MODE_TXT"; systemctl list-timers beachhero-media-expiry.timer --no-pager | head -3;;
  dry-run|off) setmode "$1"; echo "applies from the next run (each run reads the file fresh)";;
  apply)
    [ "${BH_MEDIA_EXPIRY_APPLY_APPROVED:-}" = yes-adrian-approved ] || { echo "REFUSED: turning deletion on needs BH_MEDIA_EXPIRY_APPLY_APPROVED=yes-adrian-approved (only after the Lead confirms Adrian's go, and after the dry-run journal below was reviewed)"; exit 1; }
    maint_lock
    [ -x "$BH_PROOF" ] || { echo "REFUSED: $BH_PROOF missing (run 60-deploy.sh)"; exit 1; }
    exp_lock || { echo "REFUSED: another expiry change holds $BH_EXP_LOCK (pause, resume or a deploy giving the timer back); nothing was changed"; exit 1; }
    # every refusal below says what it OBSERVED: the effective mode (lib.sh exp_mode_verdict) and the timer, read under the expiry lock. A hold
    # record alone does not block deletion (a pause whose mode write failed leaves an INCOMPLETE hold), and a refusal changes nothing.
    MV=0; exp_mode_verdict || MV=$?; e=$(systemctl is-enabled $T 2>/dev/null || true); a=$(systemctl is-active $T 2>/dev/null || true)
    SEEN="mode $EXP_MODE_TXT, read under the expiry lock; $T is-enabled ${e:-no answer}, is-active ${a:-no answer}"
    if exp_held; then
      # the record text is an optional excerpt: a failed or empty read must not end this refusal (exit 1 and the observed state below stay)
      REC=$(head -c 300 "$BH_EXP_HELD" 2>/dev/null | head -1) || REC=""
      [ -n "$REC" ] || REC="record present, its text unreadable or empty"
      if [ $MV = 0 ]; then echo "REFUSED: the expiry hold is in place ($BH_EXP_HELD: $REC); this command changed nothing ($SEEN). Resume first ('$0 resume', after the cause is fixed), then apply"
      else
        case "$e/$a" in disabled/inactive|disabled/failed) SEEN="$SEEN: disabled and inactive, but a manual start may DELETE";; *) SEEN="$SEEN: NOT verified paused, a scheduled, boot or manual start may DELETE";; esac
        echo "REFUSED: the expiry hold record is in place ($BH_EXP_HELD: $REC) but INCOMPLETE: deleting runs are NOT verified blocked ($SEEN). This command changed nothing$([ $MV = 1 ] && echo ': deletion is already selected and this refusal does not turn it off'). Run '$0 dry-run', then '$0 pause' until it says paused; resume and apply only after that"
      fi
      exit 1
    fi
    # The restore release records (restore-proof.sh, root 0700) and their reopening records (restore-guard.sh off). No release is the
    # normal first activation. A record that cannot be read, or a release without its reopening record, refuses.
    RECS=()
    if [ -e "$BH_STATE" ]; then
      [ -d "$BH_STATE" ] && [ -r "$BH_STATE" ] && [ -x "$BH_STATE" ] || { echo "REFUSED: cannot read $BH_STATE (restore release records)"; exit 1; }
      shopt -s nullglob; RECS=("$BH_STATE"/released.*); shopt -u nullglob
    fi
    REF=""
    if [ ${#RECS[@]} -gt 0 ]; then
      for r in "${RECS[@]}"; do
        s=${r##*/released.}; o=$BH_STATE/reopened.$s
        [ -f "$o" ] && [ ! -L "$o" ] && [ "$(sed -n 's/^format=//p' "$o" 2>/dev/null | head -1)" = beachhero-reopened-v1 ] \
          && [ "$(sed -n 's/^session=//p' "$o" | head -1)" = "$s" ] \
          || { echo "REFUSED: the restore release of session $s has no complete reopening record ($o): restore-guard.sh off did not verify every timer back for it; nothing was changed ($SEEN)"; exit 1; }
        e=$(sed -n 's/^reopened_epoch=//p' "$o" | head -1)
        [[ $e =~ ^[0-9]{9,11}$ ]] || { echo "REFUSED: unreadable reopening record $o"; exit 1; }
        [ -n "$REF" ] && [ "$REF" -ge "$e" ] || REF=$e
      done
      REFTXT="the last complete reopening ($(date -u -d "@$REF" +%FT%TZ))"
      REF=$((REF + 1))   # whole seconds: a run that started in the same second as the reopening does not count
    else
      REF=$(( $(date -u +%s) - 7 * 86400 )); REFTXT="the last 7 days (no restore release recorded: first activation)"
      echo "no restore release recorded: first activation (a completed dry-run inventory from the last 7 days is required)"
    fi
    [ "$(timedatectl show -p NTPSynchronized --value)" = yes ] || { echo "REFUSED: clock not NTP-synchronised"; exit 1; }
    DONE_RE='^Media expiry dry run inventory complete \(invocation [0-9a-f]{32}\): '
    # the first step names the mode as read under the lock: only dry-run (or unset) makes the next run an inventory
    case $MV/$EXP_MODE_V in
      0/dry-run|0/unset) RUN1="Run one (systemctl start $U; $SEEN)";;
      0/off) RUN1="The mode is off ($SEEN): an off-mode run is an overdue check only, not an inventory. Set '$0 dry-run' first, then run one (systemctl start $U)";;
      1/*) RUN1="The mode is ALREADY apply ($SEEN): a start may DELETE and this refusal does not turn it off. Set '$0 dry-run' first, then run one (systemctl start $U)";;
      *) RUN1="The mode is NOT verified non-deleting ($SEEN). Set '$0 dry-run' first, then run one (systemctl start $U)";;
    esac
    NODRY="REFUSED: no completed expiry dry-run inventory from $U since $REFTXT. An off-mode run, a start banner without its completion line or a run from before that time does not count. $RUN1, check that it ends with 'Media expiry dry run inventory complete', review it, then apply again"
    # newest first; each candidate's own invocation (trusted journal field) must have started after the reference time and finished its inventory
    IDS=$(journalctl _SYSTEMD_UNIT=$U --since "@$REF" --no-pager -o cat 2>/dev/null | grep -E "$DONE_RE" | sed -E 's/^Media expiry dry run inventory complete \(invocation ([0-9a-f]{32})\): .*/\1/' | tac || true)
    ID=""; INV=""
    for c in $IDS; do
      [[ $c =~ ^[0-9a-f]{32}$ ]] || continue
      INV=$(journalctl _SYSTEMD_UNIT=$U _SYSTEMD_INVOCATION_ID=$c --since "@$REF" --no-pager -o cat 2>/dev/null || true)
      if grep -q '^Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=' <<<"$INV" && grep -qE "^Media expiry dry run inventory complete \(invocation $c\): " <<<"$INV"; then ID=$c; break; fi
    done
    [ -n "$ID" ] || { echo "$NODRY${IDS:+ (a completion line was found, but no unit invocation recorded both its start and its completion after that time)}; nothing was changed"; exit 1; }
    echo "== completed dry-run inventory to review (invocation $ID, since $REFTXT) =="
    printf '%s\n' "$INV" | tail -40
    echo "== overview (due|total) =="; sudo -u postgres psql -d "$BH_DB" -Atc "select * from beachhero_private.expiry_overview()"
    setmode apply; echo "ON from the next timer run. Run now and watch: systemctl start $U; journalctl -u $U -n 30 --no-pager. Back to dry-run: $0 dry-run";;
  pause)
    # the wait is read (decimal: 08 is 8 s) and checked BEFORE anything changes; anything but 0 to 99999 whole seconds waits the default 300 s
    W=${BH_EXPIRY_WAIT:-300}
    if [[ $W =~ ^[0-9]{1,5}$ ]]; then W=$((10#$W)); else W=300; echo "note: BH_EXPIRY_WAIT is not a whole number of seconds (0 to 99999): waiting the default 300 s"; fi
    exp_lock || { echo "FAIL: another expiry change holds $BH_EXP_LOCK for ${BH_EXP_LOCK_WAIT:-60}s (a deploy giving the timer back, resume or apply); nothing was changed: run pause again"; exit 1; }
    pe=$(systemctl is-enabled $T 2>/dev/null || true)
    # during a restore the guard disabled the timer and its off would enable it again: resume gives back that enablement, not the guard's
    { [ -e "$BH_MARKER" ] || [ -e "$BH_REOPEN" ]; } && pe=enabled
    exp_hold_enforce "the operator (media-expiry-mode.sh pause)" "operator pause" "${pe:-unreadable}" || { echo "FAIL: the pause is NOT complete (see the expiry hold lines above); run pause again once the cause is fixed"; exit 1; }
    e=$(systemctl is-enabled $T 2>/dev/null || true); a=$(systemctl is-active $T 2>/dev/null || true)
    case "$e/$a" in disabled/inactive|disabled/failed) ;; *) echo "FAIL: future runs are blocked from deleting durably, but $T is not verified disabled and inactive (is-enabled: ${e:-no answer}, is-active: ${a:-no answer}): it may still start non-deleting runs (mode $EXP_MODE_TXT); run pause again"; exit 1;; esac
    HID=$(exp_hold_id)
    [[ $HID =~ ^[0-9a-f]{16}$ ]] || { echo "FAIL: the hold record $BH_EXP_HELD has no readable hold_id; the pause is NOT complete: run pause again"; exit 1; }
    # Future starts are blocked now (record, mode, timer). A run that started before (for example a catch-up run when a deploy gave the
    # timer back) keeps the mode it started with: wait for it, outside the expiry lock (the record keeps every give-back off), and never
    # interrupt it (a run stopped half way can leave partial state). Only a verified inactive service is a complete pause.
    exp_unlock
    rc=0; exp_svc_settle "$W" || rc=$?
    # After the wait, decide again under the expiry lock and change nothing: a supported resume (or a newer hold) during the unlocked wait
    # has the authority now. This command then reports SUPERSEDED and never claims, writes or takes back the hold.
    exp_lock || { echo "INCOMPLETE: could not re-verify under $BH_EXP_LOCK after the wait (another expiry change holds it); nothing was changed after the wait. Do not report expiry as paused; run '$0 pause' again"; exit 3; }
    MODE=$(cur | grep . || echo "unset (= dry-run)")
    MV=0; exp_mode_verdict || MV=$?   # the effective mode, read under the lock, separately from the record, the timer and the service
    e=$(systemctl is-enabled $T 2>/dev/null || true); a=$(systemctl is-active $T 2>/dev/null || true)
    NOW=$(exp_hold_id)
    if [ "$NOW" != "$HID" ]; then
      echo "SUPERSEDED: the hold this pause put in place (hold_id $HID) no longer applies after the wait: $([ -n "$NOW" ] && echo "a newer hold replaced it (hold_id $NOW, $(head -c 300 "$BH_EXP_HELD" 2>/dev/null | head -1))" || { exp_held && echo "$BH_EXP_HELD is not a readable hold record" || echo "a supported resume removed it (no hold record)"; })"
      echo "now: $T is-enabled ${e:-no answer}, is-active ${a:-no answer}; mode $EXP_MODE_TXT; $U $EXP_SVC at the end of the wait. This pause changed nothing after its wait and does NOT report expiry as paused; the later command decides. To pause again, run '$0 pause'"
      exit 4
    fi
    case "$e/$a" in disabled/inactive|disabled/failed) ;; *)
      if [ $MV = 0 ]; then echo "INCOMPLETE: the hold record is still in place (hold_id $HID, mode $MODE), but $T is not verified disabled and inactive after the wait (is-enabled: ${e:-no answer}, is-active: ${a:-no answer}): it may start non-deleting runs. Do not report expiry as paused; run '$0 pause' again"
      else echo "INCOMPLETE: the hold record is still in place (hold_id $HID), but $T is not verified disabled and inactive after the wait (is-enabled: ${e:-no answer}, is-active: ${a:-no answer}) AND the mode is NOT verified non-deleting ($BH_EXP_ENV mode reads '$EXP_MODE_SHOW'): a start may DELETE. Do not report expiry as paused; run '$0 dry-run', then '$0 pause' again"; fi
      exit 3;; esac
    [ $MV = 0 ] || { echo "INCOMPLETE: the hold record is still in place (hold_id $HID) and $T is disabled and inactive, but the mode is NOT verified non-deleting after the wait ($BH_EXP_ENV mode reads '$EXP_MODE_SHOW'): a manual start may DELETE. Do not report expiry as paused; run '$0 dry-run', then '$0 pause' again"; exit 3; }
    if [ $rc = 0 ]; then EXP_SVC=$(exp_svc_state "$(date +%s)"); case $EXP_SVC in inactive|failed) ;; active|activating|deactivating|reloading|refreshing) rc=1;; *) rc=2;; esac; fi
    case $rc in
      0) echo "$T paused: disabled and inactive, $U $EXP_SVC (no run in flight), every future run blocked from deleting (hold record $BH_EXP_HELD, hold_id $HID, mode $MODE, re-verified under the expiry lock after the wait); no run and no boot start until '$0 resume'$(exp_resume_note)";;
      1) echo "INCOMPLETE: scheduled starts are blocked ($T disabled and inactive, mode $MODE, hold record $BH_EXP_HELD hold_id $HID, re-verified under the expiry lock), but $U is still $EXP_SVC after ${W}s: a run that started before the pause may still be in flight with the mode it started with and may still delete. It was not interrupted. Do not report expiry as paused yet: run '$0 pause' again (safe to repeat) until it says paused, or watch 'journalctl -u $U -f'"; exit 3;;
      *) echo "INCOMPLETE: scheduled starts are blocked ($T disabled and inactive, mode $MODE, hold record $BH_EXP_HELD hold_id $HID, re-verified under the expiry lock), but the state of $U is unknown (systemd gave no verifiable answer within ${W}s): an existing run may still be in flight with the mode it started with and may still delete. Do not report expiry as paused yet: run '$0 pause' again once 'systemctl is-active $U' answers inactive"; exit 3;;
    esac;;
  resume)
    maint_lock
    [ -x "$BH_PROOF" ] || { echo "REFUSED: $BH_PROOF missing (run 60-deploy.sh)"; exit 1; }
    exp_lock || { echo "REFUSED: another expiry change holds $BH_EXP_LOCK (pause or apply); nothing was changed"; exit 1; }
    MV=0; exp_mode_verdict || MV=$?   # the effective mode: resume says deletion stays off, so it must be verified non-deleting first
    [ $MV != 1 ] || { echo "REFUSED: the mode is apply (deletion on): set '$0 dry-run' first, resume, then turn deletion on again with '$0 apply' (its approval and a completed dry-run inventory); nothing was changed"; exit 1; }
    [ $MV = 0 ] || { echo "REFUSED: the mode is NOT verified non-deleting ($EXP_MODE_TXT): set '$0 dry-run' first, then resume; the hold stays, nothing was changed"; exit 1; }
    PRIOR=enabled
    if exp_held; then
      [ -f "$BH_EXP_HELD" ] && [ ! -L "$BH_EXP_HELD" ] || { echo "REFUSED: $BH_EXP_HELD is not a regular file; nothing was changed"; exit 1; }
      echo "hold record: $(head -c 300 "$BH_EXP_HELD" | head -1)"
      p=$(sed -n 's/^prior_enablement=//p' "$BH_EXP_HELD" | head -1); case $p in enabled|enabled-runtime|not-found|unreadable|"") PRIOR=enabled;; *) PRIOR=$p;; esac
    fi
    # a resume that fails half way puts the timer back to held (disabled and stopped, best effort) and keeps the record
    unresume() { systemctl disable --now $T >/dev/null 2>&1 || true
      echo "FAIL: $1; the hold record stays (deleting runs stay blocked); $T put back to held: $(systemctl is-enabled $T 2>/dev/null || true)/$(systemctl is-active $T 2>/dev/null || true)"; exit 1; }
    if [ "$PRIOR" = enabled ]; then systemctl enable --now $T || unresume "could not enable and start $T"
    else systemctl start $T || unresume "could not start $T"; fi
    e=$(systemctl is-enabled $T 2>/dev/null || true); a=$(systemctl is-active $T 2>/dev/null || true)
    [ "$a" = active ] && { [ "$PRIOR" != enabled ] || [ "$e" = enabled ]; } || unresume "$T is not verified back (is-enabled: ${e:-no answer}, is-active: ${a:-no answer})"
    rm -f "$BH_EXP_HELD"; ! exp_held || { echo "FAIL: could not remove $BH_EXP_HELD; the hold stays"; exit 1; }
    echo "$T resumed ($e/active, mode $(cur | grep . || echo "unset (= dry-run)")); the hold record is removed. Deletion stays off until '$0 apply' (its own approval)";;
  *) echo "usage: $0 status|dry-run|off|apply|pause|resume" >&2; exit 2;;
esac
