#!/usr/bin/env bash
# HERO-16 restore proof (P1, "verified final position"). Fail-closed: the app and the media expiry stay stopped
# after a database restore until this script has PROVEN that the restored cluster contains every transaction
# committed before the application writers were blocked, so no deletion made before the incident comes back.
#
#   restore-proof.sh begin       open a recovery session (restore-guard.sh on calls it). From now on gate-check fails.
#   restore-proof.sh capture     on the OLD primary, still running, BEFORE anything is restored: block the application
#                                logins, refuse while any other session or prepared transaction remains, commit a fence
#                                row, then record the final WAL position, timeline and system identifier root-only.
#   restore-proof.sh verify      on the RESTORED cluster (promoted, app still stopped): read-only check of that record.
#                                Needs a superuser (pg_read_file of the timeline history): run it as postgres.
#   restore-proof.sh release     verify again, then unblock the application logins, mark the fence released and close
#                                the session (restore-guard.sh off calls it). Refuses unless verify passes.
#   restore-proof.sh gate-check  exit 1 while a session is open or the restore marker exists (app and expiry
#                                ExecStartPre=+, media-expiry-mode.sh apply).
#   restore-proof.sh status
#
# Accepted proof, all of it checked by this script against the saved record, never typed in by the operator:
#   * same cluster: system identifier equal;
#   * correct history and far enough: either still on the recorded timeline with the current WAL position at or past
#     the final position, or a later timeline whose history file shows the recorded timeline left AT OR AFTER the
#     final position;
#   * the fence row with the recorded session id and nonce is present (a stale copy or older snapshot never had it);
#   * recovery has ended (the cluster is promoted) and no prepared transaction is pending.
# Anything else (no record, a record from another session, an older snapshot, a missing WAL tail, another cluster
# or another history) is refused and the guard stays on. The last archived WAL file or a control-file checkpoint is
# never treated as the final position. Capture refuses, and writes no record, until the final segment is archived; a
# retry in the same session is safe: logins blocked by an earlier attempt are remembered and restored at release.
#
# Settings (environment; the defaults are the VPS layout):
#   BH_PSQL               psql command for the cluster being captured or verified, as a superuser
#                         (default: sudo -u postgres psql -X -d beachhero)
#   BH_RECOVERY_DIR       root-only state directory (default /var/lib/beachhero-recovery)
#   BH_RESTORE_MARKER     marker of restore-guard.sh (default /var/lib/beachhero/RESTORE-IN-PROGRESS)
#   BH_WRITER_ROLES       logins blocked during capture (default "bh_app bh_better_auth_app bh_sweep")
#   BH_ARCHIVE_WAIT       seconds to wait for the final WAL segment to be archived (default 120)
#   BH_PGBACKREST         pgBackRest command, a second read-only archive source: capture requires the repository archive
#                         max on the recorded timeline to be at or past the final segment
#                         (default: sudo -u postgres pgbackrest --stanza=main; "none" skips it and records that)
#   BH_PROOF_STRICT_OWNER 1 (default) refuses state files not owned by the user running this script, mode 0600/0400
# Output: ids, LSNs, times and counts only. Never personal data.
set -euo pipefail
umask 077

DIR=${BH_RECOVERY_DIR:-/var/lib/beachhero-recovery}
MARKER=${BH_RESTORE_MARKER:-/var/lib/beachhero/RESTORE-IN-PROGRESS}
ROLES=${BH_WRITER_ROLES:-bh_app bh_better_auth_app bh_sweep}
WAIT=${BH_ARCHIVE_WAIT:-120}
STRICT=${BH_PROOF_STRICT_OWNER:-1}
read -r -a PSQL <<<"${BH_PSQL:-sudo -u postgres psql -X -d beachhero}"
PGBR=${BH_PGBACKREST:-sudo -u postgres pgbackrest --stanza=main}
TARGET_HINT="restore with the default target (replay the whole archive); a --type=immediate, time, name or lsn target cannot reach the final position by construction"
SESSION_FILE=$DIR/session

die() { echo "REFUSED: $*" >&2; exit 1; }
q() { "${PSQL[@]}" -X -q -At -v ON_ERROR_STOP=1 -c "$1"; }
hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
ident() { [[ $1 =~ ^[a-z_][a-z0-9_]*$ ]] || die "invalid role name '$1'"; }
checkfile() {   # state files must be ours and private
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  if [ "$STRICT" = 1 ]; then
    [ "$(stat -c %u "$1")" = "$(id -u)" ] || die "$1 is not owned by $(id -un)"
    case "$(stat -c %a "$1")" in 400|600) ;; *) die "$1 must be mode 0400 or 0600";; esac
  fi
}
session_id() {
  checkfile "$SESSION_FILE" || return 1
  local s; s=$(cat "$SESSION_FILE"); [[ $s =~ ^[0-9a-f]{32}$ ]] || die "malformed session file"; echo "$s"
}
field() { sed -n "s/^$1=//p" "$2" | head -1; }

# Reads and checks the record of the open session; sets REC_* variables.
load_record() {
  local s; s=$(session_id) || die "no open recovery session ($SESSION_FILE): run restore-guard.sh on, then capture"
  REC=$DIR/final-position.$s
  checkfile "$REC" || die "no final-position record for session $s: without a capture taken from the old primary there is no proof; stay guarded"
  [ "$(field format "$REC")" = beachhero-restore-proof-v1 ] || die "unknown record format"
  REC_SESSION=$(field session "$REC"); REC_NONCE=$(field nonce "$REC"); REC_SYSID=$(field system_identifier "$REC")
  REC_TLI=$(field timeline "$REC"); REC_LSN=$(field final_lsn "$REC")
  [ "$REC_SESSION" = "$s" ] || die "record belongs to session $REC_SESSION, not the open session $s"
  [[ $REC_NONCE =~ ^[0-9a-f]{64}$ && $REC_SYSID =~ ^[0-9]+$ && $REC_TLI =~ ^[0-9]+$ && $REC_LSN =~ ^[0-9A-F]+/[0-9A-F]+$ ]] \
    || die "malformed record $REC"
}

verify() {
  load_record
  local reasons=() in_rec sysid cur_lsn= cur_tli= hist sw= reached fence prepared
  in_rec=$(q "select pg_is_in_recovery()") || die "cannot query the restored cluster"
  [ "$in_rec" = f ] || reasons+=("the cluster is still in recovery: let the restore finish and promote (default target, not --type=immediate)")
  sysid=$(q "select system_identifier from pg_control_system()")
  [ "$sysid" = "$REC_SYSID" ] || reasons+=("wrong cluster: system identifier $sysid, recorded $REC_SYSID")
  reached=f
  if [ "$in_rec" = f ]; then
    cur_lsn=$(q "select pg_current_wal_lsn()")
    cur_tli=$((16#$(q "select substr(pg_walfile_name(pg_current_wal_lsn()), 1, 8)")))
    if [ "$cur_tli" = "$REC_TLI" ]; then
      reached=$(q "select '$cur_lsn'::pg_lsn >= '$REC_LSN'::pg_lsn")
      [ "$reached" = t ] || reasons+=("on timeline $cur_tli the cluster is at $cur_lsn, short of the final position $REC_LSN")
      sw="(same timeline, at $cur_lsn)"; OBS_SWITCH=none
    elif [ "$cur_tli" -lt "$REC_TLI" ]; then
      reasons+=("wrong history: the cluster is on timeline $cur_tli, older than the recorded timeline $REC_TLI")
    else
      hist=$(q "select pg_read_file('pg_wal/' || lpad(upper(to_hex($cur_tli)), 8, '0') || '.history')") \
        || die "cannot read the history file of timeline $cur_tli"
      sw=$(awk -v t="$REC_TLI" '$1 == t { print $2; exit }' <<<"$hist")
      if [ -z "$sw" ]; then
        reasons+=("wrong history: timeline $cur_tli does not descend from the recorded timeline $REC_TLI")
      else
        [[ $sw =~ ^[0-9A-F]+/[0-9A-F]+$ ]] || die "unreadable history file"
        reached=$(q "select '$sw'::pg_lsn >= '$REC_LSN'::pg_lsn")
        [ "$reached" = t ] || reasons+=("recovery left timeline $REC_TLI at $sw, before the final position $REC_LSN: committed data is missing")
        OBS_SWITCH=$sw; sw="(timeline $REC_TLI left at $sw, now timeline $cur_tli)"
      fi
    fi
  fi
  fence=$(q "select count(*) from beachhero_private.restore_fences where session_id = '$REC_SESSION' and nonce = '$REC_NONCE'" 2>/dev/null || echo 0)
  [ "$fence" = 1 ] || reasons+=("the fence row of this session is missing: this is not the history the capture was taken on, or it stops before it")
  prepared=$(q "select count(*) from pg_prepared_xacts")
  [ "$prepared" = 0 ] || reasons+=("$prepared prepared transaction(s) pending")
  if [ ${#reasons[@]} -gt 0 ]; then
    printf 'NOT PROVEN: %s\n' "${reasons[@]}" >&2
    echo "REFUSED: restore not proven complete for session $REC_SESSION; the app and the expiry stay guarded ($TARGET_HINT)" >&2
    return 1
  fi
  OBS_TLI=$cur_tli; OBS_LSN=$cur_lsn; OBS_SYSID=$sysid
  echo "PROVEN (P1 verified final position): system $sysid, final position $REC_LSN on timeline $REC_TLI reached $sw, fence present, session $REC_SESSION"
}

case "${1:-status}" in
  begin)
    install -d -m 0700 "$DIR"
    if s=$(session_id 2>/dev/null); then echo "recovery session $s already open"; exit 0; fi
    s=$(hex 16); printf '%s\n' "$s" >"$SESSION_FILE.tmp"; chmod 0600 "$SESSION_FILE.tmp"; mv "$SESSION_FILE.tmp" "$SESSION_FILE"
    echo "recovery session $s opened: app start and expiry are refused until restore-proof.sh release";;

  capture)
    s=$(session_id) || die "no open recovery session: run restore-guard.sh on first (it stops the app and the timers)"
    [ -e "$MARKER" ] || die "restore marker $MARKER missing: run restore-guard.sh on first"
    [ ! -e "$DIR/final-position.$s" ] || die "session $s already has a record; captures are taken once"
    [ "$(q "select pg_is_in_recovery()")" = f ] || die "this cluster is in recovery; capture runs on the old primary"
    for r in $ROLES; do ident "$r"; done
    # Block the application logins (also inside the database, so a restored copy of it cannot be logged into
    # until release), end their sessions, and refuse while anything else could still commit.
    # Logins this session turns off are remembered BEFORE they are turned off, so a retried capture (or a crash in
    # between) still restores them at release.
    BLOCKED=$DIR/blocked.$s
    [ ! -e "$BLOCKED" ] || checkfile "$BLOCKED" || die "unreadable $BLOCKED"
    for r in $ROLES; do
      can=$(q "select rolcanlogin from pg_roles where rolname = '$r'")
      if [ "$can" = t ] && ! grep -qx "$r" "$BLOCKED" 2>/dev/null; then printf '%s\n' "$r" >>"$BLOCKED"; chmod 0600 "$BLOCKED"; fi
      [ -z "$can" ] || q "alter role $r nologin" >/dev/null
    done
    blocked=(); [ ! -e "$BLOCKED" ] || mapfile -t blocked <"$BLOCKED"
    roles_sql=$(printf "'%s'," $ROLES); roles_sql=${roles_sql%,}
    q "select count(pg_terminate_backend(pid)) from pg_stat_activity where usename in ($roles_sql)" >/dev/null
    for _ in $(seq 1 20); do
      others=$(q "select count(*) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()")
      [ "$others" = 0 ] && break; sleep 0.5
    done
    [ "$others" = 0 ] || die "$others other database session(s) still connected (stop every writer; nothing was recorded; logins stay blocked)"
    prepared=$(q "select count(*) from pg_prepared_xacts")
    [ "$prepared" = 0 ] || die "$prepared prepared transaction(s) pending: commit or roll them back first (nothing was recorded)"
    nonce=$(hex 32)
    # One session: commit the fence synchronously, then take the position after it and push it to the archive.
    out=$("${PSQL[@]}" -X -q -At -v ON_ERROR_STOP=1 <<SQL
set synchronous_commit = on;
insert into beachhero_private.restore_fences (session_id, nonce) values ('$s', '$nonce')
  on conflict (session_id) do update set nonce = excluded.nonce, created_at = now(), released_at = null;
select pg_current_wal_insert_lsn();
select system_identifier from pg_control_system();
select pg_switch_wal();
select pg_current_wal_flush_lsn();
select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
select checkpoint_lsn || ' ' || timeline_id from pg_control_checkpoint();
SQL
) || die "capture failed (nothing was recorded)"
    mapfile -t v <<<"$out"
    final=${v[0]}; sysid=${v[1]}; flushed=${v[3]}; at=${v[4]}; ckpt=${v[5]:-unknown}
    [ "$(q "select '$flushed'::pg_lsn >= '$final'::pg_lsn")" = t ] || die "final position $final not flushed (flush $flushed)"
    walfile=$(q "select pg_walfile_name('$final')"); tli=$((16#${walfile:0:8}))
    archived=no
    for _ in $(seq 1 "$WAIT"); do
      last=$(q "select coalesce(last_archived_wal, '') from pg_stat_archiver")
      if [[ $last =~ ^[0-9A-F]{24}$ && ${last:0:8} == "${walfile:0:8}" && ! $last < $walfile ]]; then archived=yes; break; fi
      sleep 1
    done
    [ "$archived" = yes ] || die "the final segment $walfile is not archived after ${WAIT}s (last archived: ${last:-none}); no record was written, logins stay blocked: fix the archive, then run capture again"
    # Second, read-only source: the backup repository itself. Never 'pgbackrest check' (it switches and archives
    # another segment after the fence).
    if [ "$PGBR" = none ]; then repo_max=not-configured
    else
      read -r -a PGBR_CMD <<<"$PGBR"
      info=$("${PGBR_CMD[@]}" info --output=json) || die "cannot read the pgBackRest repository (info); no record was written"
      repo_max=$(grep -oE '"max" *: *"[0-9A-F]{24}"' <<<"$info" | grep -oE '[0-9A-F]{24}' | awk -v t="${walfile:0:8}" 'substr($0, 1, 8) == t' | sort | tail -1)
      [ -n "$repo_max" ] && [[ ! $repo_max < $walfile ]] \
        || die "the pgBackRest repository archive max on timeline ${walfile:0:8} is ${repo_max:-absent}, short of the final segment $walfile; no record was written, run capture again"
    fi
    tmp=$DIR/.final-position.$s.tmp
    { echo "format=beachhero-restore-proof-v1"; echo "session=$s"; echo "nonce=$nonce"; echo "system_identifier=$sysid"
      echo "timeline=$tli"; echo "final_lsn=$final"; echo "final_walfile=$walfile"; echo "captured_at=$at"
      echo "archived=$archived"; echo "repo_archive_max=$repo_max"; echo "blocked_roles=${blocked[*]:-}"
      echo "audit_checkpoint=$ckpt (old primary control-file checkpoint LSN and timeline: audit only, never proof)"; } >"$tmp"
    chmod 0400 "$tmp"; sync "$tmp" 2>/dev/null || true; mv "$tmp" "$DIR/final-position.$s"
    echo "CAPTURED: session $s, system $sysid, final position $final on timeline $tli (segment $walfile archived, repository max $repo_max), blocked logins: ${blocked[*]:-none}";;

  verify) verify;;

  release)
    verify
    for r in $(field blocked_roles "$REC"); do ident "$r"; q "alter role $r login" >/dev/null; done
    q "update beachhero_private.restore_fences set released_at = now() where session_id = '$REC_SESSION'" >/dev/null
    # Evidence trail: what verify saw (ids and positions only).
    { echo "session=$REC_SESSION"; echo "released_at=$(date -u +%FT%TZ)"; echo "system_identifier=$OBS_SYSID"
      echo "recorded_timeline=$REC_TLI"; echo "recorded_final_lsn=$REC_LSN"; echo "verified_timeline=$OBS_TLI"
      echo "verified_current_lsn=$OBS_LSN"; echo "verified_switchpoint=$OBS_SWITCH"; echo "logins_restored=$(field blocked_roles "$REC")"
    } >"$DIR/.released.$REC_SESSION.tmp"
    chmod 0400 "$DIR/.released.$REC_SESSION.tmp"; mv "$DIR/.released.$REC_SESSION.tmp" "$DIR/released.$REC_SESSION"
    rm -f "$SESSION_FILE"
    echo "RELEASED: session $REC_SESSION closed, logins restored: $(field blocked_roles "$REC")";;

  gate-check)
    if [ -e "$MARKER" ]; then echo "REFUSED: restore guard is on ($MARKER)" >&2; exit 1; fi
    if [ -e "$SESSION_FILE" ]; then echo "REFUSED: recovery session open and not proven ($SESSION_FILE): restore-guard.sh off releases it only with proof" >&2; exit 1; fi
    echo "gate open: no restore guard, no open recovery session";;

  status)
    if s=$(session_id 2>/dev/null); then
      echo "recovery session $s open"; if [ -e "$DIR/final-position.$s" ]; then sed 's/^nonce=.*/nonce=(hidden)/' "$DIR/final-position.$s"; else echo "no capture yet"; fi
    else echo "no open recovery session"; fi
    [ -e "$MARKER" ] && echo "restore marker present" || echo "no restore marker";;

  *) echo "usage: $0 begin|capture|verify|release|gate-check|status" >&2; exit 2;;
esac
