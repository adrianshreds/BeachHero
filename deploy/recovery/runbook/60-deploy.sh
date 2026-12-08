#!/usr/bin/env bash
# Deploy a prebuilt, checksummed release artifact. usage: 60-deploy.sh <artifact.tar.gz> <sha256-of-artifact> <git-sha>
# Artifact layout (repo-relative): apps/web/{.next,node_modules,package.json,scripts,src/...}, db/{migrations,provision-roles.sql}, deploy/media/*, MANIFEST.
# DRY RUN: set BH_DRY_RUN=1: verifies the artifact and prints the plan; changes nothing and starts nothing.
# GATE: a real deploy needs BH_DEPLOY_APPROVED=yes-adrian-approved (Adrian has not approved starting the app yet).
# HERO-16: refused while the restore marker exists (also on a first install), takes the one maintenance lock; BEFORE it stops a timer or installs
#   anything it makes the pgBackRest configuration root-managed (adopting the 50-backup.sh layout), pins the database on first install and runs the
#   release's own preflight; then it installs the release's restore proof and unit hooks and needs an open startup gate before migrating
#   (deploy/recovery/runbook/README.md).
# Media expiry (beachhero-media-expiry): the deploy NEVER deletes published media. Its timer is stopped for the deploy, the first run is forced to dry-run, and this script never writes BEACHHERO_MEDIA_EXPIRY.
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
  maint_lock nogate
fi
echo "$SUM  $ART" | sha256sum -c - || { echo "artifact checksum mismatch"; exit 1; }
if [ "${BH_DRY_RUN:-0}" = 1 ]; then
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; tar -xzf "$ART" -C $T
  grep -q "$SHA" $T/MANIFEST || { echo "DRY-RUN FAIL: MANIFEST does not name $SHA"; exit 1; }
  miss=0; for f in apps/web/package.json apps/web/scripts/db-migrate.mts apps/web/scripts/auth-schema.mts apps/web/scripts/http-timeouts.cjs apps/web/scripts/media-root-check.mts apps/web/node_modules/next/dist/bin/next apps/web/.next db/provision-roles.sql db/migrations deploy/media deploy/recovery/restore-proof.sh; do [ -e $T/$f ] || { echo "DRY-RUN FAIL: artifact lacks $f"; miss=1; }; done
  [ $miss = 0 ] || exit 1
  echo "DRY-RUN OK: artifact $SHA is complete. A real run would: adopt the pgBackRest configuration as root:postgres 0640 -> pin (first install) -> release proof preflight -> stop the expiry timer -> install the restore proof + unit hooks -> gate-check -> migrate ($(ls $T/db/migrations | wc -l) files) -> provision-roles -> auth-schema -> switch symlink -> restart beachhero -> health + 403-without-key -> run each deploy/media unit once -> enable timers; rollback on any failure"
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
if [ ! -e "$BH_PIN" ]; then /bin/bash -p "$REL_PROOF" pin || { echo "FAILED: could not pin the database (nothing stopped or switched)"; exit 1; }; fi
/bin/bash -p "$REL_PROOF" preflight || { echo "FAILED: the release's restore-proof preflight refused (nothing stopped or switched)"; exit 1; }
# the expiry timer must not fire mid-deploy with the production mode; the deploy re-enables it only after the forced dry run passed
EXP=beachhero-media-expiry
EXP_WAS_ENABLED=$(systemctl is-enabled $EXP.timer 2>/dev/null || true)
systemctl stop $EXP.timer 2>/dev/null || true
# The timer must never stay stopped after ANY exit of this script (failed migration, rollback, crash) unless a restore guard is ON or the code now
# in place has no media-expiry script (e.g. rolled back to an older release); the overdue alarm depends on the timer.
expiry_timer_back() {
  [ "$EXP_WAS_ENABLED" = enabled ] || return 0
  [ ! -e "$BH_MARKER" ] || { echo "note: restore guard is ON; $EXP.timer stays stopped"; return 0; }
  [ ! -x "$BH_PROOF" ] || "$BH_PROOF" gate-check >/dev/null 2>&1 || { echo "note: the startup gate is closed; $EXP.timer stays stopped"; return 0; }
  [ -e $BH_HOME/current/apps/web/scripts/media-expiry.mts ] || { echo "note: the release now in place has no media-expiry script; $EXP.timer stays stopped (re-enable it after the next release that has it)"; return 0; }
  systemctl is-active --quiet $EXP.timer || { systemctl enable --now $EXP.timer >/dev/null 2>&1 && echo "note: $EXP.timer re-enabled" || echo "WARNING: could not re-enable $EXP.timer: do it by hand"; }
}
trap expiry_timer_back EXIT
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

# HERO-16 restore guard, from THIS release, before anything writes the database: the proof tool (byte-identical, root-only) and the hooks of the
# app, the sweep, draft expiry and media expiry: skipped while the marker exists, refused (ExecStartPre=+, as root) unless the startup gate
# is open, so removing the marker by hand or starting a unit by hand does not reopen an unproven recovery.
install -m0755 -o root -g root "$REL_PROOF" $BH_PROOF
for u in beachhero beachhero-media-sweep beachhero-draft-expiry beachhero-media-expiry; do
  install -d /etc/systemd/system/$u.service.d
  printf '[Unit]\nConditionPathExists=!%s\n[Service]\nExecStartPre=+%s gate-check\n' "$BH_MARKER" "$BH_PROOF" >/etc/systemd/system/$u.service.d/restore-guard.conf
done
$BH_PROOF gate-check || { echo "FAILED: startup gate closed (unproven or unsupported recovery state): nothing switched"; exit 1; }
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
  # the expiry timer comes back only here, after the forced dry run passed; a new unit starts in dry-run because the env var is unset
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
