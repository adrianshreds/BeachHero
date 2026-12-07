# Media files on the VPS

Media lives only on this machine's disk, under `/var/lib/beachhero/media` (override with `BEACHHERO_MEDIA_ROOT`):
`originals/`, `renditions/`, `quarantine/`, `tmp/`. One service account (`beachhero`) owns the tree; directories are 0700 and files 0600. The app never serves the directory directly and issues no URL to a file.

Set up once (as root):
```
install -d -m 0700 -o beachhero -g beachhero /var/lib/beachhero/media
install -d -m 0750 -o root -g beachhero /etc/beachhero
```
Before the app starts, and after any restore: `node --experimental-strip-types scripts/media-root-check.mts` (private, one filesystem so renames are atomic, no links, free space, owner).

Orphan sweep: `beachhero-media-sweep.service` and `.timer` run hourly as `beachhero`. Put `BEACHHERO_SWEEP_DB_URL=...` (a read-only database login, no secret in the repository) in `/etc/beachhero/media-sweep.env`, then `systemctl enable --now beachhero-media-sweep.timer`. Try it first without deleting: `node --experimental-strip-types scripts/media-sweep.mts --older-than-minutes 60` (dry run unless `--apply`). The sweep only removes files with no `storage.objects` row and older than the window; it never touches `quarantine/`.

Backups: the media tree is part of the VPS backup (Hostinger daily backup plus snapshots) and must be restored together with the database dump from the same time. Hidden or deleted media can remain in backups for at most 30 days.

## Abuse limits and the disk

- **Own filesystem for the media root.** Mount `/var/lib/beachhero/media` on its own filesystem or logical volume (or give it an ext4/xfs project quota), so a full media disk can never take PostgreSQL or the system down. The app refuses new uploads while less than `BEACHHERO_MEDIA_RESERVE_PERCENT` (default 20) of that filesystem is free; `media-root-check.mts` fails if the root shares a filesystem with the tree below it.
- **Disk alert.** `beachhero-media-space.timer` runs every 15 minutes and its service fails (visible in `systemctl --failed` and the journal) below 25% free. Add `OnFailure=` to page someone once an alert channel exists.
- **Draft expiry.** `beachhero-draft-expiry.timer` runs daily; it uses the same `bh_sweep` login and `/etc/beachhero/media-sweep.env` as the orphan sweep and deletes drafts older than 48 hours (file, registry row, draft row). Dry run: `node --experimental-strip-types scripts/draft-expiry.mts --older-than-hours 48`. A draft younger than one hour is never touched, whatever the option says.
- **Account limits** live in one row, `beachhero_private.upload_limits` (`max_drafts`, `max_draft_bytes`, `max_account_bytes`); change them with SQL as the database owner, no deploy needed.
- **Logins and the database.** `deploy/postgres/pg_hba.conf.example` allows the three application logins on the `beachhero` database only, with SCRAM passwords, from the loopback or the local socket. `db/provision-roles.sql` also revokes CONNECT on `postgres`/`template1` and TEMP on `beachhero` from everyone else. Provision with the passwords in the environment, not on the command line.
- **HTTPS headers.** The app sends `frame-ancestors 'none'`, `X-Frame-Options`, `nosniff` and a referrer policy. Enable HSTS (`Strict-Transport-Security: max-age=31536000`) in the TLS proxy only after the domain serves nothing but HTTPS.
