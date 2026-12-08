#!/bin/bash -p
# HERO-16 restore proof (v2, "verified final position, bound and fenced"). Fail-closed: after a database restore the app,
# the sweep and every expiry stay down until this script has PROVEN that the restored cluster contains every transaction
# committed on the trusted original primary before it was fenced, so no deletion made before the incident comes back.
# Installed by 60-deploy.sh, byte-identical, as /usr/local/sbin/beachhero-restore-proof. Run as root. Driven by
# restore-guard.sh (on, capture, restore, off); 60-deploy.sh, migrate.sh, delete-account.sh and rollback.sh share its lock
# (deploy/recovery/runbook/).
#
#   pin              first install only (60-deploy.sh): trust the running primary and record its system identifier and
#                    timeline in the recovery pin. Refused when a pin or a restore marker exists. Only release moves it.
#   begin [MODE]     open a recovery session: the restore marker (the single maintenance interlock) holding a new session
#                    id and the expiry mode it found (MODE). From now on gate-check fails and every runbook entry refuses.
#   capture          on the OLD primary, still running, BEFORE anything is restored. Binds it to the pin (same system
#                    identifier, data directory, port and timeline, not behind the backup repository entry of that
#                    system), then FENCES the application database: no new connection for any role, the postgres
#                    superuser included (ALLOW_CONNECTIONS false), a fence comment with session and nonce, every session
#                    in it ended. Then forces a WAL switch, waits until pg_stat_archiver and the pgBackRest repository
#                    entry of that system hold the final segment, and records the final position root-only.
#   restore          the supported restore: refused without that capture; stops the fenced source, runs pgBackRest
#                    restore (default target, the captured timeline, --delta), starts the cluster, waits for it to
#                    promote and verifies. The restored copy is still fenced (the fence is in the replayed WAL).
#   verify           read-only proof on the restored cluster (see below). Prints PROVEN or NOT PROVEN.
#   release          verify again, check that this file and the unit hooks are the installed candidate, move the pin to
#                    the verified timeline, reopen the database and remove the marker. The only way to reopen.
#   gate-check       ExecStartPre=+ of the app, sweep, draft and media expiry units and every runbook entry: refuses while
#                    the marker exists, the pin is missing, the database is unreachable, fenced, on another system,
#                    data directory, port or timeline than the pin, or behind the backup repository entry of its system,
#                    the pgBackRest configuration is not root-managed, or the unit hooks are not installed. Startup is
#                    allowed only when all of that holds.
#   preflight        60-deploy.sh, run from the NEW release before it stops a timer or installs anything: every gate condition
#                    except the unit hooks (which the deploy installs next).
#   check-candidate  restore-guard.sh on, before it opens a session or stops anything: the installed proof is byte-identical to
#                    the release in place and the hooks are installed (what release will require). Read-only.
#   quiesced         restore-guard.sh on, after stopping: the media expiry timer and service are stopped, the timer is not
#                    enabled, and the expiry mode is dry-run, off or unset. capture, restore and release require the same.
#   status
#
# Release leaves $STATE/reopen-pending until restore-guard.sh off has brought every timer back and verified it; while it exists
# every runbook entry except restore-guard.sh refuses (lib.sh maint_lock), so a failed timer restart stays visible and off is
# simply run again.
#
# Accepted proof, all of it checked against the saved record and the pin, never typed in by the operator:
#   * same cluster: system identifier equal to the record and the pin, pinned data directory and port;
#   * correct history and far enough: still on the recorded timeline at or past the final position, or a later timeline
#     whose history file shows the recorded timeline left AT OR AFTER the final position;
#   * the fence of this session (comment with session id and nonce, connections closed) is in effect: a stale copy,
#     an older snapshot or a copy reopened after the capture does not have it;
#   * recovery has ended and no prepared transaction is pending.
# Anything else is refused and the guard stays on. The last archived WAL file or a control-file checkpoint is never
# treated as the final position. A capture that refuses writes no record; a retry in the same session is safe.
# Whole-host restores (a Hostinger backup or snapshot of the VPS) roll the pin, the marker, the records, the units and the
# in-VPS pgBackRest repository back together with the database; nothing inside the restored image can tell that from an
# ordinary boot, so they are NOT a supported path (deploy/recovery/runbook/README.md, "Whole-host restore: on hold").
# Output: ids, LSNs, times and counts only. Never personal data.
# "#!/bin/bash -p": no BASH_ENV/ENV file, no functions, SHELLOPTS or BASHOPTS are taken from the caller's environment.
set -euo pipefail
umask 077

# >>> production constants (BEGIN). The rehearsal builds its test copy by replacing ONLY the lines between these two
# markers. Nothing outside this block reads the environment: paths, the cluster, the repository identity and the
# mandatory checks below are fixed for production and cannot be changed by the caller.
PATH=/usr/sbin:/usr/bin:/sbin:/bin; export PATH
MODE=production
DB=beachhero
PG_DATA=/var/lib/postgresql/17/main
PG_SOCKET=/var/run/postgresql
PG_PORT=5432
PG_UNIT=postgresql@17-main.service
PGBR_CONF=/etc/pgbackrest/pgbackrest.conf
PGBR_STANZA=main
PGBR_REPO=/var/backups/beachhero/pgbackrest
STATE=/var/lib/beachhero-recovery
MARKER=/var/lib/beachhero/RESTORE-IN-PROGRESS
PIN=/etc/beachhero/recovery-pin
LOCK=/run/beachhero-maintenance.lock
INSTALLED=/usr/local/sbin/beachhero-restore-proof
RELEASE_COPY=/opt/beachhero/current/deploy/recovery/restore-proof.sh
UNIT_DIR=/etc/systemd/system
GUARDED_UNITS="beachhero beachhero-media-sweep beachhero-draft-expiry beachhero-media-expiry"
EXPIRY_UNIT=beachhero-media-expiry
EXPIRY_ENV=/etc/beachhero/media-sweep.env
ARCHIVE_WAIT=120
GATE_WAIT=30
RESTORE_WAIT=3600
OWNER_UID=0
need_owner() { [ "$(id -u)" = 0 ] || die "run as root (the pin, the marker and the records are root-only)"; }
sql() { runuser -u postgres -- env -i PATH="$PATH" LC_ALL=C.UTF-8 psql -X -q -At -v ON_ERROR_STOP=1 -h "$PG_SOCKET" -p "$PG_PORT" -U postgres -d postgres "$@"; }
pgbr() { runuser -u postgres -- env -i PATH="$PATH" LC_ALL=C.UTF-8 pgbackrest --config="$PGBR_CONF" --stanza="$PGBR_STANZA" --repo1-path="$PGBR_REPO" --repo=1 "$@"; }
pg_can_read() { runuser -u postgres -- test -r "$1"; }
unit_query() { systemctl "$1" "$2" 2>/dev/null || true; }
cluster_stop() { systemctl stop "$PG_UNIT"; }
cluster_start() { systemctl start "$PG_UNIT"; }
cluster_restore() { pgbr --pg1-path="$PG_DATA" --type=default --target-timeline="$1" --delta restore; }
# <<< production constants (END)

FENCE_PREFIX=beachhero-restore-fence:v2
TARGET_HINT="the supported restore is restore-guard.sh restore: default target (the whole archive) on the captured timeline; a --type=immediate, time, name or lsn target cannot reach the final position by construction"
SEP=$'\037'

die() { echo "REFUSED: $*" >&2; exit 1; }
hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
q() { sql -c "$1"; }
field() { sed -n "s/^$1=//p" "$2" | head -1; }
# A root-only state file: regular, not a link, owned by OWNER_UID, mode 0600 or 0400. With "dir", its directory must
# also belong to OWNER_UID and not be writable by group or others.
private_file() {
  local f=$1 d
  [ -f "$f" ] && [ ! -L "$f" ] || return 1
  [ "$(stat -c %u "$f")" = "$OWNER_UID" ] || die "$f is not owned by uid $OWNER_UID"
  case "$(stat -c %a "$f")" in 400|600) ;; *) die "$f must be mode 0600 or 0400 (it is $(stat -c %a "$f"))";; esac
  if [ "${2:-}" = dir ]; then
    d=$(dirname "$f")
    [ "$(stat -c %u "$d")" = "$OWNER_UID" ] || die "$d is not owned by uid $OWNER_UID"
    case "$(stat -c %A "$d")" in ?????w????|????????w?) die "$d is writable by group or others";; esac
  fi
  return 0
}
state_dir() {
  [ -d "$STATE" ] || install -d -m 0700 "$STATE"
  [ ! -L "$STATE" ] && [ "$(stat -c '%u %a' "$STATE")" = "$OWNER_UID 700" ] || die "$STATE must be a directory of uid $OWNER_UID, mode 0700"
}
# The single maintenance interlock, part 1: one exclusive lock that never waits, shared with 60-deploy.sh, migrate.sh,
# delete-account.sh, rollback.sh and restore-guard.sh (inherited on fd 9 when one of them calls this script).
take_lock() {
  if [ "$(readlink "/proc/$$/fd/9" 2>/dev/null)" != "$LOCK" ]; then exec 9>>"$LOCK"; fi
  flock -n -x 9 || die "another maintenance task holds $LOCK (a deploy, migration, rollback, account deletion or restore step is running); nothing was changed"
}
# Part 2: the restore marker. It holds the session id; nothing else does.
read_marker() {
  [ -e "$MARKER" ] || [ -L "$MARKER" ] || return 1
  private_file "$MARKER" || die "restore marker $MARKER is not a regular root-only file: it stays on"
  [ "$(field format "$MARKER")" = beachhero-restore-marker-v2 ] || die "restore marker $MARKER has no recovery session (a legacy or hand-made marker): the guard stays on; resolve it by hand"
  M_SESSION=$(field session "$MARKER"); [[ $M_SESSION =~ ^[0-9a-f]{32}$ ]] || die "malformed restore marker $MARKER"
  return 0
}
read_pin() {
  private_file "$PIN" dir || die "recovery pin $PIN missing: unsupported startup (a disk or host image without the guard state, or HERO-16 not installed by 60-deploy.sh); stay offline"
  [ "$(field format "$PIN")" = beachhero-recovery-pin-v1 ] || die "unknown recovery pin format in $PIN"
  PIN_SYSID=$(field system_identifier "$PIN"); PIN_TLI=$(field timeline "$PIN")
  [[ $PIN_SYSID =~ ^[0-9]+$ && $PIN_TLI =~ ^[0-9]+$ ]] || die "malformed recovery pin $PIN"
  [ "$(field data_directory "$PIN")" = "$PG_DATA" ] && [ "$(field port "$PIN")" = "$PG_PORT" ] \
    && [ "$(field stanza "$PIN")" = "$PGBR_STANZA" ] && [ "$(field repo_path "$PIN")" = "$PGBR_REPO" ] \
    || die "recovery pin $PIN names another cluster or repository than this script's production constants"
}
write_pin() {   # system identifier, timeline, reason
  local t="$PIN.tmp.$$"
  { echo "format=beachhero-recovery-pin-v1"; echo "system_identifier=$1"; echo "timeline=$2"; echo "data_directory=$PG_DATA"
    echo "port=$PG_PORT"; echo "stanza=$PGBR_STANZA"; echo "repo_path=$PGBR_REPO"; echo "pinned_at=$(date -u +%FT%TZ)"; echo "reason=$3"; } >"$t"
  chmod 0600 "$t"; mv -f "$t" "$PIN"
}
# The repository configuration may not point anywhere else and is root-managed: a regular file owned by OWNER_UID in a
# directory owned by OWNER_UID, neither writable by group or others, no include directory (conf.d) beside it, readable by
# postgres (archive-push and every pgBackRest call run as postgres: root:postgres 0640, lib.sh pgbr_config_adopt), no remote
# repository host, the pinned repository and data paths. (Repository path, stanza and repo 1 are also forced on every command.)
repo_config_check() {
  local d; d=$(dirname "$PGBR_CONF")
  [ -f "$PGBR_CONF" ] && [ ! -L "$PGBR_CONF" ] && [ "$(stat -c %u "$PGBR_CONF")" = "$OWNER_UID" ] \
    || die "$PGBR_CONF must exist and belong to uid $OWNER_UID (root-managed; 60-deploy.sh adopts the 50-backup.sh layout)"
  case "$(stat -c %A "$PGBR_CONF")" in ?????w????|????????w?) die "$PGBR_CONF is writable by group or others";; esac
  [ -d "$d" ] && [ ! -L "$d" ] && [ "$(stat -c %u "$d")" = "$OWNER_UID" ] || die "$d must be a directory of uid $OWNER_UID"
  case "$(stat -c %A "$d")" in ?????w????|????????w?) die "$d is writable by group or others";; esac
  [ ! -e "$d/conf.d" ] && [ ! -L "$d/conf.d" ] || die "$d/conf.d exists: pgBackRest would merge files from it; not the verified layout"
  pg_can_read "$PGBR_CONF" || die "postgres cannot read $PGBR_CONF (WAL archiving would stop): expected root:postgres 0640"
  ! grep -qE '^[[:space:]]*repo[0-9]+-host[[:space:]]*=' "$PGBR_CONF" || die "$PGBR_CONF names a remote repository host; the pinned repository is $PGBR_REPO"
  grep -qxE "[[:space:]]*repo1-path[[:space:]]*=[[:space:]]*$PGBR_REPO[[:space:]]*" "$PGBR_CONF" \
    && grep -qxE "[[:space:]]*pg1-path[[:space:]]*=[[:space:]]*$PG_DATA[[:space:]]*" "$PGBR_CONF" \
    || die "$PGBR_CONF does not name the pinned repository ($PGBR_REPO) and data directory ($PG_DATA)"
}
# Archive max of the repository entries that belong to this system: db[].system-id -> its id and repo-key ->
# archive[].database. Other systems' entries (an older cluster, another repository) are never used. Non-zero (fail
# closed) when the repository cannot be read (1), has no entry for this system (2) or no archived WAL for it (3).
repo_max() {
  local sysid=$1 info line keys=() best=""
  info=$(pgbr --output=json info 2>/dev/null) || return 1
  info=$(tr -d '[:space:]' <<<"$info")
  while IFS= read -r line; do
    [[ $line =~ ^\{\"id\":([0-9]+),\"repo-key\":([0-9]+),\"system-id\":([0-9]+), ]] || continue
    [ "${BASH_REMATCH[3]}" = "$sysid" ] && keys+=("${BASH_REMATCH[1]}/${BASH_REMATCH[2]}")
  done < <(grep -oE '\{"id":[0-9]+,"repo-key":[0-9]+,"system-id":[0-9]+,"version":"[^"]*"\}' <<<"$info" || true)
  [ ${#keys[@]} -gt 0 ] || return 2
  while IFS= read -r line; do
    [[ $line =~ ^\{\"database\":\{\"id\":([0-9]+),\"repo-key\":([0-9]+)\},\"id\":\"[^\"]*\",\"max\":\"([0-9A-F]{24})\" ]] || continue
    printf '%s\n' "${keys[@]}" | grep -qxF "${BASH_REMATCH[1]}/${BASH_REMATCH[2]}" || continue
    if [ -z "$best" ] || [[ ${BASH_REMATCH[3]} > $best ]]; then best=${BASH_REMATCH[3]}; fi
  done < <(grep -oE '\{"database":\{"id":[0-9]+,"repo-key":[0-9]+\},"id":"[^"]*","max":"[0-9A-F]{24}","min":"[0-9A-F]{24}"\}' <<<"$info" || true)
  [ -n "$best" ] || return 3
  echo "$best"
}
repo_max_or_die() {   # system identifier; sets RMAX
  local rc=0; RMAX=$(repo_max "$1") || rc=$?
  case $rc in
    0) ;;
    1) die "cannot read the pgBackRest repository (stanza $PGBR_STANZA, $PGBR_REPO); the repository check is mandatory";;
    2) die "the pgBackRest repository has no entry for system $1 (another cluster's repository, or an unknown info layout); the repository check is mandatory";;
    *) die "the pgBackRest repository entry of system $1 has no archived WAL; the repository check is mandatory";;
  esac
}
# One look at the cluster through the maintenance database (the application database may be fenced). Sets O_*.
observe() {
  local out
  out=$(sql -F "$SEP" -c "select (select system_identifier from pg_control_system()), current_setting('data_directory'),
      current_setting('port'), pg_is_in_recovery(),
      case when pg_is_in_recovery() then '' else pg_walfile_name(pg_current_wal_insert_lsn()) end,
      case when pg_is_in_recovery() then '' else pg_current_wal_insert_lsn()::text end,
      (select timeline_id from pg_control_checkpoint()),
      coalesce((select datallowconn::text from pg_database where datname = '$DB'), 'missing'),
      coalesce((select shobj_description(oid, 'pg_database') from pg_database where datname = '$DB'), ''),
      (select count(*) from pg_prepared_xacts where database = '$DB')" 2>/dev/null) || return 1
  IFS="$SEP" read -r O_SYSID O_DATA O_PORT O_REC O_WALFILE O_LSN O_CKPT_TLI O_ALLOW O_COMMENT O_PREPARED <<<"$out" || true
  [[ $O_SYSID =~ ^[0-9]+$ ]] || return 1
  if [ "$O_REC" = f ]; then O_TLI=$((16#${O_WALFILE:0:8})); else O_TLI=$O_CKPT_TLI; fi
  return 0
}
observe_wait() {   # seconds
  local i
  for ((i = 0; i <= $1; i++)); do observe && return 0; [ "$i" = "$1" ] || sleep 1; done
  return 1
}
# The repository must not be ahead of this cluster: no WAL of this system on a later timeline, nor a later segment on the
# same timeline (an older copy of the database). Appends to the array named by $1.
repo_not_ahead() {
  local -n ra_out=$1
  repo_max_or_die "$O_SYSID"
  local rt=$((16#${RMAX:0:8}))
  if [ "$rt" -gt "$O_TLI" ]; then ra_out+=("the backup repository has WAL of this system on a later timeline ($RMAX): a promoted copy archived there; this cluster is not the newest history")
  elif [ "$rt" = "$O_TLI" ] && [[ $RMAX > $O_WALFILE ]]; then ra_out+=("this cluster is behind the backup repository (its WAL ends in $O_WALFILE, the repository holds $RMAX): an older copy of the database")
  fi
  return 0
}
expected_dropin() { printf '[Unit]\nConditionPathExists=!%s\n[Service]\nExecStartPre=+%s gate-check\n' "$MARKER" "$INSTALLED"; }
hooks_installed() {   # appends to the array named by $1
  local -n hk_out=$1; local u f
  for u in $GUARDED_UNITS; do
    f=$UNIT_DIR/$u.service.d/restore-guard.conf
    [ -f "$f" ] && [ "$(cat "$f")" = "$(expected_dropin)" ] || hk_out+=("the restore-guard hook of $u is missing or not the installed one ($f)")
  done
  return 0
}
candidate_installed() {   # appends to the array named by $1
  local -n ci_out=$1
  if [ ! -f "$RELEASE_COPY" ]; then ci_out+=("the release in place has no $RELEASE_COPY: it predates HERO-16 (for example after an automatic rollback), so a recovery could not be released")
  elif ! cmp -s "$INSTALLED" "$RELEASE_COPY"; then ci_out+=("$INSTALLED is not byte-identical to the release's $RELEASE_COPY (install it with 60-deploy.sh)"); fi
  hooks_installed "$1"
}
# The media expiry is quiesced for a recovery: its timer and service stopped, the timer not enabled (it would come back at
# boot), and the mode file a regular file of OWNER_UID closed to group and others saying dry-run, off or nothing (= dry-run).
# restore-guard.sh on does this after begin; a Guard On interrupted before it finished leaves it incomplete, and capture,
# restore and release refuse until on runs again. (The units live in $UNIT_DIR, where systemctl mask cannot work.)
expiry_mode() {   # prints the mode (empty = unset); non-zero when the file is unsafe or unreadable
  [ -e "$EXPIRY_ENV" ] || [ -L "$EXPIRY_ENV" ] || return 0
  [ -f "$EXPIRY_ENV" ] && [ ! -L "$EXPIRY_ENV" ] && [ "$(stat -c %u "$EXPIRY_ENV")" = "$OWNER_UID" ] || return 1
  case "$(stat -c %A "$EXPIRY_ENV")" in ?????w????|????????w?) return 1;; esac
  sed -n 's/^[[:space:]]*BEACHHERO_MEDIA_EXPIRY[[:space:]]*=[[:space:]]*//p' "$EXPIRY_ENV" | tail -1
}
expiry_quiesced() {   # appends to the array named by $1
  local -n eq_out=$1
  local u s m
  for u in "$EXPIRY_UNIT.timer" "$EXPIRY_UNIT.service"; do
    s=$(unit_query is-active "$u")
    case $s in inactive|failed) ;; *) eq_out+=("$u is ${s:-in an unknown state}, not stopped: Guard On did not finish (run restore-guard.sh on again)");; esac
  done
  s=$(unit_query is-enabled "$EXPIRY_UNIT.timer")
  case $s in disabled|masked|not-found) ;; *) eq_out+=("$EXPIRY_UNIT.timer is ${s:-in an unknown state}: it would start again at boot; Guard On did not finish (run restore-guard.sh on again)");; esac
  if ! m=$(expiry_mode); then eq_out+=("$EXPIRY_ENV is not a regular file of uid $OWNER_UID closed to group and others, or it cannot be read")
  else case $m in ""|dry-run|off) ;; *) eq_out+=("the media expiry mode is '$m', not dry-run, off or unset: Guard On did not finish (run restore-guard.sh on again)");; esac; fi
  return 0
}
refuse_all() {   # header, reasons...
  local h=$1; shift
  printf 'NOT PROVEN: %s\n' "$@" >&2
  die "$h"
}

load_record() {
  read_marker || die "no restore marker: no recovery session is open (restore-guard.sh on, then capture)"
  REC=$STATE/final-position.$M_SESSION
  private_file "$REC" || die "no final-position record for session $M_SESSION: without a capture taken from the pinned original primary there is no proof; stay guarded"
  [ "$(field format "$REC")" = beachhero-restore-proof-v2 ] || die "unknown record format in $REC"
  REC_SESSION=$(field session "$REC"); REC_NONCE=$(field nonce "$REC"); REC_SYSID=$(field system_identifier "$REC")
  REC_TLI=$(field timeline "$REC"); REC_LSN=$(field final_lsn "$REC")
  [ "$REC_SESSION" = "$M_SESSION" ] || die "record belongs to session $REC_SESSION, not the open session $M_SESSION"
  [[ $REC_NONCE =~ ^[0-9a-f]{64}$ && $REC_SYSID =~ ^[0-9]+$ && $REC_TLI =~ ^[0-9]+$ && $REC_LSN =~ ^[0-9A-F]+/[0-9A-F]+$ ]] \
    || die "malformed record $REC"
  FENCE="$FENCE_PREFIX:$REC_SESSION:$REC_NONCE"
}

verify() {
  load_record; read_pin
  observe || die "cannot reach the restored cluster; it stays guarded"
  local reasons=() reached hist sw=""
  OBS_SWITCH=none
  [ "$O_REC" = f ] || reasons+=("the cluster is still in recovery: let the restore finish and promote ($TARGET_HINT)")
  [ "$O_SYSID" = "$REC_SYSID" ] || reasons+=("wrong cluster: system identifier $O_SYSID, recorded $REC_SYSID")
  [ "$O_SYSID" = "$PIN_SYSID" ] || reasons+=("system identifier $O_SYSID is not the pinned $PIN_SYSID")
  [ "$O_DATA" = "$PG_DATA" ] || reasons+=("wrong data directory $O_DATA (pinned $PG_DATA)")
  [ "$O_PORT" = "$PG_PORT" ] || reasons+=("wrong port $O_PORT (pinned $PG_PORT)")
  if [ "$O_REC" = f ]; then
    if [ "$O_TLI" = "$REC_TLI" ]; then
      reached=$(q "select '$O_LSN'::pg_lsn >= '$REC_LSN'::pg_lsn")
      [ "$reached" = t ] || reasons+=("on timeline $O_TLI the cluster is at $O_LSN, short of the final position $REC_LSN")
      sw="(same timeline, at $O_LSN)"
    elif [ "$O_TLI" -lt "$REC_TLI" ]; then
      reasons+=("wrong history: the cluster is on timeline $O_TLI, older than the recorded timeline $REC_TLI")
    else
      hist=$(q "select pg_read_file('pg_wal/' || lpad(upper(to_hex($O_TLI)), 8, '0') || '.history')") \
        || die "cannot read the history file of timeline $O_TLI"
      sw=$(awk -v t="$REC_TLI" '$1 == t { print $2; exit }' <<<"$hist")
      if [ -z "$sw" ]; then
        reasons+=("wrong history: timeline $O_TLI does not descend from the recorded timeline $REC_TLI")
      else
        [[ $sw =~ ^[0-9A-F]+/[0-9A-F]+$ ]] || die "unreadable history file"
        reached=$(q "select '$sw'::pg_lsn >= '$REC_LSN'::pg_lsn")
        [ "$reached" = t ] || reasons+=("recovery left timeline $REC_TLI at $sw, before the final position $REC_LSN: committed data is missing")
        OBS_SWITCH=$sw; sw="(timeline $REC_TLI left at $sw, now timeline $O_TLI)"
      fi
    fi
  fi
  [ "$O_COMMENT" = "$FENCE" ] || reasons+=("the fence of this session is missing: this is not the history the capture was taken on, or it stops before it")
  [ "$O_ALLOW" = false ] || reasons+=("the application database accepts connections ($O_ALLOW): the fence of this session is not in effect (reopened after the capture, or another history)")
  [ "$O_PREPARED" = 0 ] || reasons+=("$O_PREPARED prepared transaction(s) pending")
  [ ${#reasons[@]} = 0 ] || refuse_all "restore not proven complete for session $REC_SESSION; the app and the expiry stay guarded ($TARGET_HINT)" "${reasons[@]}"
  OBS_TLI=$O_TLI; OBS_LSN=$O_LSN; OBS_SYSID=$O_SYSID
  echo "PROVEN (verified final position): system $O_SYSID, final position $REC_LSN on timeline $REC_TLI reached $sw, fence of session $REC_SESSION in effect"
}

gate() {   # every startup condition except the marker ("nohooks": also except the hooks); appends to the array named by $1
  local -n gt_out=$1
  read_pin; repo_config_check
  [ "${2:-}" = nohooks ] || hooks_installed "$1"
  observe_wait "$GATE_WAIT" || { gt_out+=("the database is unreachable at $PG_SOCKET:$PG_PORT after ${GATE_WAIT}s"); return 0; }
  [ "$O_REC" = f ] || gt_out+=("the database is in recovery")
  [ "$O_SYSID" = "$PIN_SYSID" ] || gt_out+=("system identifier $O_SYSID is not the pinned $PIN_SYSID")
  [ "$O_DATA" = "$PG_DATA" ] || gt_out+=("data directory $O_DATA is not the pinned $PG_DATA")
  [ "$O_PORT" = "$PG_PORT" ] || gt_out+=("port $O_PORT is not the pinned $PG_PORT")
  [ "$O_TLI" = "$PIN_TLI" ] || gt_out+=("timeline $O_TLI is not the pinned $PIN_TLI: a restore that restore-proof.sh did not prove (a hand restore or an old image)")
  [ "$O_ALLOW" = true ] || gt_out+=("the application database is fenced or missing (connections: $O_ALLOW): an unfinished recovery session")
  [[ $O_COMMENT != "$FENCE_PREFIX"* ]] || gt_out+=("the application database carries a restore fence")
  if [ "$O_REC" = f ] && [ "$O_SYSID" = "$PIN_SYSID" ]; then repo_not_ahead "$1"; fi
  return 0
}

case "${1:-status}" in
  pin)
    need_owner; take_lock
    if [ -e "$PIN" ]; then read_pin; die "a recovery pin already exists (system $PIN_SYSID, timeline $PIN_TLI); only release moves it"; fi
    ! read_marker || die "restore marker present (session $M_SESSION): nothing is pinned during a recovery"
    repo_config_check
    observe || die "cannot reach the cluster at $PG_SOCKET:$PG_PORT; nothing was pinned"
    r=()
    [ "$O_REC" = f ] || r+=("the cluster is in recovery")
    [ "$O_DATA" = "$PG_DATA" ] || r+=("data directory $O_DATA is not $PG_DATA")
    [ "$O_PORT" = "$PG_PORT" ] || r+=("port $O_PORT is not $PG_PORT")
    [ "$O_ALLOW" = true ] || r+=("the application database is fenced or missing ($O_ALLOW)")
    [[ $O_COMMENT != "$FENCE_PREFIX"* ]] || r+=("the application database carries a restore fence")
    if [ "$O_REC" = f ]; then repo_not_ahead r; fi
    [ ${#r[@]} = 0 ] || refuse_all "nothing was pinned" "${r[@]}"
    [ -d "$(dirname "$PIN")" ] || install -d -m 0755 "$(dirname "$PIN")"
    write_pin "$O_SYSID" "$O_TLI" "first install (trust on first use)"; read_pin
    echo "PINNED: system $O_SYSID, timeline $O_TLI, $PG_DATA port $PG_PORT, repository $PGBR_REPO (archive max $RMAX)";;

  begin)
    need_owner; take_lock
    if read_marker; then echo "recovery session $M_SESSION already open"; exit 0; fi
    mode=${2:-unset}; [[ $mode =~ ^(apply|dry-run|off|unset)$ ]] || die "the expiry mode must be apply, dry-run, off or unset"
    state_dir
    s=$(hex 16); t="$MARKER.tmp.$$"
    { echo "format=beachhero-restore-marker-v2"; echo "session=$s"; echo "opened_at=$(date -u +%FT%TZ)"; echo "expiry_mode_before=$mode"; } >"$t"
    chmod 0600 "$t"; mv -f "$t" "$MARKER"
    echo "recovery session $s opened: app start, expiry, deploy, migration, rollback and account deletion are refused until restore-proof.sh release";;

  capture)
    need_owner; take_lock
    read_marker || die "no restore marker: run restore-guard.sh on first (it stops the app and the timers)"
    s=$M_SESSION; state_dir
    [ ! -e "$STATE/final-position.$s" ] || die "session $s already has a record; captures are taken once"
    read_pin; repo_config_check
    observe || die "cannot reach the source cluster at $PG_SOCKET:$PG_PORT: without the original primary running there is no proof; nothing was recorded, stay guarded"
    r=()
    [ "$O_REC" = f ] || r+=("the cluster is in recovery: capture runs on the original primary")
    [ "$O_SYSID" = "$PIN_SYSID" ] || r+=("not the pinned cluster: system identifier $O_SYSID, pinned $PIN_SYSID")
    [ "$O_DATA" = "$PG_DATA" ] || r+=("data directory $O_DATA is not the pinned $PG_DATA")
    [ "$O_PORT" = "$PG_PORT" ] || r+=("port $O_PORT is not the pinned $PG_PORT")
    [ "$O_TLI" = "$PIN_TLI" ] || r+=("timeline $O_TLI, pinned $PIN_TLI: a promoted copy or an unproven restore, not the trusted original primary")
    if [ "$O_ALLOW" != true ] && [[ $O_COMMENT != "$FENCE_PREFIX:$s:"* ]]; then r+=("the application database is closed by something other than this session ($O_ALLOW)"); fi
    [ "$O_PREPARED" = 0 ] || r+=("$O_PREPARED prepared transaction(s) pending: commit or roll them back first")
    if [ "$O_REC" = f ] && [ "$O_SYSID" = "$PIN_SYSID" ]; then repo_not_ahead r; fi
    expiry_quiesced r
    [ ${#r[@]} = 0 ] || refuse_all "capture refused: the source is not bound to the pin or the expiry is not quiesced (nothing was fenced or recorded)" "${r[@]}"
    repo_before=$RMAX
    nonce=$(hex 32)
    # The fence: from the maintenance database, close the application database to every new connection (all roles,
    # the postgres superuser included), mark it with this session, and end every session in it. Kept until release.
    sql >/dev/null <<SQL || die "could not fence the application database (nothing was recorded)"
set synchronous_commit = on;
alter database $DB allow_connections false;
comment on database $DB is '$FENCE_PREFIX:$s:$nonce';
SQL
    : >"$STATE/fenced.$s"; chmod 0600 "$STATE/fenced.$s"
    others=1
    for _ in $(seq 1 40); do
      others=$(q "select count(pg_terminate_backend(pid)) from pg_stat_activity where datname = '$DB' and pid <> pg_backend_pid() and backend_type <> 'autovacuum worker'")
      [ "$others" = 0 ] && break; sleep 0.5
    done
    [ "$others" = 0 ] || die "$others session(s) in $DB did not end; the database stays fenced, nothing was recorded"
    prepared=$(q "select count(*) from pg_prepared_xacts where database = '$DB'")
    [ "$prepared" = 0 ] || die "$prepared prepared transaction(s) appeared before the fence; the database stays fenced and nothing was recorded (a DBA decision: they can only be resolved inside $DB)"
    # Every transaction of the application database is now committed or gone: take the position after the fence and
    # push it to the archive.
    out=$(sql <<SQL
select pg_current_wal_insert_lsn();
select pg_switch_wal();
select pg_current_wal_flush_lsn();
select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
select checkpoint_lsn || ' ' || timeline_id from pg_control_checkpoint();
SQL
) || die "capture failed after the fence (the database stays fenced, nothing was recorded)"
    mapfile -t v <<<"$out"
    final=${v[0]}; flushed=${v[2]}; at=${v[3]}; ckpt=${v[4]:-unknown}
    [ "$(q "select '$flushed'::pg_lsn >= '$final'::pg_lsn")" = t ] || die "final position $final not flushed (flush $flushed)"
    walfile=$(q "select pg_walfile_name('$final')"); tli=$((16#${walfile:0:8}))
    [ "$tli" = "$PIN_TLI" ] || die "timeline changed during the capture ($tli)"
    archived=no; last=""
    for _ in $(seq 1 "$ARCHIVE_WAIT"); do
      last=$(q "select coalesce(last_archived_wal, '') from pg_stat_archiver")
      if [[ $last =~ ^[0-9A-F]{24}$ && ${last:0:8} == "${walfile:0:8}" && ! $last < $walfile ]]; then archived=yes; break; fi
      sleep 1
    done
    [ "$archived" = yes ] || die "the final segment $walfile is not archived after ${ARCHIVE_WAIT}s (last archived: ${last:-none}); no record was written and the database stays fenced: fix the archive, then run capture again"
    # Second, read-only source: the repository entry of this system. Never 'pgbackrest check' (it switches and archives
    # another segment after the fence).
    repo_max_or_die "$PIN_SYSID"
    [ "${RMAX:0:8}" = "${walfile:0:8}" ] && [[ ! $RMAX < $walfile ]] \
      || die "the pgBackRest repository archive max of system $PIN_SYSID is $RMAX, short of the final segment $walfile; no record was written, run capture again"
    tmp=$STATE/.final-position.$s.tmp
    { echo "format=beachhero-restore-proof-v2"; echo "session=$s"; echo "nonce=$nonce"; echo "system_identifier=$PIN_SYSID"
      echo "timeline=$tli"; echo "final_lsn=$final"; echo "final_walfile=$walfile"; echo "captured_at=$at"
      echo "data_directory=$O_DATA"; echo "archived=$archived"; echo "repo_archive_max=$RMAX"; echo "repo_archive_max_before_fence=$repo_before"
      echo "fence=database $DB closed to new connections, comment $FENCE_PREFIX:<session>:<nonce>"
      echo "audit_checkpoint=$ckpt (old primary control-file checkpoint LSN and timeline: audit only, never proof)"; } >"$tmp"
    chmod 0400 "$tmp"; sync "$tmp" 2>/dev/null || true; mv "$tmp" "$STATE/final-position.$s"
    echo "CAPTURED: session $s, pinned system $PIN_SYSID, final position $final on timeline $tli (segment $walfile archived, repository max $RMAX); database $DB fenced until release";;

  restore)
    need_owner; take_lock
    load_record; read_pin; repo_config_check
    [ -e "$STATE/fenced.$REC_SESSION" ] || die "session $REC_SESSION never fenced the source"
    r=(); expiry_quiesced r
    [ ${#r[@]} = 0 ] || refuse_all "the expiry is not quiesced; nothing was stopped or restored" "${r[@]}"
    if observe; then
      [ "$O_SYSID" = "$REC_SYSID" ] && [ "$O_TLI" = "$REC_TLI" ] && [ "$O_ALLOW" = false ] && [ "$O_COMMENT" = "$FENCE" ] \
        || die "the running cluster is not the fenced source of session $REC_SESSION (system $O_SYSID, timeline $O_TLI, connections $O_ALLOW): nothing was stopped or restored (if it is a failed restore of this session, stop it by hand with systemctl stop $PG_UNIT, then run restore again)"
      cluster_stop || die "could not stop the source cluster; nothing was restored"
    fi
    ! observe || die "the cluster still answers after the stop; nothing was restored"
    echo "restore: source stopped; pgBackRest restore, default target, timeline $REC_TLI, --delta"
    cluster_restore "$REC_TLI" || die "pgBackRest restore failed; the cluster stays stopped and guarded"
    cluster_start || die "the restored cluster did not start; it stays guarded"
    promoted=no
    for ((i = 0; i < RESTORE_WAIT; i += 2)); do
      if observe && [ "$O_REC" = f ]; then promoted=yes; break; fi
      sleep 2
    done
    [ "$promoted" = yes ] || die "the restored cluster did not finish recovery within ${RESTORE_WAIT}s; it stays guarded"
    verify;;

  verify) need_owner; verify;;

  release)
    need_owner; take_lock
    load_record; read_pin; repo_config_check
    r=(); candidate_installed r; expiry_quiesced r
    [ ${#r[@]} = 0 ] || refuse_all "the installed guard is not the release candidate or the expiry is not quiesced; nothing was reopened" "${r[@]}"
    REL=$STATE/released.$REC_SESSION
    if [ -e "$REL" ]; then   # resuming an interrupted release: the proof was taken and kept before anything reopened
      private_file "$REL" || die "unreadable $REL"
      OBS_TLI=$(field verified_timeline "$REL")
      observe || die "cannot reach the cluster"
      [ "$O_SYSID" = "$REC_SYSID" ] && [ "$O_TLI" = "$OBS_TLI" ] && { [ "$O_COMMENT" = "$FENCE" ] || [ -z "$O_COMMENT" ]; } \
        || die "the cluster is not the one released for session $REC_SESSION"
    else
      verify
      { echo "session=$REC_SESSION"; echo "released_at=$(date -u +%FT%TZ)"; echo "system_identifier=$OBS_SYSID"
        echo "recorded_timeline=$REC_TLI"; echo "recorded_final_lsn=$REC_LSN"; echo "verified_timeline=$OBS_TLI"
        echo "verified_current_lsn=$OBS_LSN"; echo "verified_switchpoint=$OBS_SWITCH"; echo "installed_sha256=$(sha256sum "$INSTALLED" | cut -c1-64)"
      } >"$STATE/.released.$REC_SESSION.tmp"
      chmod 0400 "$STATE/.released.$REC_SESSION.tmp"; mv "$STATE/.released.$REC_SESSION.tmp" "$REL"
    fi
    write_pin "$REC_SYSID" "$OBS_TLI" "release of session $REC_SESSION"
    sql >/dev/null <<SQL || die "could not reopen the application database; the marker stays"
comment on database $DB is null;
alter database $DB allow_connections true;
SQL
    r=(); gate r
    [ ${#r[@]} = 0 ] || refuse_all "released the proof but the startup gate is still closed; the marker stays" "${r[@]}"
    # The timers are not back yet: restore-guard.sh off brings them back and removes this file only once each is verified.
    t="$STATE/.reopen-pending.tmp.$$"
    { echo "format=beachhero-reopen-pending-v1"; echo "session=$REC_SESSION"; echo "released_at=$(date -u +%FT%TZ)"; } >"$t"
    chmod 0600 "$t"; mv -f "$t" "$STATE/reopen-pending"
    rm -f "$MARKER"
    echo "RELEASED: session $REC_SESSION proven and closed; database $DB reopened; pin moved to timeline $OBS_TLI; marker removed; timers pending (restore-guard.sh off)";;

  preflight)
    need_owner; take_lock
    if read_marker; then die "restore guard is on (session $M_SESSION): nothing is deployed into a recovery"; fi
    r=(); gate r nohooks
    [ ${#r[@]} = 0 ] || refuse_all "deploy preflight failed: nothing was installed or stopped" "${r[@]}"
    echo "preflight ok: pinned system $PIN_SYSID on timeline $PIN_TLI, database open, repository max $RMAX not ahead, pgBackRest configuration root-managed";;

  check-candidate)
    need_owner
    r=(); candidate_installed r
    [ ${#r[@]} = 0 ] || refuse_all "the installed guard is not paired with the release in place: a recovery could not be released" "${r[@]}"
    echo "candidate paired: $INSTALLED is the release copy and every unit hook is installed";;

  quiesced)
    need_owner
    read_marker || die "no restore marker: no recovery session is open"
    r=(); expiry_quiesced r
    [ ${#r[@]} = 0 ] || refuse_all "the expiry is not quiesced for session $M_SESSION" "${r[@]}"
    m=$(expiry_mode); echo "expiry quiesced: $EXPIRY_UNIT timer and service stopped, timer not enabled, mode ${m:-unset}";;

  gate-check)
    need_owner
    if read_marker; then die "restore guard is on (session $M_SESSION, $MARKER): the app and the expiry stay down until restore-guard.sh off proves the restore"; fi
    r=(); gate r
    [ ${#r[@]} = 0 ] || { printf 'GATE CLOSED: %s\n' "${r[@]}" >&2; die "startup refused: unsupported or unproven state; stay offline (restore-guard.sh status)"; }
    echo "gate open: pinned system $PIN_SYSID on timeline $PIN_TLI, database open, repository max $RMAX not ahead, hooks installed, no restore marker";;

  status)
    need_owner
    echo "mode: $MODE"
    if read_marker; then
      echo "restore marker: session $M_SESSION ($(field opened_at "$MARKER"), expiry mode before: $(field expiry_mode_before "$MARKER"))"
      if [ -e "$STATE/final-position.$M_SESSION" ]; then sed 's/^nonce=.*/nonce=(hidden)/' "$STATE/final-position.$M_SESSION"; else echo "no capture yet"; fi
    else echo "no restore marker"; fi
    if [ -e "$PIN" ]; then read_pin; echo "pin: system $PIN_SYSID, timeline $PIN_TLI"; else echo "no recovery pin"; fi
    if [ -e "$STATE/reopen-pending" ]; then echo "reopen pending: session $(field session "$STATE/reopen-pending") released, timers not verified yet (restore-guard.sh off)"; fi
    if m=$(expiry_mode); then m=${m:-unset}; else m="unknown ($EXPIRY_ENV unsafe or unreadable)"; fi
    echo "expiry: timer $(unit_query is-active "$EXPIRY_UNIT.timer")/$(unit_query is-enabled "$EXPIRY_UNIT.timer"), mode $m"
    if observe; then echo "cluster: system $O_SYSID, timeline $O_TLI, in recovery $O_REC, $DB connections $O_ALLOW"; else echo "cluster unreachable"; fi;;

  *) echo "usage: $0 pin|begin [expiry-mode]|capture|restore|verify|release|preflight|check-candidate|quiesced|gate-check|status" >&2; exit 2;;
esac
