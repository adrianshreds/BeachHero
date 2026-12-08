#!/usr/bin/env bash
# In-VPS encrypted Postgres backups with pgBackRest (WAL archive + weekly full + daily diff), 4 fulls kept (<= 28 days).
# This protects against logical errors/bad deploys. It lives on the same disk, so it does NOT protect against disk/VPS loss:
# that is Hostinger's daily-backup add-on and snapshots (Adrian enables them in hPanel).
# HERO-16 candidate: the configuration is root-managed, root:postgres 0640 in a root:root 0755 /etc/pgbackrest without conf.d (postgres
# reads it for archive-push and every pgBackRest call; only root can change which repository it names, which restore-proof.sh trusts).
# cipher.pass is read only by this script (as root): root:root 0600. Ends with the same check 60-deploy.sh runs (lib.sh pgbr_config_adopt).
. "$(dirname "$0")/lib.sh"; need_root
PGV=${PGV:-17}
REPO=/var/backups/beachhero/pgbackrest
install -d -o postgres -g postgres -m 0750 $REPO /var/backups/beachhero
install -d -m 0755 -o root -g root /etc/pgbackrest
[ ! -e /etc/pgbackrest/conf.d ] && [ ! -L /etc/pgbackrest/conf.d ] || { echo "REFUSED: /etc/pgbackrest/conf.d exists (pgBackRest merges it; restore-proof.sh refuses it): review it by hand"; exit 1; }
if [ ! -s /etc/pgbackrest/cipher.pass ]; then
  (umask 077; openssl rand -hex 32 >/etc/pgbackrest/cipher.pass)
  echo "IMPORTANT: copy /etc/pgbackrest/cipher.pass into the operator's password manager (without it the backups cannot be read after a total loss)"
fi
chown root:root /etc/pgbackrest/cipher.pass; chmod 0600 /etc/pgbackrest/cipher.pass
install -m 0640 -o root -g postgres /dev/null /etc/pgbackrest/pgbackrest.conf   # mode and owner BEFORE the key is written into it
cat >/etc/pgbackrest/pgbackrest.conf <<C
[global]
repo1-path=$REPO
repo1-retention-full=4
repo1-retention-diff=7
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=$(cat /etc/pgbackrest/cipher.pass)
compress-type=zst
start-fast=y
archive-async=y
spool-path=/var/spool/pgbackrest
log-level-console=info

[main]
pg1-path=/var/lib/postgresql/$PGV/main
pg1-port=5432
pg1-socket-path=/var/run/postgresql
C
chown root:postgres /etc/pgbackrest/pgbackrest.conf; chmod 0640 /etc/pgbackrest/pgbackrest.conf
pgbr_config_adopt   # verifies root:postgres 0640, the directory, no conf.d, and that postgres can read it
install -d -o postgres -g postgres /var/spool/pgbackrest
cat >/etc/postgresql/$PGV/main/conf.d/20-archive.conf <<C
archive_mode = on
archive_command = 'pgbackrest --stanza=main archive-push %p'
wal_level = replica
archive_timeout = 300
C
chmod 0644 /etc/postgresql/$PGV/main/conf.d/20-archive.conf
systemctl restart postgresql
sleep 3
sudo -u postgres pgbackrest --stanza=main stanza-create
sudo -u postgres pgbackrest --stanza=main check
sudo -u postgres pgbackrest --stanza=main --type=full backup
cat >/etc/cron.d/beachhero-backup <<'C'
# weekly full (Sun 02:30), daily diff otherwise (02:30)
30 2 * * 0 postgres pgbackrest --stanza=main --type=full backup
30 2 * * 1-6 postgres pgbackrest --stanza=main --type=diff backup
# daily integrity check + disk guard
15 4 * * * root /opt/beachhero/ops/disk-guard.sh
C
install -d /opt/beachhero/ops
cat >/opt/beachhero/ops/disk-guard.sh <<'C'
#!/bin/sh
# logs a warning line (journald, tag beachhero-disk) when / is over 80% or the backup repo is over 20 GB
u=$(df --output=pcent / | tail -1 | tr -dc 0-9); r=$(du -sm /var/backups/beachhero | cut -f1)
[ "$u" -ge 80 ] && logger -p user.crit -t beachhero-disk "root disk ${u}% full"
[ "$r" -ge 20000 ] && logger -p user.warning -t beachhero-disk "backup repo ${r} MB"
exit 0
C
chmod 0755 /opt/beachhero/ops/disk-guard.sh
sudo -u postgres pgbackrest --stanza=main info
