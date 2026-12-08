#!/usr/bin/env bash
# ONE-COMMAND APP ROLLBACK: switch to the newest older release and restart. Usage: sudo ./rollback.sh   (or  ./rollback.sh <release-dir-name>)
# Database migrations are forward-only: this rolls CODE back only. DNS rollback is separate (DNS-CUTOVER.md).
# HERO-16: takes the one maintenance lock, refuses while the restore marker exists or the startup gate is closed, and only switches to a release
# whose deploy/recovery/restore-proof.sh is byte-identical to the installed guard (restore-proof.sh release requires that pair).
. "$(dirname "$0")/lib.sh"; need_root; maint_lock
CUR=$(readlink -f $BH_HOME/current)
if [ -n "${1:-}" ]; then TARGET=$BH_HOME/releases/$1; else TARGET=$(ls -1dt $BH_HOME/releases/* | grep -vxF "$CUR" | head -1); fi
[ -d "${TARGET:-}" ] || { echo "no older release to roll back to"; exit 1; }
if [ -e "$BH_PIN" ]; then
  cmp -s "$TARGET/deploy/recovery/restore-proof.sh" "$BH_PROOF" || { echo "REFUSED: $TARGET does not carry the installed restore proof ($BH_PROOF); pick a release that does (./rollback.sh <name>) or deploy one with 60-deploy.sh"; exit 1; }
fi
echo "rolling back: $CUR -> $TARGET"
ln -sfn "$TARGET" $BH_HOME/current.new && mv -T $BH_HOME/current.new $BH_HOME/current
systemctl restart beachhero
KEY=$(sed -n 's/^BEACHHERO_INGRESS_KEY=//p' $BH_ETC/ingress.env)
for i in $(seq 1 30); do [ "$(curl -s -o /dev/null -w '%{http_code}' -H "X-BeachHero-Ingress-Key: $KEY" -H 'X-BeachHero-Client-IP: 127.0.0.1' -H "Host: $BH_DOMAIN" http://127.0.0.1:$BH_PORT/)" = 200 ] && { echo "rolled back and healthy"; exit 0; }; sleep 2; done
echo "ROLLBACK TARGET NOT HEALTHY"; journalctl -u beachhero -n 20 --no-pager; exit 1
