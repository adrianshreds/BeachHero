#!/usr/bin/env bash
# Deploy a prebuilt, checksummed release artifact. usage: 60-deploy.sh <artifact.tar.gz> <sha256-of-artifact> <git-sha>
# Artifact layout (repo-relative): apps/web/{.next,node_modules,package.json,scripts,src/...}, db/{migrations,provision-roles.sql}, deploy/media/*, MANIFEST.
# DRY RUN: set BH_DRY_RUN=1: verifies the artifact and prints the plan; changes nothing and starts nothing.
# GATE: a real deploy needs BH_DEPLOY_APPROVED=yes-adrian-approved (Adrian has not approved starting the app yet).
# HERO-16: refused while the restore marker exists (also on a first install), takes the one maintenance lock; BEFORE it stops a timer or installs
#   anything it makes the pgBackRest configuration root-managed (adopting the 50-backup.sh layout), pins the database on first install (or, when
#   a first install was interrupted after the pin, validates that pin and never rewrites it) and runs the release's own preflight; it then stops
#   the expiry timer, waits for any expiry run in flight and verifies both stopped (only an explicit systemd answer counts; unreadable is
#   never stopped, absent only when positively not-found on a first install), runs the preflight AGAIN (a refusal up to here is a SAFE
#   ABORT: nothing installed, the running release and its timers as before), installs the release's restore proof and unit hooks and needs an
#   open startup gate before migrating. A gate that closes after the hooks are installed is a HOLD on purpose, with the recovery printed
#   (deploy/recovery/runbook/README.md).
# Media expiry (beachhero-media-expiry): the deploy NEVER deletes published media. Its timer is stopped (and any run in flight finished) for the deploy, the first run is forced to dry-run, and this script never writes BEACHHERO_MEDIA_EXPIRY.
#   Turning deletion on is a separate step: media-expiry-mode.sh apply (own approval flag).
# Keeps 3 releases. Any failure after the switch (app health, any media unit) rolls back to the previous release and exits non-zero.
. "$(dirname "$0")/lib.sh"; need_root
ART=${1:?artifact}; SUM=${2:?sha256}; SHA=${3:?git sha}
HERE=$(dirname "$(readlink -f "$0")")
# HERO-16: never deploy into a recovery: refuse on the restore marker FIRST, whether or not the proof tool is installed yet (a first install,
# or a host whose tool is missing), then take the one maintenance lock (a restore step, migration, rollback or account deletion cannot run
# alongside). The startup gate itself is checked below, after the release's own gate has been installed.
if [ "${BH_DRY_RUN:-0}" != 1 ]; then
  if [ -e "$BH_MARKER" ] || [ -L "$BH_MARKER" ]; then echo "FAILED: restore guard is on ($BH_MARKER): nothing deployed (restore-guard.sh status)"; exit 1; fi
  maint_lock deploy
fi
echo "$SUM  $ART" | sha256sum -c - || { echo "artifact checksum mismatch"; exit 1; }
if [ "${BH_DRY_RUN:-0}" = 1 ]; then
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; tar -xzf "$ART" -C $T
  grep -q "$SHA" $T/MANIFEST || { echo "DRY-RUN FAIL: MANIFEST does not name $SHA"; exit 1; }
  miss=0; for f in apps/web/package.json apps/web/scripts/db-migrate.mts apps/web/scripts/auth-schema.mts apps/web/scripts/http-timeouts.cjs apps/web/scripts/media-root-check.mts apps/web/node_modules/next/dist/bin/next apps/web/.next db/provision-roles.sql db/migrations deploy/media deploy/recovery/restore-proof.sh; do [ -e $T/$f ] || { echo "DRY-RUN FAIL: artifact lacks $f"; miss=1; }; done
  [ $miss = 0 ] || exit 1
  echo "DRY-RUN OK: artifact $SHA is complete. A real run would: adopt the pgBackRest configuration as root:postgres 0640 -> pin (first install) -> release proof preflight -> stop the expiry timer -> wait for and verify the expiry timer and service stopped -> release proof preflight again -> install the restore proof + unit hooks -> gate-check -> migrate ($(ls $T/db/migrations | wc -l) files) -> provision-roles -> auth-schema -> switch symlink -> restart beachhero -> health + 403-without-key -> run each deploy/media unit once -> enable timers; rollback on any failure"
  exit 0
fi
[ "${BH_DEPLOY_APPROVED:-}" = yes-adrian-approved ] || { echo "REFUSED: starting the app on the VPS is not approved yet (set BH_DEPLOY_APPROVED=yes-adrian-approved only after the Lead confirms Adrian's approval)"; exit 1; }
# preflight: expiry dates are computed from the clock, so the clock must be synchronised (NTP) and agree with the database
[ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] || { echo "REFUSED: system clock is not NTP-synchronised (fix: timedatectl set-ntp true; then check 'timedatectl')"; exit 1; }
DBNOW=$(sudo -u postgres psql -d "$BH_DB" -Atc "select extract(epoch from now())::bigint" 2>/dev/null || true)
if [ -n "$DBNOW" ]; then d=$(( $(date -u +%s) - DBNOW )); [ "${d#-}" -le 60 ] || { echo "REFUSED: OS clock and database clock differ by ${d}s"; exit 1; }; fi
echo "preflight: NTP synchronised, DB clock agrees"
REL=$BH_HOME/releases/$SHA-$(date -u +%Y%m%dT%H%M%S)   # always a fresh directory; never reuse a release dir
install -d -m 0755 $REL; tar -xzf "$ART" -C $REL
grep -q "$SHA" $REL/MANIFEST || { echo "MANIFEST does not name $SHA"; exit 1; }
chown -R root:root $REL; chmod -R go-w $REL
# HERO-16, before any timer is stopped or any hook installed (a refusal here leaves the host exactly as it was): the pgBackRest configuration
# root-managed and readable by postgres, the pin on first install (trust the running primary: system identifier, timeline, data directory, port,
# stanza and repository; needs 50-backup.sh done; only restore-proof.sh release moves it afterwards), then THIS release's proof checks every gate
# condition except the hooks it is about to install.
REL_PROOF=$REL/deploy/recovery/restore-proof.sh
[ -f "$REL_PROOF" ] || { echo "FAILED: release has no deploy/recovery/restore-proof.sh (nothing stopped or switched)"; exit 1; }
pgbr_config_adopt || { echo "FAILED: the pgBackRest configuration is not root-managed and could not be adopted (nothing stopped or switched)"; exit 1; }
PIN_BEFORE=""
if [ ! -e "$BH_PIN" ] && [ ! -L "$BH_PIN" ]; then /bin/bash -p "$REL_PROOF" pin || { echo "FAILED: could not pin the database (nothing stopped or switched)"; exit 1; }
elif [ "${BH_RESUME_FIRST_INSTALL:-0}" = 1 ]; then
  # An earlier first install stopped after the pin and before the proof was installed (lib.sh maint_lock deploy allowed only this entry point).
  # The pin is kept byte for byte: this release's preflight below proves it describes the running primary, and the deploy then installs the
  # proof and the hooks. Every other entry point stays refused until the proof is installed.
  [ -f "$BH_PIN" ] && [ ! -L "$BH_PIN" ] || { echo "FAILED: $BH_PIN is not a regular file (nothing stopped or switched)"; exit 1; }
  PIN_BEFORE=$(sha256sum <"$BH_PIN")
  echo "resuming an interrupted first install: $BH_PIN exists but $BH_PROOF is missing; the existing pin is validated by this release's preflight and never rewritten"
fi
/bin/bash -p "$REL_PROOF" preflight || { echo "FAILED: the release's restore-proof preflight refused (nothing stopped or switched)"; exit 1; }
pin_unchanged() { [ -z "$PIN_BEFORE" ] || [ "$(sha256sum <"$BH_PIN")" = "$PIN_BEFORE" ] || { echo "FAILED: $BH_PIN changed during the resumed first install (nothing switched); it must not be rewritten: compare it with the running primary (restore-guard.sh status)"; exit 1; }; }
[ -z "$PIN_BEFORE" ] || { pin_unchanged; echo "existing pin validated by the release preflight (unchanged)"; }
# The expiry timer must not fire mid-deploy with the production mode, and no expiry run may be in flight while the release migrates (a run of
# the previous release between two migrations): stop the timer, let a running job finish (it is never killed half-way), verify both stopped,
# and refuse otherwise. Only an explicit answer from systemd counts: an error, an empty or an "unknown" answer is unverifiable, never "stopped",
# and units count as absent only when systemd says not-found and no unit file or expiry script exists (a genuine first install).
EXP=beachhero-media-expiry
EXP_WAIT=${BH_EXPIRY_WAIT:-300}; [[ $EXP_WAIT =~ ^[0-9]{1,4}$ ]] || EXP_WAIT=300
unit_answer() {   # verb unit: prints a state systemd really reports for that verb; returns 1 when it is unverifiable (after 3 tries)
  local out rc n
  for n in 1 2 3; do
    rc=0; out=$(systemctl "$1" "$2" 2>/dev/null) || rc=$?
    case "$1:$out" in
      is-active:active) [ $rc = 0 ] && { echo active; return 0; };;
      is-active:inactive|is-active:failed) [ $rc != 0 ] && { echo "$out"; return 0; };;
      is-active:activating|is-active:deactivating|is-active:reloading|is-active:refreshing) echo "$out"; return 0;;
      is-enabled:enabled|is-enabled:enabled-runtime|is-enabled:disabled|is-enabled:static|is-enabled:masked|is-enabled:masked-runtime|is-enabled:indirect|is-enabled:linked|is-enabled:linked-runtime|is-enabled:generated|is-enabled:transient|is-enabled:alias)
        echo "$out"; return 0;;
    esac
    [ $n = 3 ] || sleep 1
  done
  return 1
}
exp_absent() {   # positive absence only: systemd answers not-found for both units, no unit file anywhere, no expiry script in the release in place
  local u d
  for u in $EXP.timer $EXP.service; do
    [ "$(systemctl show -p LoadState --value $u 2>/dev/null)" = not-found ] || return 1
    for d in /etc/systemd/system /run/systemd/system /lib/systemd/system /usr/lib/systemd/system; do [ ! -e $d/$u ] && [ ! -L $d/$u ] || return 1; done
  done
  [ ! -e $BH_HOME/current/apps/web/scripts/media-expiry.mts ]
}
EXP_ABSENT=0; EXP_STOPPED=0; EXP_WAS_ENABLED=""; EXP_WAS_ACTIVE=""
# A deploy that had to leave the timer stopped on purpose (HOLD, restore guard, a release without the script) disables it (so no boot starts
# it) and records here the enablement it had. HISTORY only: no deploy ever reads it as permission to start the timer. Resuming is the
# operator's explicit 'media-expiry-mode.sh resume' (under the expiry approval); a later deploy that finds the timer running removes it.
EXP_HELD=$BH_EXP_HELD
EXP_RESUME="media-expiry-mode.sh resume (runbook README, 'Pause and resume the expiry timer')"
if exp_absent; then
  EXP_ABSENT=1; echo "media-expiry: not installed yet (verified absent: systemd reports not-found, no unit file, no expiry script in place): nothing to stop"
else
  EXP_WAS_ENABLED=$(unit_answer is-enabled $EXP.timer) && EXP_WAS_ACTIVE=$(unit_answer is-active $EXP.timer) && EXP_SVC0=$(unit_answer is-active $EXP.service) \
    || { echo "FAILED: systemd gave no readable state for $EXP.timer/$EXP.service (an error, empty or unknown answer is not proof they are stopped, and they are not verifiably absent): SAFE ABORT, nothing stopped, installed or switched; rerun the same deploy once 'systemctl is-enabled $EXP.timer' and 'systemctl is-active $EXP.timer $EXP.service' answer"; exit 1; }
  echo "media-expiry before the deploy: timer $EXP_WAS_ENABLED/$EXP_WAS_ACTIVE, service $EXP_SVC0"
fi
# On ANY exit (safe abort, failed migration, rollback, crash) the deploy gives back only what it changed itself: the timer is started again
# only when THIS attempt found it running, its own stop succeeded, and the timer's enablement still reads as found (a changed or unreadable
# enablement is a newer operator decision, or unprovable: the timer stays as it is). Enablement is never touched before the switch. A timer
# found stopped stays stopped, whatever the expiry mode. While a restore guard is ON, the startup gate is closed (HOLD) or the code now in place
# has no media-expiry script, the timer the deploy stopped stays stopped AND is disabled, so no reboot can start it before the operator's
# explicit resume; the enablement it had is recorded in $EXP_HELD for that resume (history only, never read by a deploy).
exp_still_found() {   # the timer's enablement still reads exactly as this attempt found it
  local e; e=$(unit_answer is-enabled $EXP.timer) || { echo "note: $EXP.timer enablement is unreadable now: not restoring it (cannot prove it is still this deploy's to give back)"; return 1; }
  [ "$e" = "$EXP_WAS_ENABLED" ] || { echo "note: $EXP.timer enablement changed during the deploy ($EXP_WAS_ENABLED -> $e): a newer operator decision; the deploy leaves it as it is"; return 1; }
}
exp_hold() {
  local d="" e p=$EXP_WAS_ENABLED
  # the enablement to record is the newest readable one: an operator's disable during the deploy is kept for the resume as well
  e=$(unit_answer is-enabled $EXP.timer 2>/dev/null) && p=$e || e=unreadable
  { install -d -m 0700 -o root -g root "${EXP_HELD%/*}" && (umask 077; printf 'held by the deploy of %s at %s: %s\nprior_enablement=%s\n' "$SHA" "$(date -u +%FT%TZ)" "$1" "$p" >"$EXP_HELD"); } 2>/dev/null || d="WARNING: $EXP_HELD could not be written (resume will enable the timer); "
  if [ "$e" = disabled ] || systemctl disable $EXP.timer >/dev/null 2>&1; then
    echo "note: $1; $EXP.timer stays stopped and disabled (no boot starts it; it was $p). ${d}No deploy starts it again: resume only by the explicit $EXP_RESUME"
  else
    echo "WARNING: $1; $EXP.timer stays stopped but could NOT be disabled: a reboot after the gate reopens would start it. Run 'media-expiry-mode.sh pause' now. ${d}Resume only by the explicit $EXP_RESUME"
  fi
}
expiry_timer_back() {
  [ "$EXP_STOPPED" = 1 ] || return 0
  [ ! -e "$BH_MARKER" ] || { exp_hold "restore guard is ON"; return 0; }
  [ ! -x "$BH_PROOF" ] || "$BH_PROOF" gate-check >/dev/null 2>&1 || { exp_hold "the startup gate is closed"; return 0; }
  [ -e $BH_HOME/current/apps/web/scripts/media-expiry.mts ] || { exp_hold "the release now in place has no media-expiry script"; return 0; }
  systemctl is-active --quiet $EXP.timer && return 0
  exp_still_found || return 0
  systemctl start $EXP.timer >/dev/null 2>&1 && echo "note: $EXP.timer started again (this attempt stopped it while it was active)" || echo "WARNING: could not start $EXP.timer again: do it by hand"
}
trap expiry_timer_back EXIT
# Verified stopped means: systemd answers inactive or failed for the timer and the service (or both are still verifiably absent).
exp_verify_stopped() {   # what-to-say-on-failure
  local u s
  if [ $EXP_ABSENT = 1 ] && exp_absent; then return 0; fi
  for u in $EXP.timer $EXP.service; do
    s=$(unit_answer is-active $u) || { echo "FAILED: systemd gave no readable state for $u (error, empty or unknown answer): it is not verified stopped: $1"; return 1; }
    case $s in inactive|failed) ;; *) echo "FAILED: $u is $s (an expiry run in flight did not finish within ${EXP_WAIT}s, or it was started again): $1"; return 1;; esac
  done
}
if [ $EXP_ABSENT = 0 ]; then
  # Only a timer this attempt finds running AND then stops itself is one it may give back (EXP_STOPPED is set only after its own stop
  # succeeded). A timer found stopped stays stopped with its enablement as found, whoever stopped it (an operator's pause or disable,
  # or an earlier deploy's hold: that record is history, never permission). A failed stop never authorizes a restart.
  EXP_OWN=0
  case $EXP_WAS_ACTIVE in
    active|activating|reloading|refreshing)
      EXP_OWN=1
      [ ! -e "$EXP_HELD" ] || { rm -f "$EXP_HELD"; echo "note: removed the stale hold record $EXP_HELD (the timer is running again)"; };;
    *)
      if [ -f "$EXP_HELD" ] && [ ! -L "$EXP_HELD" ]; then
        echo "note: $EXP.timer is stopped ($EXP_WAS_ENABLED/$EXP_WAS_ACTIVE); an earlier deploy recorded a hold ($(head -c 300 "$EXP_HELD" | head -1)). That record is history only: the timer stays paused, also when this deploy succeeds; resume only by the explicit $EXP_RESUME"
      else echo "note: $EXP.timer was already stopped (paused by the operator): the deploy leaves it paused with its enablement as found, also when it succeeds"; fi
      case $EXP_WAS_ENABLED in enabled|enabled-runtime) echo "note: $EXP.timer is still enabled, so a reboot starts it; 'media-expiry-mode.sh pause' makes a pause durable (stop and disable)";; esac;;
  esac
  systemctl stop $EXP.timer || { echo "FAILED: could not stop $EXP.timer: SAFE ABORT, nothing installed or switched; the deploy did not stop it, so it starts nothing on exit"; exit 1; }
  EXP_STOPPED=$EXP_OWN
  for i in $(seq 1 "$EXP_WAIT"); do s=$(unit_answer is-active $EXP.service) || s=unreadable; case $s in inactive|failed) break;; esac; [ "$i" = 1 ] && echo "waiting up to ${EXP_WAIT}s for the media expiry run in flight to finish"; sleep 1; done
fi
exp_verify_stopped "SAFE ABORT, nothing installed or switched; the timer comes back on exit only if it was running before; rerun the same deploy once the run has finished and systemd answers" || exit 1
echo "media-expiry: timer and service verified stopped (no run in flight)"
PREV=$(readlink -f $BH_HOME/current 2>/dev/null || true); [ -d "$PREV" ] && [ "$PREV" != "$BH_HOME/current" ] || PREV=""   # first deploy: no previous release (a dangling link must never become a rollback target)

rollback() {
  echo "FAILED: $1"
  if [ -n "$PREV" ] && [ -d "$PREV" ]; then
    ln -sfn "$PREV" $BH_HOME/current
    # keep the installed guard paired with the release in place (restore-proof.sh release requires them byte-identical)
    if [ -f "$PREV/deploy/recovery/restore-proof.sh" ]; then install -m0755 -o root -g root "$PREV/deploy/recovery/restore-proof.sh" $BH_PROOF
    else
      # A pre-HERO-16 release has no proof to pair with: the site comes back on it, but no recovery can be released on it. restore-guard.sh on
      # checks the pair first and refuses before it opens a session or stops anything, naming this repair.
      echo "WARNING: $PREV predates HERO-16 (no restore proof): $BH_PROOF and the hooks stay those of $SHA, and restore-guard.sh on refuses (before stopping anything) until the pair is repaired:"
      echo "  deploy a HERO-16 release with 60-deploy.sh, or ./rollback.sh $(basename "$REL") once that release is usable"
    fi
    systemctl restart beachhero || true; echo "rolled back to $PREV"
  else systemctl stop beachhero || true; rm -f $BH_HOME/current; echo "no previous release; app stopped, current link removed"; fi
  journalctl -u beachhero -n 30 --no-pager || true
  # best effort mail to the alert contact through the release's own alert unit (instance "deploy"); never affects the rollback result
  [ -e /etc/systemd/system/beachhero-alert@.service ] && systemctl start beachhero-alert@deploy.service 2>&1 | tail -2 || true
  exit 1
}

# The last check before anything is installed on the running release, now that expiry is quiet: every startup condition except the hooks. A
# refusal here (a condition that changed since the first preflight, e.g. the configuration owner) is a SAFE ABORT: no proof or hook was
# written, so the running release restarts as before and its expiry timer comes back on exit.
/bin/bash -p "$REL_PROOF" preflight || { echo "FAILED: the release's restore-proof preflight refused after the expiry stop: SAFE ABORT, nothing installed or switched; the running release and its hooks are unchanged and $EXP.timer comes back on exit; fix the cause above and rerun the same deploy"; exit 1; }
pin_unchanged

# HERO-16 restore guard, from THIS release, before anything writes the database: the proof tool (byte-identical, root-only) and the hooks of the
# app, the sweep, draft expiry and media expiry: skipped while the marker exists, refused (ExecStartPre=+, as root) unless the startup gate
# is open, so removing the marker by hand or starting a unit by hand does not reopen an unproven recovery. The previous proof and hooks are
# kept aside first: if writing them fails, or the gate then refuses only because of them, they are put back (SAFE ABORT).
GUARD_UNITS="beachhero beachhero-media-sweep beachhero-draft-expiry beachhero-media-expiry"
GB=$(mktemp -d /run/beachhero-guard-before.XXXXXX)
[ ! -e "$BH_PROOF" ] || cp -p "$BH_PROOF" "$GB/proof"
for u in $GUARD_UNITS; do [ ! -e /etc/systemd/system/$u.service.d/restore-guard.conf ] || cp -p /etc/systemd/system/$u.service.d/restore-guard.conf "$GB/$u.conf"; done
guard_put_back() {
  local u ok=1
  if [ -e "$GB/proof" ]; then cp -p "$GB/proof" "$BH_PROOF" || ok=0; else rm -f "$BH_PROOF" || ok=0; fi
  for u in $GUARD_UNITS; do
    if [ -e "$GB/$u.conf" ]; then cp -p "$GB/$u.conf" /etc/systemd/system/$u.service.d/restore-guard.conf || ok=0
    else rm -f /etc/systemd/system/$u.service.d/restore-guard.conf || ok=0; fi
  done
  systemctl daemon-reload || ok=0
  [ $ok = 1 ] && echo "the previous restore proof and hooks were put back (the running release restarts as before)" || echo "WARNING: could not put the previous restore proof and hooks back (kept in $GB): restore them by hand before restarting the app"
}
guard_install() {
  install -m0755 -o root -g root "$REL_PROOF" $BH_PROOF || return 1
  for u in $GUARD_UNITS; do
    install -d /etc/systemd/system/$u.service.d || return 1
    printf '[Unit]\nConditionPathExists=!%s\n[Service]\nExecStartPre=+%s gate-check\n' "$BH_MARKER" "$BH_PROOF" >/etc/systemd/system/$u.service.d/restore-guard.conf || return 1
  done
  systemctl daemon-reload
}
guard_install || { guard_put_back; echo "FAILED: could not install the restore proof and hooks: SAFE ABORT, nothing switched"; exit 1; }
if ! $BH_PROOF gate-check; then
  if /bin/bash -p "$REL_PROOF" preflight >/dev/null 2>&1; then
    # every condition but the hooks still holds: the refusal is about what was just written, not a recovery state
    guard_put_back
    echo "FAILED: startup gate refused the newly installed hooks while every other condition holds: SAFE ABORT, nothing switched; $EXP.timer comes back on exit"
    exit 1
  fi
  cat <<HOLD
HOLD: the startup gate closed for a safety reason after the restore proof and hooks were installed (GATE CLOSED above). Nothing was switched or migrated.
  The proof and hooks of $SHA stay installed ON PURPOSE: the running app keeps serving, but it, the sweep and both expiry jobs will not (re)start
  and $EXP.timer stays stopped and disabled, so no reboot starts it (its prior enablement is recorded in $EXP_HELD; no deploy starts it again).
  Do NOT reboot, restart the app or run rollback.sh. Supported recovery:
    1. fix the cause named above (restore-guard.sh status; a pin timeline or system mismatch or a restore fence is a recovery: deploy/recovery/runbook/README.md);
    2. check that '$BH_PROOF gate-check' says "gate open";
    3. rerun this same 60-deploy.sh command: it validates again, migrates and switches; $EXP.timer stays paused as found;
    4. resume $EXP.timer only as an explicit decision: 'media-expiry-mode.sh resume' (refused while the mode is apply: set dry-run,
       resume, then turn apply on again through its own approval; runbook README, "Pause and resume the expiry timer").
HOLD
  exit 1
fi
# once more right before the first database write: still verifiably stopped (nobody started a run since); otherwise the hooks go back (SAFE ABORT)
exp_verify_stopped "SAFE ABORT before migrating, nothing switched" || { guard_put_back; exit 1; }
rm -rf "$GB"
"$HERE/migrate.sh" $REL || { echo "FAILED: migrate (nothing switched)"; exit 1; }
install -m0644 $REL/deploy/media/*.service $REL/deploy/media/*.timer /etc/systemd/system/
# The alert unit (beachhero-alert@.service) and the OnFailure= lines in the media units come from the release itself (deploy/media/*), installed above;
# this script never writes or overwrites them and never starts the template without an instance name.
# beachhero-media-space.service (as shipped in 4070f4f) lacks ReadWritePaths for the media root although media-root-check needs it under ProtectSystem=strict (EROFS).
# A drop-in fixes it without touching the release's unit file; remove it once the release unit carries the line.
install -d /etc/systemd/system/beachhero-media-space.service.d
printf '[Service]\nReadWritePaths=%s\n' "$BH_MEDIA" >/etc/systemd/system/beachhero-media-space.service.d/rw.conf
systemctl daemon-reload
# the installed guard and every hook must be exactly this candidate before anything (re)starts
cmp -s "$REL_PROOF" $BH_PROOF || { echo "FAILED: $BH_PROOF is not byte-identical to $REL_PROOF (nothing switched)"; exit 1; }
for u in beachhero beachhero-media-sweep beachhero-draft-expiry beachhero-media-expiry; do
  [ "$(cat /etc/systemd/system/$u.service.d/restore-guard.conf)" = "$(printf '[Unit]\nConditionPathExists=!%s\n[Service]\nExecStartPre=+%s gate-check' "$BH_MARKER" "$BH_PROOF")" ] \
    || { echo "FAILED: restore-guard hook of $u is not the expected one (nothing switched)"; exit 1; }
  systemctl show -p DropInPaths --value $u.service | grep -q "/etc/systemd/system/$u.service.d/restore-guard.conf" || { echo "FAILED: systemd has not loaded the restore-guard hook of $u (nothing switched)"; exit 1; }
done
ln -sfn $REL $BH_HOME/current.new && mv -T $BH_HOME/current.new $BH_HOME/current
systemctl restart beachhero || rollback "beachhero.service did not start"

# health check with the headers the proxy would set (proxy.ts answers 403 without a valid ingress key and client IP)
KEY=$(sed -n 's/^BEACHHERO_INGRESS_KEY=//p' $BH_ETC/ingress.env)
ok=0
for i in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "X-BeachHero-Ingress-Key: $KEY" -H "X-BeachHero-Client-IP: 127.0.0.1" -H "Host: $BH_DOMAIN" http://127.0.0.1:$BH_PORT/ || true)
  [ "$code" = 200 ] && { ok=1; break; }; sleep 2
done
[ $ok = 1 ] || rollback "app health check did not return 200 (last code $code)"
nocode=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $BH_DOMAIN" http://127.0.0.1:$BH_PORT/ || true)
[ "$nocode" = 403 ] || rollback "app answered $nocode without the ingress key (expected 403)"

# the publication sandbox must work under the SAME hardening as the service (a directive such as ProtectKernelTunables breaks bwrap's /proc mount)
PROPS=$(sed -n '/^\[Service\]/,/^\[Install\]/p' /etc/systemd/system/beachhero.service | grep -E '^(NoNewPrivileges|Protect[A-Za-z]+|Private[A-Za-z]+|LockPersonality|MemoryMax|TasksMax|UMask|ReadWritePaths|LimitNOFILE)=' | sed 's/^/-p /' | tr '\n' ' ')
systemd-run --wait --pipe -q -p User=$BH_USER $PROPS -p WorkingDirectory=$BH_HOME/current/apps/web /usr/local/bin/node --experimental-strip-types scripts/check-media-isolation.mts >/tmp/isolation-check.log 2>&1 \
  || rollback "publication sandbox (bwrap) fails under the service hardening: $(tail -2 /tmp/isolation-check.log | tr '\n' ' ')"
# each media unit runs ONCE now and must succeed (oneshots: start waits for the exit status), then the timers take over
for s in $REL/deploy/media/*.service; do
  u=$(basename $s)
  case "$u" in *@*) continue;; esac   # templates (beachhero-alert@.service) are only started with an instance name
  if [ "$u" = $EXP.service ]; then
    # Force dry-run for THIS run, whatever /etc/beachhero/media-sweep.env says. EnvironmentFile= beats Environment=, so use a runtime drop-in that
    # adds a LATER EnvironmentFile (later files override earlier ones). It lives in /run and is removed right after the run.
    DR=/run/systemd/system/$EXP.service.d; install -d $DR; install -d -m0755 /run/beachhero
    printf 'BEACHHERO_MEDIA_EXPIRY=dry-run\n' >/run/beachhero/expiry-force-dryrun.env
    printf '[Service]\nEnvironmentFile=/run/beachhero/expiry-force-dryrun.env\n' >$DR/force-dryrun.conf
    systemctl daemon-reload; T0=$(date -u +'%Y-%m-%d %H:%M:%S UTC')   # explicit UTC marker: journalctl would otherwise read it as host-local time
    rc=0; systemctl start "$u" || rc=$?
    rm -rf $DR /run/beachhero/expiry-force-dryrun.env; systemctl daemon-reload
    XJ=$(journalctl -u $u --since "$T0" --no-pager 2>&1 || true)
    if [ $rc = 0 ]; then
      printf '%s\n' "$XJ" | grep -qi 'dry run' || rollback "$u first run did not log 'dry run' (forced dry-run not proven); check the journal"
      echo "media-expiry: forced dry-run run OK (production mode untouched)"
    elif printf '%s\n' "$XJ" | grep -qi 'dry run' && printf '%s\n' "$XJ" | grep -q 'Due [0-9]* of [0-9]*' && printf '%s\n' "$XJ" | grep -qE 'Refused|Overdue' \
         && ! printf '%s\n' "$XJ" | grep -qE 'must be exactly|not finished|Error|ECONN|password authentication'; then
      # The job ran completely in dry-run and is reporting an EXPIRY INCIDENT (refused tripwire or overdue items). That is not a defect of this deploy:
      # warn loudly, alert, and carry on. (The unit's own OnFailure= also mails once per job per six hours.)
      echo "WARNING: media expiry reports an incident (not caused by this deploy; nothing was deleted):"; printf '%s\n' "$XJ" | grep -E 'Refused|Overdue|Due ' | tail -5
      systemctl start beachhero-alert@${EXP}-deploy-warning.service 2>&1 | tail -2 || true
      DEPLOY_WARNINGS="${DEPLOY_WARNINGS:-}media-expiry incident (Refused/Overdue) seen during the deploy; "
    else
      # crash, database error, unexpected mode value, or no dry-run proof: a real failure of the job itself
      rollback "$u forced dry run failed for a reason other than Refused/Overdue (rc=$rc): $(printf '%s\n' "$XJ" | tail -3 | tr '\n' ' ')"
    fi
    continue
  fi
  systemctl start "$u" || rollback "$u failed on its first run"
done
for t in $REL/deploy/media/*.timer; do
  tn=$(basename $t)
  # the expiry timer comes back only here, after the forced dry run passed; a new unit starts in dry-run because the env var is unset. A timer
  # found stopped, or one whose enablement changed during the deploy (a newer operator decision), stays exactly as it is, whatever the mode;
  # one this deploy stopped gets back its own enablement (enabled: enable --now; otherwise start only).
  if [ "$tn" = $EXP.timer ] && [ $EXP_ABSENT = 0 ]; then
    if [ $EXP_STOPPED = 0 ]; then
      echo "note: $tn stays paused as found before the deploy ($EXP_WAS_ENABLED/$EXP_WAS_ACTIVE, enablement untouched); resume only by the explicit $EXP_RESUME"
      DEPLOY_WARNINGS="${DEPLOY_WARNINGS:-}$tn left paused as found (no expiry runs and no overdue alarm until it is resumed); "
      continue
    fi
    if ! exp_still_found; then
      EXP_STOPPED=0
      echo "note: $tn stays stopped as the operator left it during the deploy (not started, enablement untouched); resume only by the explicit $EXP_RESUME"
      DEPLOY_WARNINGS="${DEPLOY_WARNINGS:-}$tn left stopped: its enablement changed during the deploy (operator decision kept; no expiry runs and no overdue alarm until it is resumed); "
      continue
    fi
    if [ "$EXP_WAS_ENABLED" != enabled ]; then systemctl start "$tn" || rollback "$tn did not start"; echo "note: $tn started again with its enablement as found ($EXP_WAS_ENABLED)"; continue; fi
  fi
  systemctl enable --now "$tn" || rollback "$tn did not enable"
done
echo "media-expiry mode in $BH_ETC/media-sweep.env: $(sed -n 's/^BEACHHERO_MEDIA_EXPIRY=//p' $BH_ETC/media-sweep.env 2>/dev/null | tail -1 | grep . || echo 'unset (= dry-run)')"
systemctl is-active beachhero >/dev/null || rollback "beachhero.service not active at the end"
# keep the current release plus the 2 newest others as rollback targets
CUR=$(readlink -f $BH_HOME/current)
# (grep finds nothing on a first deploy; under pipefail that must not fail a deploy that is already healthy)
{ ls -1dt $BH_HOME/releases/* | grep -vxF "$CUR" || true; } | tail -n +3 | xargs -r rm -rf
[ -z "${DEPLOY_WARNINGS:-}" ] || echo "WARNINGS: $DEPLOY_WARNINGS"
echo "deployed and healthy: $SHA"
