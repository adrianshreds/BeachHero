#!/usr/bin/env bash
# usage: media-expiry-mode.sh status | dry-run | off | apply
# The ONLY supported way to change BEACHHERO_MEDIA_EXPIRY in /etc/beachhero/media-sweep.env. 60-deploy.sh never touches it (unset = dry-run).
# apply (turns published-media deletion on) needs its own approval flag, prints the recent dry-run journal first, and refuses during a restore.
# HERO-16: apply takes the one maintenance lock, refuses while the restore marker exists or the startup gate is closed, and after a recovery
# it needs a "dry run" journal entry written AFTER the latest restore-proof.sh release (the normal expiry stays dry-run until then).
. "$(dirname "$0")/lib.sh"; need_root
F=$BH_ETC/media-sweep.env; U=beachhero-media-expiry.service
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
    LASTREL=$(sed -n 's/^released_at=//p' /var/lib/beachhero-recovery/released.* 2>/dev/null | sort | tail -1)
    if [ -n "$LASTREL" ]; then
      SINCE=$(sed 's/T/ /; s/Z$/ UTC/' <<<"$LASTREL")
      journalctl -u $U --since "$SINCE" --no-pager 2>/dev/null | grep -qi 'dry run' \
        || { echo "REFUSED: no expiry dry run logged since the last restore release ($LASTREL): run one (systemctl start $U; mode stays dry-run) and review it first"; exit 1; }
    fi
    [ "$(timedatectl show -p NTPSynchronized --value)" = yes ] || { echo "REFUSED: clock not NTP-synchronised"; exit 1; }
    echo "== last dry-run journal (7 days) =="
    J=$(journalctl -u $U --since -7d --no-pager | grep -E 'dry run|Would expire|Due|Refused|refused|not finished|disabled' || true)
    [ -n "$J" ] || { echo "REFUSED: no dry-run journal entries in the last 7 days; there is nothing to review"; exit 1; }
    printf '%s\n' "$J" | tail -40
    echo "== overview (due|total) =="; sudo -u postgres psql -d "$BH_DB" -Atc "select * from beachhero_private.expiry_overview()"
    setmode apply; echo "ON from the next timer run. Run now and watch: systemctl start $U; journalctl -u $U -n 30 --no-pager. Back to dry-run: $0 dry-run";;
  *) echo "usage: $0 status|dry-run|off|apply" >&2; exit 2;;
esac
