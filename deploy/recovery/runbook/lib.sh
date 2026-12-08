#!/usr/bin/env bash
# Shared settings for the BeachHero VPS runbook scripts. No secrets here.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
BH_USER=${BH_USER:-beachhero}
BH_HOME=/opt/beachhero
BH_DATA=/var/lib/beachhero
BH_MEDIA=$BH_DATA/media
BH_ETC=/etc/beachhero
BH_DOMAIN=${BH_DOMAIN:-beachhero.app}
BH_PORT=${BH_PORT:-3000}
BH_DB=${BH_DB:-beachhero}
need_root() { [ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }; }
log() { printf '\n== %s\n' "$*"; }

# HERO-16 recovery interlock. Fixed paths, never taken from the environment (the HERO-16 rehearsal replaces only this block).
# >>> recovery interlock constants (BEGIN)
BH_PROOF=/usr/local/sbin/beachhero-restore-proof        # installed byte-identical from the release by 60-deploy.sh
BH_MARKER=/var/lib/beachhero/RESTORE-IN-PROGRESS         # written only by "$BH_PROOF begin" (restore-guard.sh on)
BH_LOCK=/run/beachhero-maintenance.lock
BH_PIN=/etc/beachhero/recovery-pin
BH_REOPEN=/var/lib/beachhero-recovery/reopen-pending      # written by "$BH_PROOF release", removed by restore-guard.sh off once every timer is verified
BH_STATE=/var/lib/beachhero-recovery                      # restore-proof.sh records (root 0700)
BH_PGBR_CONF=/etc/pgbackrest/pgbackrest.conf
# <<< recovery interlock constants (END)
# A deploy that keeps the expiry timer stopped on purpose (HOLD, restore guard, release without the script) disables it and records the
# enablement it had here (root 0600). History for the operator only: no deploy reads it as permission; media-expiry-mode.sh resume uses it.
BH_EXP_HELD=/var/lib/beachhero-deploy/expiry-timer-held
# maint_lock [nogate|deploy|open]: the ONE maintenance interlock, taken by every entry point that can write the database or start the
# app (60-deploy.sh, migrate.sh, rollback.sh, delete-account.sh, media-expiry-mode.sh apply, restore-guard.sh). One exclusive
# lock that never waits (also held by restore-proof.sh, which inherits it on fd 9 from these scripts), then:
#   default  refuse while the restore marker exists, and require the startup gate (restore-proof.sh gate-check);
#   nogate   refuse while the marker exists, gate checked by the caller later;
#   deploy   60-deploy.sh only: as nogate, and a pin without the proof tool is allowed (BH_RESUME_FIRST_INSTALL=1) so an
#            interrupted first install can be resumed; the deploy validates that pin with the release's own preflight,
#            never rewrites it, and installs the proof and the hooks before anything else may run;
#   open     lock only (restore-guard.sh: it drives the recovery session itself).
# Default, nogate and deploy also refuse while a release is still bringing the timers back ($BH_REOPEN: restore-guard.sh off did not finish).
# Every mode but deploy refuses a host that has a recovery pin but no proof tool: the pin means HERO-16 was installed (an
# interrupted first install, or a removed tool) and only 60-deploy.sh may put the proof back.
maint_lock() {
  if [ "$(readlink "/proc/$$/fd/9" 2>/dev/null)" != "$BH_LOCK" ]; then exec 9>>"$BH_LOCK"; fi
  flock -n -x 9 || { echo "REFUSED: another maintenance task holds $BH_LOCK (deploy, migration, rollback, account deletion or a restore step); nothing was changed" >&2; exit 1; }
  [ "${1:-}" = open ] && return 0
  if [ -e "$BH_MARKER" ] || [ -L "$BH_MARKER" ]; then
    echo "REFUSED: the restore guard is on ($BH_MARKER): no deploy, migration, rollback, account deletion or expiry change until restore-guard.sh off proves the restore; nothing was changed" >&2; exit 1
  fi
  if [ -e "$BH_REOPEN" ] || [ -L "$BH_REOPEN" ]; then
    echo "REFUSED: a restore release has not finished: the timers are not verified back ($BH_REOPEN). Run restore-guard.sh off again (it retries them under this lock); nothing was changed" >&2; exit 1
  fi
  BH_RESUME_FIRST_INSTALL=0
  if [ ! -x "$BH_PROOF" ]; then
    if [ -e "$BH_PIN" ] || [ -L "$BH_PIN" ]; then
      [ "${1:-}" = deploy ] || { echo "REFUSED: $BH_PIN exists but $BH_PROOF is missing (HERO-16 was installed here, or a first install was interrupted): rerun 60-deploy.sh with the HERO-16 artifact; nothing was changed" >&2; exit 1; }
      BH_RESUME_FIRST_INSTALL=1
    fi
    return 0
  fi
  case "${1:-}" in nogate|deploy) return 0;; esac
  "$BH_PROOF" gate-check >/dev/null || { echo "REFUSED: the startup gate is closed ($BH_PROOF gate-check above); nothing was changed" >&2; exit 1; }
}

# HERO-16: the pgBackRest configuration must be root-managed (restore-proof.sh trusts the repository it names) and readable by
# postgres (archive-push and every pgBackRest call run as postgres). Accepted: root:postgres 0640, a regular file in a root:root
# 0755 directory without conf.d. The layout the live 50-backup.sh writes (postgres:postgres 0640 in that directory, no conf.d) is
# adopted by changing only the owner to root; contents, group and mode stay. Any other layout is refused with nothing changed.
# 60-deploy.sh runs this before it stops a timer or installs a hook; 50-backup.sh (candidate) writes root:postgres 0640 itself.
pgbr_config_adopt() {
  local f=$BH_PGBR_CONF d now
  d=$(dirname "$f")
  [ -d "$d" ] && [ ! -L "$d" ] && [ "$(stat -c '%U:%G %a' "$d")" = "root:root 755" ] \
    || { echo "REFUSED: $d must be a root:root 0755 directory (it is $(stat -c '%U:%G %a' "$d" 2>/dev/null || echo missing)); nothing was changed" >&2; return 1; }
  [ ! -e "$d/conf.d" ] && [ ! -L "$d/conf.d" ] || { echo "REFUSED: $d/conf.d exists (not the verified layout; pgBackRest merges it): review it by hand; nothing was changed" >&2; return 1; }
  [ -f "$f" ] && [ ! -L "$f" ] || { echo "REFUSED: $f must be a regular file, not a link (run 50-backup.sh first); nothing was changed" >&2; return 1; }
  now=$(stat -c '%U:%G %a' "$f")
  case "$now" in
    "root:postgres 640") echo "pgBackRest configuration: root:postgres 0640 (root-managed)";;
    "postgres:postgres 640")
      chown root "$f"
      [ "$(stat -c '%U:%G %a' "$f")" = "root:postgres 640" ] || { echo "REFUSED: could not adopt $f (now $(stat -c '%U:%G %a' "$f"))" >&2; return 1; }
      echo "pgBackRest configuration: adopted as root:postgres 0640 (was postgres:postgres 0640; contents unchanged)";;
    *) echo "REFUSED: $f is $now; expected root:postgres 640, or postgres:postgres 640 from 50-backup.sh (adopted); nothing was changed" >&2; return 1;;
  esac
  runuser -u postgres -- test -r "$f" || { echo "REFUSED: postgres cannot read $f (WAL archiving would stop)" >&2; return 1; }
}
