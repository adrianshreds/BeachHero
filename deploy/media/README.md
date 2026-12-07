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
