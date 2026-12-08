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
# <<< recovery interlock constants (END)
# maint_lock [nogate|open]: the ONE maintenance interlock, taken by every entry point that can write the database or start the
# app (60-deploy.sh, migrate.sh, rollback.sh, delete-account.sh, media-expiry-mode.sh apply, restore-guard.sh). One exclusive
# lock that never waits (also held by restore-proof.sh, which inherits it on fd 9 from these scripts), then:
#   default  refuse while the restore marker exists, and require the startup gate (restore-proof.sh gate-check);
#   nogate   refuse while the marker exists, gate checked by the caller later (60-deploy.sh installs the gate first);
#   open     lock only (restore-guard.sh: it drives the recovery session itself).
# A host that has a recovery pin but no proof tool is refused: the pin means HERO-16 was installed.
maint_lock() {
  if [ "$(readlink "/proc/$$/fd/9" 2>/dev/null)" != "$BH_LOCK" ]; then exec 9>>"$BH_LOCK"; fi
  flock -n -x 9 || { echo "REFUSED: another maintenance task holds $BH_LOCK (deploy, migration, rollback, account deletion or a restore step); nothing was changed" >&2; exit 1; }
  [ "${1:-}" = open ] && return 0
  if [ -e "$BH_MARKER" ] || [ -L "$BH_MARKER" ]; then
    echo "REFUSED: the restore guard is on ($BH_MARKER): no deploy, migration, rollback, account deletion or expiry change until restore-guard.sh off proves the restore; nothing was changed" >&2; exit 1
  fi
  if [ ! -x "$BH_PROOF" ]; then
    [ ! -e "$BH_PIN" ] || { echo "REFUSED: $BH_PIN exists but $BH_PROOF is missing (HERO-16 was installed here): reinstall it with 60-deploy.sh; nothing was changed" >&2; exit 1; }
    return 0
  fi
  [ "${1:-}" = nogate ] && return 0
  "$BH_PROOF" gate-check >/dev/null || { echo "REFUSED: the startup gate is closed ($BH_PROOF gate-check above); nothing was changed" >&2; exit 1; }
}
