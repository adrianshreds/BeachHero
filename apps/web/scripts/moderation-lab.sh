#!/usr/bin/env bash
# HERO-33 local preview lab (SCOPE.md §11.2): start | stop | status.
# Loopback only, synthetic accounts and media. The database lives in RAM: stop or a reboot wipes it.
set -euo pipefail
umask 077

LAB="${BEACHHERO_LAB_DIR:-/var/tmp/beachhero-hero33-lab}"
PORT="${BEACHHERO_LAB_PORT:-38450}"
WEB="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEMO_KIT="${BEACHHERO_LAB_DEMO_KIT:-/home/adrian/OpenBot/Shared/BeachHero/demo-kit/media}"
PIDFILE="$LAB/holder.pid"

alive() { [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }
state() { [[ -f "$LAB/status.json" ]] && node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).state)' "$LAB/status.json" || echo none; }

start() {
  if alive; then echo "already running (pid $(cat "$PIDFILE"))"; return 0; fi
  if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then echo "port $PORT is already in use" >&2; return 1; fi
  [[ -f "$WEB/.next/BUILD_ID" ]] || { echo "run npm run build in $WEB first" >&2; return 1; }
  rm -rf "$LAB"
  mkdir -p -m 0700 "$LAB" "$LAB/tmp"
  cd "$WEB"
  BEACHHERO_LAB_DIR="$LAB" BEACHHERO_LAB_PORT="$PORT" BEACHHERO_LAB_DEMO_KIT="$DEMO_KIT" TMPDIR="$LAB/tmp" NODE_DISABLE_COMPILE_CACHE=1 \
    setsid nohup node --experimental-strip-types --no-warnings scripts/moderation-lab.mts >"$LAB/holder.log" 2>&1 </dev/null &
  echo $! >"$PIDFILE"
  echo "starting (pid $(cat "$PIDFILE")), populating takes about a minute"
  for _ in $(seq 1 600); do
    case "$(state)" in
      ready) echo "ready: http://127.0.0.1:$PORT (details in $LAB/lab-access.json)"; return 0 ;;
      failed|stopped) echo "the lab failed to start; see $LAB/holder.log" >&2; return 1 ;;
    esac
    alive || { echo "the lab exited; see $LAB/holder.log" >&2; return 1; }
    sleep 1
  done
  echo "still not ready after 10 minutes; see $LAB/holder.log" >&2
  return 1
}

stop() {
  local container=""
  [[ -f "$LAB/lab-access.json" ]] && container="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).postgresContainer ?? "")' "$LAB/lab-access.json")"
  if alive; then
    local pid; pid="$(cat "$PIDFILE")"
    # The holder leads its own process group (setsid): stop exactly that group.
    kill -TERM -- "-$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -0 "$pid" 2>/dev/null && kill -KILL -- "-$pid" 2>/dev/null || true
  fi
  # The holder removes its database container on exit; this covers a holder that was killed.
  if [[ -n "$container" ]] && docker ps -q --filter "name=^${container}$" | grep -q .; then docker rm -f "$container" >/dev/null; fi
  rm -f "$PIDFILE"
  echo "stopped (the in-memory database is gone)"
}

status() {
  if alive; then echo "running (pid $(cat "$PIDFILE")), state $(state)"; else echo "not running"; fi
  curl -s -o /dev/null -w "http://127.0.0.1:$PORT/ -> %{http_code}\n" --max-time 5 "http://127.0.0.1:$PORT/" || true
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  *) echo "usage: $0 start|stop|status" >&2; exit 2 ;;
esac
