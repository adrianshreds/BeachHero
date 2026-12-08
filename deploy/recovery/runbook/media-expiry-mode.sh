#!/usr/bin/env bash
# usage: media-expiry-mode.sh status | dry-run | off | apply | pause | resume
# The ONLY supported way to change BEACHHERO_MEDIA_EXPIRY in /etc/beachhero/media-sweep.env. 60-deploy.sh never touches it (unset = dry-run).
# apply (turns published-media deletion on) needs its own approval flag, prints the recent dry-run journal first, and refuses during a restore.
# HERO-16: apply takes the one maintenance lock, refuses while the restore marker exists or the startup gate is closed, and needs a COMPLETED
# dry-run inventory of the expiry unit: a run of $U (one systemd invocation, from the journal's trusted _SYSTEMD_UNIT and
# _SYSTEMD_INVOCATION_ID fields) that printed its start banner and its "Media expiry dry run inventory complete (invocation <id>)" line
# after the reference time. The reference is the last COMPLETE reopening (restore-guard.sh off writes reopened.<session> only once every
# timer is verified back) when a restore was ever released, else 7 days ago (first activation). Not accepted: no history, off-mode runs,
# a banner without its completion line (crash, database error), a completion line outside a unit invocation, and runs from before the
# reopening. Accepted: a completed inventory that reported overdue items or a tripwire refusal (shown for review).
# pause: stops AND disables the expiry timer (no boot starts it), under the maintenance lock only, so it works during a HOLD or restore.
# resume: the ONLY supported way back after a pause or a deploy HOLD ($BH_EXP_HELD). It takes the lock and refuses while the restore marker
# exists, a reopening is pending or the startup gate is closed, and REFUSES while the mode is apply: set dry-run, resume, then turn deletion
# on again through 'apply' (its approval and a completed dry-run inventory since the last reopening). It restores the enablement a deploy
# HOLD recorded (enabled, or start only), else enables the timer, verifies it is active, and only then removes the hold record.
. "$(dirname "$0")/lib.sh"; need_root
F=$BH_ETC/media-sweep.env; U=beachhero-media-expiry.service; T=beachhero-media-expiry.timer
cur() { sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' $F 2>/dev/null | tail -1; }
setmode() { [ -e $F ] || { echo "FAIL: $F missing (run 40-service.sh)"; exit 1; }
  grep -q '^BEACHHERO_MEDIA_EXPIRY=' $F && sed -i "s/^BEACHHERO_MEDIA_EXPIRY=.*/BEACHHERO_MEDIA_EXPIRY=$1/" $F || echo "BEACHHERO_MEDIA_EXPIRY=$1" >>$F
  chown root:root $F; chmod 0600 $F;   # holds the bh_sweep DB password: root-only (systemd reads EnvironmentFile as root); never readable by the app user
  [ "$(stat -c '%a %U:%G' $F)" = '600 root:root' ] || { echo "FAIL: $F is not 600 root:root"; exit 1; }; echo "BEACHHERO_MEDIA_EXPIRY=$(cur)  ($(stat -c '%a %U:%G' $F))"; }
case "${1:-status}" in
  status) echo "mode: $(cur | grep . || echo "unset (= dry-run)")"; systemctl list-timers beachhero-media-expiry.timer --no-pager | head -3;;
  dry-run|off) setmode "$1"; echo "applies from the next run (each run reads the file fresh)";;
  apply)
    [ "${BH_MEDIA_EXPIRY_APPLY_APPROVED:-}" = yes-adrian-approved ] || { echo "REFUSED: turning deletion on needs BH_MEDIA_EXPIRY_APPLY_APPROVED=yes-adrian-approved (only after the Lead confirms Adrian's go, and after the dry-run journal below was reviewed)"; exit 1; }
    maint_lock
    [ -x "$BH_PROOF" ] || { echo "REFUSED: $BH_PROOF missing (run 60-deploy.sh)"; exit 1; }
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
          || { echo "REFUSED: the restore release of session $s has no complete reopening record ($o): restore-guard.sh off did not verify every timer back for it; expiry stays dry-run"; exit 1; }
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
    NODRY="REFUSED: no completed expiry dry-run inventory from $U since $REFTXT. An off-mode run, a start banner without its completion line or a run from before that time does not count. Run one (systemctl start $U; the mode stays dry-run), check that it ends with 'Media expiry dry run inventory complete', review it, then apply again"
    # newest first; each candidate's own invocation (trusted journal field) must have started after the reference time and finished its inventory
    IDS=$(journalctl _SYSTEMD_UNIT=$U --since "@$REF" --no-pager -o cat 2>/dev/null | grep -E "$DONE_RE" | sed -E 's/^Media expiry dry run inventory complete \(invocation ([0-9a-f]{32})\): .*/\1/' | tac || true)
    ID=""; INV=""
    for c in $IDS; do
      [[ $c =~ ^[0-9a-f]{32}$ ]] || continue
      INV=$(journalctl _SYSTEMD_UNIT=$U _SYSTEMD_INVOCATION_ID=$c --since "@$REF" --no-pager -o cat 2>/dev/null || true)
      if grep -q '^Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=' <<<"$INV" && grep -qE "^Media expiry dry run inventory complete \(invocation $c\): " <<<"$INV"; then ID=$c; break; fi
    done
    [ -n "$ID" ] || { echo "$NODRY${IDS:+ (a completion line was found, but no unit invocation recorded both its start and its completion after that time)}"; exit 1; }
    echo "== completed dry-run inventory to review (invocation $ID, since $REFTXT) =="
    printf '%s\n' "$INV" | tail -40
    echo "== overview (due|total) =="; sudo -u postgres psql -d "$BH_DB" -Atc "select * from beachhero_private.expiry_overview()"
    setmode apply; echo "ON from the next timer run. Run now and watch: systemctl start $U; journalctl -u $U -n 30 --no-pager. Back to dry-run: $0 dry-run";;
  pause)
    maint_lock open
    systemctl disable --now $T || { echo "FAIL: could not disable and stop $T"; exit 1; }
    e=$(systemctl is-enabled $T 2>/dev/null || true); a=$(systemctl is-active $T 2>/dev/null || true)
    [ "$e" = disabled ] && [ "$a" = inactive ] || { echo "FAIL: $T is not verified disabled and inactive (is-enabled: ${e:-no answer}, is-active: ${a:-no answer})"; exit 1; }
    echo "$T paused: disabled and inactive (no run and no boot start until '$0 resume')";;
  resume)
    maint_lock
    [ -x "$BH_PROOF" ] || { echo "REFUSED: $BH_PROOF missing (run 60-deploy.sh)"; exit 1; }
    [ "$(cur)" != apply ] || { echo "REFUSED: the mode is apply (deletion on): set '$0 dry-run' first, resume, then turn deletion on again with '$0 apply' (its approval and a completed dry-run inventory); nothing was changed"; exit 1; }
    PRIOR=enabled
    if [ -e "$BH_EXP_HELD" ] || [ -L "$BH_EXP_HELD" ]; then
      [ -f "$BH_EXP_HELD" ] && [ ! -L "$BH_EXP_HELD" ] || { echo "REFUSED: $BH_EXP_HELD is not a regular file; nothing was changed"; exit 1; }
      echo "hold record: $(head -c 300 "$BH_EXP_HELD" | head -1)"
      p=$(sed -n 's/^prior_enablement=//p' "$BH_EXP_HELD" | head -1); case $p in enabled|enabled-runtime) PRIOR=enabled;; "") PRIOR=enabled;; *) PRIOR=$p;; esac
    fi
    if [ "$PRIOR" = enabled ]; then systemctl enable --now $T || { echo "FAIL: could not enable and start $T"; exit 1; }
    else systemctl start $T || { echo "FAIL: could not start $T"; exit 1; }; fi
    a=$(systemctl is-active $T 2>/dev/null || true)
    [ "$a" = active ] || { echo "FAIL: $T is not verified active (is-active: ${a:-no answer}); the hold record stays"; exit 1; }
    rm -f "$BH_EXP_HELD"
    echo "$T resumed ($(systemctl is-enabled $T 2>/dev/null || echo unreadable)/active, mode $(cur | grep . || echo "unset (= dry-run)")); the hold record is removed";;
  *) echo "usage: $0 status|dry-run|off|apply|pause|resume" >&2; exit 2;;
esac
