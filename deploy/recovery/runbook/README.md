# HERO-16 recovery: runbook candidates

Candidate versions of the VPS runbook scripts that the HERO-16 restore proof (`deploy/recovery/restore-proof.sh`) needs. They
are reviewed here, tied to this commit, and are **not** the live runbook: the live copies stay in Launch's runbook until
Launch adopts these after the independent rechecks. `runbook.patch` in the evidence folder is the diff from the live copies.

| File | Change against the live runbook |
| --- | --- |
| `lib.sh` | Fixed interlock paths (one block, never from the environment), `maint_lock` (the one maintenance lock; it also refuses while a release is still bringing the timers back) and `pgbr_config_adopt`. |
| `50-backup.sh` (changed) | Writes the pgBackRest configuration root-managed: `root:postgres 0640` in a `root:root 0755` `/etc/pgbackrest` without `conf.d`, `cipher.pass` `root:root 0600`; ends with `pgbr_config_adopt` as a check. The live script writes `postgres:postgres 0640`: re-running the live one after HERO-16 closes the startup gate, so Launch adopts this one together with the rest. |
| `60-deploy.sh` | Refuses under the restore marker before anything, also on a first install without the proof tool; takes the lock; **before it stops a timer or installs anything** it makes the pgBackRest configuration root-managed (`pgbr_config_adopt`), pins on first install (or resumes an interrupted first install: validates the existing pin and never rewrites it) and runs the release's own `preflight`; records the expiry timer's enablement and activity, stops it, waits for a run in flight and verifies both stopped (only an explicit systemd answer counts: an error, empty or `unknown` answer is unverifiable and refuses; units count as absent only when systemd says not-found and no unit file or expiry script exists); verifies again right before migrating; runs `preflight` again; then installs this release's proof and the four unit hooks (the previous ones kept aside); requires `gate-check` before migrating; a refusal up to the hooks is a SAFE ABORT, a gate that closes for a safety reason after them is an intentional HOLD (below); checks the installed proof and hooks are byte-identical to this release before switching; the expiry timer it stopped is given back only while its enablement still reads as found, and stays stopped and disabled (no boot starts it) while the gate is closed, until `media-expiry-mode.sh resume`; a rollback reinstalls the previous release's proof, or warns and names the repair when the previous release predates HERO-16, and reports `rolled back to <release> and healthy` only after the same health check (otherwise `ROLLBACK NOT HEALTHY`, exit 2, site down, with the next step). The release pruning no longer fails a first deploy (below). The dry run lists the new order. |
| `migrate.sh`, `rollback.sh` | Take the lock with the gate. `rollback.sh` refuses a target whose proof is not the installed one once a pin exists. It reports success only under the rollback success contract below; otherwise it returns to the release that was current (only when that one carries the installed proof) and verifies it the same way: `RETURNED`, exit 1, or `ROLLBACK FAILED`, exit 2, with the observed state and the next step. |
| `delete-account.sh` (new) | The supported operator account deletion: lock with the gate, then `delete-account.mts` with a clean environment. The script itself also refuses under the marker. |
| `media-expiry-mode.sh` | `pause` puts the **expiry hold** in place under the expiry lock (never the maintenance lock, so it works during a deploy, HOLD or restore): hold record, mode lowered from `apply` to `dry-run` and verified, timer disabled and stopped, verified. `resume` (maintenance lock with the gate, then the expiry lock; refused in mode `apply`) restores the enablement the record names, verifies it and only then removes the record; a failed resume puts the timer back to held. `apply` refuses while the hold record exists, takes the lock with the gate and needs a **completed** dry-run inventory (the job's `Media expiry dry run inventory complete (invocation …)` line and its start banner, in the same `_SYSTEMD_INVOCATION_ID` of the expiry unit) after the last complete reopening, or in the last 7 days when no restore release is recorded. Empty history, off-mode runs, a banner without completion and evidence from before the reopening refuse; a release without its reopening record refuses. A completed inventory with tripwire or overdue warnings is accepted and shown for review. |
| `media-expiry-mode.sh` (zero records) | The first approved activation works with no restore release recorded (no record directory or an empty one); every other check still applies. |
| `restore-guard.sh` | `on`, `capture`, `restore`, `off`, `status`, all driving `beachhero-restore-proof` under the same lock. `on` checks the release pair first (`check-candidate`), disables and verifies instead of masking, and is completed by running it again; `off` keeps "reopen pending" until every timer is verified back, then writes the reopening record (`/var/lib/beachhero-recovery/reopened.<session>`, root 0400: format, session, epoch) before it clears it. |
| `restore-drill.sh` (guard check) | While a restore marker exists it asks the installed proof (`quiesced`) instead of expecting `masked`, so a correct guard passes and an incomplete one fails. |

## The flow

```
restore-guard.sh on        lock; check-candidate (refuses before anything is stopped if no recovery could be released here);
                           marker (session); expiry mode forced to dry-run; app, sweep, draft and media expiry stopped; expiry
                           timer disabled; verified (quiesced). Interrupted? run on again
restore-guard.sh capture   on the OLD primary, still running: expiry quiesced, bind to the pin, fence the database, archive the
                           final segment, record
restore-guard.sh restore   expiry quiesced, stop the fenced source, pgBackRest restore (default target, captured timeline, --delta), verify
restore-guard.sh off       release: proof again, installed proof and hooks = this release, expiry quiesced, pin moved, database
                           reopened, "reopen pending" written, marker removed; then the three timers come back in DRY RUN and
                           each is verified enabled and active; only then is "reopen pending" removed. A timer that does not
                           come back: off fails, reopen pending stays (every other runbook entry refuses), run off again.
                           The reopening record is written last
systemctl start beachhero-media-expiry.service
                           a dry run that completes its inventory after the reopening; review it, then media-expiry-mode.sh apply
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
- **Root-managed pgBackRest configuration.** `pin`, every `gate-check`, `preflight`, `capture`, `restore` and `release` require
  `/etc/pgbackrest/pgbackrest.conf` to be a regular file of root, not writable by group or others, in a root-owned directory
  closed to group and others, without `conf.d`, and readable by `postgres` (archiving and every pgBackRest call run as
  postgres). Supported layout: `root:postgres 0640` in `root:root 0755`. First install: the candidate `50-backup.sh` writes it.
  Upgrade: `60-deploy.sh` adopts the live layout (`postgres:postgres 0640`, verified on the VPS) by changing only the owner,
  before it stops or installs anything; any other layout is refused with nothing changed.
- **Expiry quiesced.** `capture`, `restore` and `release` refuse unless the media expiry timer and service are stopped, the
  timer is not enabled and the mode file (root, closed to group and others) says dry-run, off or nothing. systemd cannot mask
  units whose files are in `/etc/systemd/system` (`File ... already exists`), which is where `60-deploy.sh` installs them, so
  the guard disables and verifies. **The live `restore-guard.sh on` masks and therefore stops after the marker and the stop on
  the VPS (an interrupted Guard On every time); the live `restore-drill.sh` checks for `masked`, so it reports even a correct guard as failed.** The candidate drill asks
  the proof instead. The runbook rehearsal reproduces both live failures.
- **Release pairing.** A recovery can only be released when the installed proof is the copy of the release in place and every
  hook is installed. `restore-guard.sh on` checks that first. After an automatic rollback to a pre-HERO-16 release it refuses
  with nothing stopped and lists the supported repair: `./rollback.sh <release>` to a retained release that carries the
  installed proof, or a new `60-deploy.sh`. Both need the database up, which `capture` needs anyway.
- **Version pairing of the runbook and the proof.** These scripts call the proof subcommands `preflight`, `check-candidate`
  and `quiesced`, which exist from this commit on. No HERO-16 proof has been deployed before, so the first one deployed is
  this one; deploy the runbook and the release together.
- **First deploy and pruning.** The live `60-deploy.sh` prunes old releases with `ls | grep -vxF "$CUR" | tail | xargs rm`
  under `set -euo pipefail`. On a first deploy only the current release exists, `grep` matches nothing and exits 1, so the
  script fails after the app is already healthy and never prints "deployed and healthy". **This affects the live runbook.**
  The candidate tolerates the empty match; the runbook rehearsal's first install covers it.
- **Deploy before the switch: safe abort, resume, hold.** Everything up to the hooks is a SAFE ABORT: the timer stop failing,
  an expiry run that does not finish within `BH_EXPIRY_WAIT` (default 300 s; never killed half-way), the release `preflight`
  refusing a second time after expiry stopped (a condition that changed meanwhile, e.g. the configuration owner), or the
  proof and hooks failing to install (the previous ones are put back), or expiry state that systemd cannot report. The running
  release, its hooks and its restart stay as they were. On a first install the pin is already written then: `lib.sh` refuses
  every entry point except `60-deploy.sh` (`maint_lock deploy`) while the pin exists without the proof, and the rerun resumes:
  the existing pin is validated by the release preflight and must stay byte-identical (it is never rewritten). If the gate
  refuses right after the hooks and the preflight also refuses, the gate is closed for a real safety reason: **HOLD**. The
  proof and hooks stay installed on purpose, the app keeps serving but guarded units do not (re)start, and the deploy puts the
  **expiry hold** in place (below). Do not reboot, restart the app or roll back. Supported recovery: fix the cause named, check
  `gate-check` says "gate open", rerun the same `60-deploy.sh` command (it re-asserts the expiry hold first and SAFE ABORTs if it
  cannot verify it; the timer stays held), then decide on the resume below. If the HOLD says the expiry hold is **NOT durable**,
  first make deletion verifiably off (`media-expiry-mode.sh dry-run`, then `media-expiry-mode.sh pause` must say "paused") and
  only then repair the gate. If only the new hooks are refused (preflight passes), they are put back (safe abort).
- **The expiry hold (guaranteed).** Written by a deploy HOLD, by a deploy that ends while a restore guard is on or with a
  release without the expiry script, and by the operator's `media-expiry-mode.sh pause`. Under the expiry lock
  (`/run/beachhero-expiry.lock`) it writes `/var/lib/beachhero-deploy/expiry-timer-held` (root 0600: who, why, prior
  enablement and mode; later holds are appended), lowers the mode in `/etc/beachhero/media-sweep.env` from `apply` to `dry-run`
  and reads it back, then disables and stops the timer and reports what it observed. The **enforcement point is the mode**:
  every expiry run reads it fresh, so a timer that systemd failed to disable, an ordinary reboot or a gate reopen can start only
  the nondeleting dry-run inventory **from its next start on**. A run that has already started keeps the mode it read when it
  started (a calendar catch-up run can start while a deploy gives the timer back): the hold blocks every future start but does
  not stop that run, and `pause` waits for it (below). While the record exists: `apply` refuses; no deploy, `restore-guard.sh off` or timer
  give-back starts or enables the timer; every deploy re-asserts the hold before it stops anything (SAFE ABORT if it cannot
  verify it). Only a verified `resume` removes the record; deletion then needs `apply` with its own approval. The hold is called
  **durable** only when the record and the non-deleting mode are both verified; otherwise it prints `FAILED ... NOT a durable
  hold` (and `pause` fails), whatever systemd did. A failed disable alone is a WARNING: the hold stays durable through the mode.
  "Non-deleting" always means the **effective** mode, read under the expiry lock (`lib.sh exp_mode_verdict`, the same test
  as the proof's `quiesced`: a regular root file closed to group and others whose last `BEACHHERO_MEDIA_EXPIRY` assignment is
  `dry-run`, `off` or empty; no file is unset = dry-run). `apply`, an unrecognised value, an `export ...` line, or an unsafe or
  unreadable file is never called non-deleting, and the timer and the worker are reported separately. A record whose mode
  is not verified is an **INCOMPLETE hold**: it records the intent, it does not block deletion. It is kept as it is (nothing
  repairs it automatically, so no newer operator decision is undone) and every confirmation names it: the failed-disable
  WARNING says the timer "MAY DELETE", `pause` fails (exit 1), `resume` refuses, and `restore-guard.sh off` (no-op, after a
  restore, and on a legacy install) exits 1 with `... but INCOMPLETE: deleting runs are NOT verified blocked` and the next
  step: `media-expiry-mode.sh dry-run`, then `media-expiry-mode.sh pause` until it says "paused" (same `hold_id`).
- **Giving the timer back (automatic).** On exit (safe abort, failed migration, rollback, crash) and on success the deploy
  decides inside the expiry lock: it starts the timer again only if this attempt found it running without a hold record, its
  own `systemctl stop` succeeded, no hold record exists now, and the enablement still reads as found. A successful deploy gives
  back the enablement it found (`enable --now` only if it was enabled, otherwise `start`). A timer found stopped stays stopped
  with its enablement as found, whatever the mode (a successful deploy warns). Because `pause` takes the same lock, a pause that
  lands before the give-back decides is seen and kept, and one that arrives while the timer is being given back waits for the
  lock and is applied right after it: on abort and on success, the supported pause is never undone. A raw
  `systemctl disable --now` or `systemctl stop` during a deploy is **not** coordinated: the enablement re-read catches most
  cases (best effort, rehearsed), but a raw change between that read and the start can be undone. Use `media-expiry-mode.sh
  pause` for any pause that must hold.
- **Pause and resume the expiry timer.** `media-expiry-mode.sh pause` is the supported pause at any time (also during a deploy,
  HOLD or restore; it waits up to `BH_EXP_LOCK_WAIT`, default 60 s, for the expiry lock and fails without changing anything if
  it stays busy). After the hold and the timer check it releases the expiry lock and waits up to `BH_EXPIRY_WAIT` (default
  300 s, one elapsed-time budget that includes the retries of unknown answers; whole decimal seconds, `08` is 8 s; any other
  value is said on the first line, before anything changes, and waits the default) for `beachhero-media-expiry.service` to be
  verified inactive; it never interrupts a run (a run stopped half way can leave partial state). The budget bounds the
  retries (no new read starts after it), not one slow `systemctl` call already running, nor the expiry lock waits
  (`BH_EXP_LOCK_WAIT`): a manager that takes 3 s per answer can end a 1 s budget after about 3 s. After the wait it takes the
  expiry lock again and decides there, writing nothing: it says "paused" (exit 0) only when the **same** hold is still in
  place (the record's `hold_id`), the timer is verified disabled and inactive, the mode is non-deleting **and** the service is
  verified inactive. If the service is still active, systemd gives no verifiable answer, the timer is no longer disabled and
  inactive, or the lock stays busy, it says `INCOMPLETE: ...` and exits 3: expiry must not be reported as paused; run `pause`
  again (safe to repeat) until it says "paused". If a supported `resume` removed the hold during the wait, or a newer hold
  replaced it, it says `SUPERSEDED: ...` with the current timer state and mode and exits 4: the later command decides, and the
  old pause never takes the hold or the timer back. A failure before the wait is `FAIL` (exit 1). Paused during a restore, the
  record keeps the enablement Guard Off would have given back (enabled). Guard Off reports the hold, the effective mode
  (non-deleting only when verified, above) and the expiry timer's actual state separately: it says the timer "stays PAUSED" only when the timer answers
  disabled and inactive; with the hold in place but the timer not verified (for example a pause whose disable failed) it says
  "NOT verified paused" and tells the operator to run `pause` again. An approved `apply` while the hold record exists is
  always refused and changes nothing; it names the mode and timer it read under the expiry lock and, when the mode is not
  verified non-deleting (an INCOMPLETE hold), says deleting runs are NOT verified blocked and points to `dry-run`, then
  `pause`. The record text it quotes is optional: when it cannot be read or is empty the refusal says so and keeps the rest.
  In the supported mode `off` a run is an overdue check, not a dry-run inventory: Guard Off and `apply` say so and
  name `dry-run` as the step before the inventory that `apply` needs. To resume:
  1. `/usr/local/sbin/beachhero-restore-proof gate-check` says "gate open" and `restore-guard.sh status` shows no restore;
  2. `media-expiry-mode.sh status` shows the mode; `resume` refuses while it is `apply` or not verified non-deleting; on an
     install without the restore proof (before HERO-16 is deployed) `resume` refuses, and every message that names it says so;
  3. `media-expiry-mode.sh resume`: takes the maintenance lock (refused under the restore marker, a pending reopening or a
     closed gate) and the expiry lock, restores the enablement the record names (`enable --now`, or `start` only if it was not
     enabled; no record: `enable --now`), verifies it, then removes the record. If that fails the timer is put back to held
     (disabled and stopped) and the record stays.
  4. Deletion stays off: `media-expiry-mode.sh apply` again needs its own approval and a completed dry-run inventory.
- **No expiry run between migrations.** The deploy migrates only after the expiry timer and service are verified stopped. The
  owner-deletion rule (`media_deletion_causes`) also ships in the first migration that can archive Lifetime Shakas
  (`20261212100000`), so even an expiry run of the previous release between two migration commits never archives an
  owner-deleted clip.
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
  The automatic rollback in `60-deploy.sh` can still land there (it keeps the site up); recovery is then refused before
  anything is stopped until the pair is repaired (above).
- **Release success contract** (`lib.sh`: `link_release`, `start_release`; the forward switch of `60-deploy.sh`, its automatic
  fallback, `rollback.sh`'s target and its return). Success needs all five observed for the release wanted: the switch of `current`
  succeeded and it resolves to that release; `systemctl restart beachhero` exited 0; the app's main process (systemd `MainPID`) runs
  from that release (its working directory, resolved by the kernel at start); every listener on `127.0.0.1:$BH_PORT` (`ss -ltnp`)
  is that main process or one of its descendants (a stale or foreign process holding the port fails, and so does a listener list
  that cannot be read); a complete probe answered 200 (curl exit 0: a cut or stalled response fails even when a 200 was printed).
  Each probe is bounded by `BH_HEALTH_TIMEOUT` (default 5 s) and the wait by `BH_HEALTH_TRIES` (default 30 rounds 2 s apart for a
  rollback, 40 for the forward deploy). A step that fails stops the sequence (a failed switch is never restarted: the forward deploy
  then rolls back, which previously was a silent `set -e` exit). On failure the line `observed: <step>; wanted …; current -> …;
  restart exit …; app main process runs …; last probe HTTP …, curl exit …; port … listener …` says what is really in place; the
  lock is released on exit and the pin, proof pairing, guard and expiry handling are unchanged. After a verified forward switch the
  deploy also needs a complete 403 without the ingress key. Limit: the identity is the process's working directory and the port's
  owner, not a release marker in the HTTP answer (the app has none today).
- **Name the rollback target.** Pruning and `rollback.sh` with no name order releases by directory time, which is extraction
  time; always name the paired fallback (`./rollback.sh <release>`), and check it is still retained before a deploy.
- **A failed migration after the hooks are installed** stops with `FAILED: migrate (nothing switched)`: the running release keeps
  serving and the new proof and hooks stay installed. When the running release carries the same proof (a paired fallback), the
  pair holds and the supported recovery is to fix the cause and rerun the same deploy (migrations continue from the ledger,
  one file per transaction). When it predates HERO-16, the deploy says so (`WARNING: … does not carry the installed restore
  proof`) and the pair stays broken until a paired release is in place (first install, below).

## First install: failure and recovery contract

The live host today runs the pre-HERO-16 code with every migration of that code applied, no pin and no restore proof. The
first HERO-16 deploy is the only one that pins. **F2** below is the paired fallback for this host: the live base commit with
this release's `deploy/recovery` (byte-identical `restore-proof.sh`), built as an artifact. Its migrations are all already
applied, so deploying it changes no schema, and once it is in place the candidate's own fallback and `rollback.sh` target are
paired. Rule throughout: while recovery is not proven possible on the release in place, every recovery entry point refuses
before it stops anything (fail closed); the site keeps serving.

| Where the first install stops | What is in place | What refuses | Supported return |
|---|---|---|---|
| (a) before the pin (repository unreadable, preflight, layout) | nothing changed: no pin, no proof | nothing to refuse | fix the cause, rerun |
| (b) after the pin, before the proof and hooks (expiry stop, in-flight run, second preflight) | pin (root 0600), old hooks, old release serving, timer given back | `rollback.sh`, `restore-guard.sh`, `migrate.sh`, `media-expiry-mode.sh apply`: "recovery-pin exists but … is missing" | rerun the candidate deploy, or deploy F2: either resumes with the existing pin (validated, never rewritten) |
| (c) hooks installed, gate closed for a safety reason | HOLD: candidate proof and hooks, old release serving, expiry hold | guarded units, `migrate.sh`, `apply` | the HOLD recovery above, then rerun |
| (d) a migration fails (partial: the files before it recorded) | old release serving on a schema ahead of it (additive), candidate proof and hooks: **pair broken** | `check-candidate`, `rollback.sh` to the old release, `restore-guard.sh on` (nothing stopped) | fix and rerun the candidate deploy (applies only the rest), or deploy F2 (applies nothing) |
| (e) after the switch, the candidate is not verified | automatic fallback to the old release, verified under the contract, `WARNING … predates HERO-16`; all candidate migrations applied | as (d) | deploy F2, or `rollback.sh <candidate>` once it is usable |

The pin stays byte-identical through every row and every return. Not covered by this runbook: a database restore during a first
install (refused: no proof), and the schema compatibility of the live code with the candidate's migrations on real data, which
the migrations are written for (`20261212120000` keeps the old `public_profile` arguments by name) and Launch's PostgreSQL
rehearsal checks.

**Safer order (proposal, not adopted): F-first.** Deploy F2 first: it takes the first pin with no app or schema change, and the
candidate then deploys from a paired release, so rows (d) and (e) land on F2 (paired, recovery available) instead of the
unpaired old release. Cost: one more deploy and artifact; the candidate's own deploy is unchanged.
- **Refused deploys keep their extracted release directory** (as today); such a directory carries the same proof and appears in
  the repair list of `restore-guard.sh on`. Prefer the release named in the rollback warning.
- **Reopen pending and a new incident.** While "reopen pending" exists, `restore-guard.sh on` may open a new session (a new
  incident must not wait for a timer); `off` then completes both.
- **A deliberate superuser** can undo the fence through the `postgres` database. That is outside the supported entry points.
- **`delete-account.sh` authentication.** The operator supplies `BEACHHERO_OPERATOR_DB_URL` in their own environment; the
  wrapper passes only that, the media root and a fixed `PATH` to the script.
- **Expiry hold limits.** A raw `systemctl disable --now`/`stop` during a deploy is not coordinated (above). If the mode
  cannot be lowered from `apply` **and** systemd cannot disable the timer, nothing durable blocks deletion: the hold reports
  FAILED / NOT durable, the closed gate still refuses the expiry service during a HOLD, and a deploy retry SAFE ABORTs until
  the mode is fixed, but a reboot after the gate is repaired against that advice could run the enabled timer in `apply`. A
  hand edit of `media-sweep.env` back to `apply` while held bypasses the hold (the supported `apply` refuses); every later
  confirmation then reports an INCOMPLETE hold instead of a non-deleting one, but nothing reverts the edit. Boot and
  systemd are modeled in the rehearsal (no real reboot, no calendar catch-up). An expiry run already in flight when the hold
  is put in place is not interrupted: it finishes with the mode it started with (it may still delete); `pause` reports
  INCOMPLETE (exit 3) until it has ended. The deploy's own stop waits for a run in flight before migrating, as before. The
  `hold_id` tells holds apart, not runs: a deploy that re-asserts an existing hold appends to it (same `hold_id`), so an
  operator pause waiting at that time still completes; only a resume (record removed) or a new record supersedes it.
- **pgBackRest stand-in.** The rehearsal uses a stand-in with the 2.58 `info --output=json` layout. The exact `db[]` key order
  and the restore options should be confirmed once on the VPS (read-only `pgbackrest info --output=json`).

## Rehearsal

- `deploy/recovery/restore-proof.rehearsal.sh [evidence-dir]` (Docker, systemd user manager, synthetic rows only): the proof.
- `deploy/recovery/runbook.rehearsal.sh [evidence-dir]` (Docker only): these runbook scripts, unchanged, driving the unchanged
  production proof as root on throwaway PostgreSQL 17 containers with stateful stand-ins for systemd, journald, curl and
  pgBackRest (`migrate.sh` is a stub with the same lock and gate). First install, upgrade from the live layout, refused
  layouts, rollback to a pre-HERO-16 release and its repair, interrupted Guard On, a timer that does not come back, the
  completed-inventory rule for expiry activation (first activation and after a reopening), and an abort host: every safe
  abort before the switch (with old-release restart, hooks, timer and pin checked), the resumed first install, Launch's
  checkpoint A as a safe abort, and the intentional HOLD with its recovery and successful rerun. `RB_SCOPE=rollback-health`: a paired fallback first, the automatic fallback healthy and unhealthy (exit 2), `rollback.sh` to an unhealthy target returning to the previous release, both unhealthy (exit 2), the success contract cases (`rc 1`-`rc 16`: a failed restart while the old process still answers, a restart that runs another release, a cut and a stalled response, failed `ln`/`mv` switches of the target and of the return, the same for the automatic fallback, a foreign process on the port, an unreadable listener list, each with bounded time, the observed state and a verified repair, plus healthy controls including an app that serves from a child process), the forward deploy under the same contract (`dp 1`-`dp 7`: another release running, cut, stalled, failed switch, foreign listener, a cut keyless 403, healthy control), and a failed migration after the hooks with the rerun. `RB_SCOPE=first-install`: the first-install table above
  on fresh hosts as live today (the migrate stub keeps a ledger seeded with F2's migrations): rows (a), (b), (d) with migration 2
  of 3 failing, (e), each with its refusals and a verified return to F2 (migrate runs and applies nothing, pin byte-identical)
  followed by the completed candidate deploy, and the F-first order; F2 is synthetic unless `FI_F2_ART=<artifact>
  FI_F2_SHA=<sha>` names the real one (its proof and migrations are checked against this tree; set `TMPDIR` to a disk
  directory, the real artifact is too large for a small /tmp). Row (c) is the abort host above. The expiry hold: durable at
  the HOLD (mode lowered, record, timer disabled), kept across a modeled boot and both retry paths, `apply` refused while held,
  resume refusals and a failed resume, an older record re-asserted; the supported pause during the deploy's stop and the late
  pause launched inside the give-back's own start, each on abort and on success (INCOMPLETE while a run is still in flight,
  paused once it ended); an in-flight catch-up run in mode apply during the give-back of a successful deploy, a safe abort and
  an automatic rollback (pause waits, blocks every future start, reports INCOMPLETE, exit 3), an unknown service state
  (INCOMPLETE) and a run that ends within the wait (paused); a second restore cycle paused during the restore (Guard Off
  names the resumed timers, expiry stays paused, resume restores enabled); a HOLD whose timer disable fails once (gate
  repair, boot = dry run only, retry disables, boot keeps it off) or always, and one whose mode write fails (NOT durable, retry
  refused until `dry-run`). A matrix host (also on its own with `RB_SCOPE=pause-matrix` for an exact rerun) asserts, per row,
  exit status, outcome, a forbidden claim and the state afterwards (record, timer, mode, service): pause with no run (paused),
  a run still active or an unknown state (INCOMPLETE, the unknown case timed against `BH_EXPIRY_WAIT` 2 and 5 s), a failed
  timer disable (FAIL), a resume or a newer hold during the wait (SUPERSEDED, nothing taken back, the newer record
  byte-identical), the timer started again during the wait or the lock busy after it (INCOMPLETE), a run ending within the
  wait (paused); and Guard Off with no hold, a hold before off, and a pause at the reopening whose disable fails (hold and
  non-deleting mode reported, timer NOT verified paused) or succeeds (stays PAUSED). Incomplete hold rows (every row also
  asserts the worker: service state and no deleting run in the modeled journal): mode write and timer disable both failing
  (pause 1 with "MAY DELETE", no-op Guard Off 1 naming the INCOMPLETE hold with record, `apply` and the enabled timer kept,
  resume refused), the mode write failing alone, the printed steps completing the same `hold_id`, an invalid value and an
  unsafe file (never non-deleting, not overwritten by pause), a real hold whose disable failed (non-deleting, NOT verified
  paused), `BH_EXPIRY_WAIT=08` (INCOMPLETE within 8 s + 3 s) and `abc` (noted first), Guard Off after a restore while a
  concurrent pause leaves an incomplete hold (exit 1), and a legacy host (incomplete hold with the guard off and on, the
  marker kept; a real hold "stays held" with resume marked NOT available, and resume refusing).

See `apps/web/scripts/TESTING.md`.
