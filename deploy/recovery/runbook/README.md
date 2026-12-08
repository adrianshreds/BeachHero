# HERO-16 recovery: runbook candidates

Candidate versions of the VPS runbook scripts that the HERO-16 restore proof (`deploy/recovery/restore-proof.sh`) needs. They
are reviewed here, tied to this commit, and are **not** the live runbook: the live copies stay in Launch's runbook until
Launch adopts these after the independent rechecks. `runbook.patch` in the evidence folder is the diff from the live copies.

| File | Change against the live runbook |
| --- | --- |
| `lib.sh` | Fixed interlock paths (one block, never from the environment) and `maint_lock`: the one maintenance lock. |
| `60-deploy.sh` | Refuses under the restore marker before anything, also on a first install without the proof tool; takes the lock; installs this release's proof and the four unit hooks; pins on first install; requires `gate-check` before migrating; checks the installed proof and hooks are byte-identical to this release before switching; the expiry timer stays stopped while the gate is closed; a rollback reinstalls the previous release's proof. The dry run lists the proof and the guard steps. |
| `migrate.sh`, `rollback.sh` | Take the lock with the gate. `rollback.sh` refuses a target whose proof is not the installed one once a pin exists. |
| `delete-account.sh` (new) | The supported operator account deletion: lock with the gate, then `delete-account.mts` with a clean environment. The script itself also refuses under the marker. |
| `media-expiry-mode.sh` | `apply` takes the lock with the gate and needs an expiry dry run logged after the last restore release. |
| `restore-guard.sh` | `on`, `capture`, `restore`, `off`, `status`, all driving `beachhero-restore-proof` under the same lock. |

## The flow

```
restore-guard.sh on        lock, marker (session), units stopped, expiry masked, expiry mode forced to dry-run
restore-guard.sh capture   on the OLD primary, still running: bind to the pin, fence the database, archive the final segment, record
restore-guard.sh restore   stop the fenced source, pgBackRest restore (default target, captured timeline, --delta), verify
restore-guard.sh off       release: proof again, installed proof and hooks = this release, pin moved, database reopened, marker removed
                           timers back in DRY RUN; review that run, then media-expiry-mode.sh apply
```

- **One interlock.** `/run/beachhero-maintenance.lock`, taken without waiting by `60-deploy.sh`, `migrate.sh`, `rollback.sh`,
  `delete-account.sh`, `media-expiry-mode.sh apply`, `restore-guard.sh` and the proof itself. Then the restore marker
  `/var/lib/beachhero/RESTORE-IN-PROGRESS` (written only by `begin`), and the startup gate (`gate-check`) for everything that
  writes the database or starts the app.
- **Write exclusion across the cut.** From `capture` the application database refuses every new connection, the postgres
  superuser included (`ALLOW_CONNECTIONS false`), and every session in it has ended. The fence is in the WAL, so the restored
  copy is fenced too. Migration, login provisioning, account deletion and the app cannot write until `release` reopens it.
- **Bound capture.** The pin (`/etc/beachhero/recovery-pin`, root 0600, written once by the first `60-deploy.sh`, moved only by
  `release`) names the trusted primary: system identifier, timeline, data directory, port, stanza and repository path.
  Capture refuses another cluster, a promoted copy, an older copy behind the repository, an unreachable source and an
  unreadable repository, and fences or records nothing then.
- **Repository identity.** The repository check reads `pgbackrest info --output=json` and uses only the `archive[]` entries
  whose `database` (`id`, `repo-key`) matches a `db[]` entry with this system's `system-id`. Other systems' entries are never
  used; no entry for this system refuses. The configuration must be root-owned, name the pinned `repo1-path` and `pg1-path`,
  and have no `repoN-host`.
- **Production constants.** The proof hard-codes its paths, cluster, roles, owner and repository in one block and runs as
  `#!/bin/bash -p`. The rehearsal replaces only that block and checks the rest is byte-identical.

## Whole-host restore: on hold

A Hostinger backup or snapshot restore rolls the disk back as one: the database, the pin, the marker, the records, the unit
hooks and the in-VPS pgBackRest repository. After such a restore the host boots normally, so the app and the timers start
before anyone can act, and nothing inside the image can tell that boot from an ordinary one. A pre-HERO-16 image has no
hooks at all. The rehearsal shows both (`LIMIT (expected)`).

**Missing capability:** a Hostinger restore that does not boot the restored image normally (stays stopped, or boots into
rescue mode) or a control outside the image that keeps both the app and the expiry timers from starting. The Hostinger
managed firewall is outside the image but only blocks public ingress: it cannot stop a timer on the host, and turning it on
is a live infrastructure change. Until that capability exists, whole-host restore is not a supported recovery path: if it is
ever used, keep the site offline and treat it as a manual decision for Adrian.

## Known limits

- **Rollback to a pre-HERO-16 release.** `rollback.sh` refuses it once a pin exists (its proof is not the installed one).
  If it is forced by hand, a later recovery release refuses (installed proof is not the release copy) until a HERO-16 release
  is deployed again.
- **A deliberate superuser** can undo the fence through the `postgres` database. That is outside the supported entry points.
- **`delete-account.sh` authentication.** The operator supplies `BEACHHERO_OPERATOR_DB_URL` in their own environment; the
  wrapper passes only that, the media root and a fixed `PATH` to the script.
- **pgBackRest stand-in.** The rehearsal uses a stand-in with the 2.58 `info --output=json` layout. The exact `db[]` key order
  and the restore options should be confirmed once on the VPS (read-only `pgbackrest info --output=json`).

## Rehearsal

`deploy/recovery/restore-proof.rehearsal.sh [evidence-dir]` (Docker, systemd user manager, synthetic rows only). See
`apps/web/scripts/TESTING.md`.
