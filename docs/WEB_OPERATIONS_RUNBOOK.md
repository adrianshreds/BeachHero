# BeachHero web pilot operations runbook

## Status and safety boundary

This is a written, preparatory runbook. No hosted deployment, migration, backup/restore drill, rollback, incident drill, takedown drill, monitoring setup, domain setup, or pilot invitation was performed by creating it. HERO-22 is not complete, and unfinished HERO-19 media revocation/retention work remains a release dependency.

The repository does not identify a hosting provider, production domain, monitoring vendor, on-call owner, incident commander, hosted Supabase project, backup policy, or recovery objectives. Assign and record those decisions before a pilot. Never place credentials, private media, user/location data, OTPs, or secret values in readiness evidence, tickets, logs, or this repository.

## Release evidence packet

Create one non-secret release record tied to the exact proposed 40-character commit SHA. It must link to:

- the reviewed change/PR and the final commit;
- passing final-commit GitHub checks: `PR Gate / Repository checks + risk summary`, the path-applicable `Web / Lint, typecheck, build`, and `Supabase / Offline schema contract` plus the local-migrations/RLS job when applicable;
- named approvers and separately recorded approvals for application deployment, hosted migrations, environment administration, and pilot invitation;
- hosting/domain choice, monitoring owner, incident owner, escalation channel, and rollback decision authority;
- performed, timestamped evidence from the media-removal, backup/restore, application rollback, and database rollback drills below.

The PR Gate classification is advisory and file-based. It does not prove security. CI must be rerun for the final SHA after every change; do not reuse a check from an older commit.

## Staged release sequence

Stop at every gate. A later stage does not imply approval of an earlier or different stage.

1. **Freeze and review the candidate.** Record the exact commit, dependencies, known limitations, and reviewer decision. Require human privacy/security review for auth, RLS, private media, matching, claims, scoring, moderation, migrations, workflows, or deployment behavior.
2. **Verify the exact commit.** Confirm the required GitHub checks passed on that SHA. Run the offline advisory reporter against a reviewed non-secret evidence file. A report is evidence summarization, not an enforced workflow gate and not deployment authorization.
3. **Environment administration gate.** A separately authorized administrator verifies hosted project identity, secret placement, redirect URLs, SMTP/rate limits, least-privilege access, retention, backup capability, and audit access. Do not copy local defaults blindly. Record only non-secret results.
4. **Hosted migration gate.** Obtain separate approval, a reviewed migration plan, backup/recovery point, compatibility assessment, and rollback decision. Apply migrations only through the approved hosted procedure. Direct production database commands are intentionally absent here.
5. **Application deployment gate.** Obtain separate approval for the exact application artifact/commit. Deploy through the selected provider's reviewed procedure, then verify health, public routes, authentication, authorization negatives, and release identity.
6. **Operational verification gate.** Confirm monitoring/alerts reach the assigned person. Perform the removal, restore, and rollback drills in a non-production or explicitly authorized environment and attach redacted evidence.
7. **Pilot invitation gate.** Only after all prior evidence is reviewed, obtain separate approval to invite a small group of consenting adults. Record support and stop criteria. Do not claim background GPS; browser sessions are manually logged.

No destructive command is a safe default. Production changes, database rollback, object removal, credential rotation, and traffic changes require the named authority, a scoped procedure for the chosen providers, and contemporaneous evidence.

## Monitoring and error triage

Before pilot invitation, assign a monitoring owner, backup owner, and incident decision authority. Monitor at minimum application availability/latency, server errors, auth failures without logging codes, media proxy 404/5xx rates, Storage/download errors, moderation queue age, migration failures, and backup/drill status. Logs must exclude tokens, cookies, private paths, signed URLs, private media, user email, and precise user/location evidence.

Triage each alert by confirming time window, affected route/capability, release SHA, scope, and whether confidentiality or authorization may be involved. Correlate only with redacted request IDs. Reproduce with synthetic accounts/data where possible. Preserve evidence, assign an owner, and choose mitigate/rollback/escalate; do not experiment on private user media.

| Class | Examples | Initial action |
| --- | --- | --- |
| SEV-1 | suspected private-media exposure, authorization bypass, destructive data loss, unavailable critical recovery | stop pilot activity, restrict affected capability through approved controls, notify incident authority and privacy/security reviewer, preserve redacted evidence |
| SEV-2 | widespread auth/media failure, sustained outage, failed migration with impact | pause release/pilot expansion, assign incident lead, assess app/database rollback |
| SEV-3 | limited degradation or recoverable workflow failure | contain, document scope, schedule reviewed fix |
| SEV-4 | cosmetic/non-operational defect | track normally; do not misclassify privacy issues |

Close an incident only after cause, affected interval/scope, containment, recovery verification, follow-up owner, and user-notification decision are recorded by authorized owners.

## Media removal verification

Database status alone is not removal proof. For a synthetic test asset, a performed drill must verify all relevant surfaces: gallery/listing absence; public content proxy denial at `/api/media/{id}/content`; private preview denial at `/api/footage/{candidateId}/content`; claim-review content denial at `/api/claims/{id}/content` where applicable; object-byte/path transition in Storage; cached/CDN behavior; and absence from any authorized derivative or queued delivery. Record timestamps and expected 404/denial results without recording the path, bearer value, or bytes.

Known limitations must remain explicit:

- Direct SQL updates/deletes of `storage.objects` metadata are **not** a safe way to move or delete object bytes. Use a reviewed Storage API/provider operation and verify actual bytes at old and new locations.
- Existing migrations describe a public takedown metadata rename to `.revoked-<uuid>` while hard delete is protected. That does not itself prove byte movement/deletion; orphan retention/cleanup is unfinished HERO-19 work.
- Any already-issued bearer/signed link can remain usable until expiry or a real byte/path transition invalidates it. Current app code disables new reusable Storage signed URLs, but historical/external links still require explicit verification.
- The app proxies re-check authorization on subsequent requests. `delivery.ts` and `claim-delivery.ts` currently download and fully buffer objects with `arrayBuffer()` before responding. This is not memory-safe streaming and cannot revoke a response already in flight.

If any surface still returns bytes, classify the drill as failed, contain access through approved controls, and keep the pilot gate closed.

## Backup and restore drill

Hosted backup availability is unverified. Before a pilot, an authorized owner must document provider/version, database and Storage coverage, schedule/retention, encryption/access, recovery point/time objectives, and whether auth/configuration is covered. In an isolated authorized target, restore a selected recovery point, verify migration/version identity and representative synthetic relational data, then separately verify required synthetic Storage objects and application authorization behavior. Reconcile database references with object existence. Record duration and gaps; destroy the drill target through the provider's approved process. A backup listing or successful database restore without Storage and authorization checks is not a passed drill.

## Rollback plans

**Application rollback:** identify the last reviewed compatible artifact and its commit; confirm current database compatibility; obtain rollback authority; use the selected host's reviewed rollback mechanism; verify release identity, health, auth negatives, media proxies, and monitoring. Do not roll application code back across an incompatible migration.

**Database rollback:** prefer a reviewed forward fix when safe. Before any rollback, stop further writes through approved controls, preserve a recovery point, assess data written since the change, and obtain explicit database authority. Use the selected hosted provider's documented recovery/restore procedure in an isolated target first; verify data, Storage consistency, RLS/authorization, and application compatibility before an approved cutover. This runbook intentionally provides no generic destructive SQL or reset command.

## Offline readiness reporter

`node scripts/web-readiness.mjs --help` exits 0. With no evidence argument it intentionally returns `manual-required` and exits 1. With `--evidence <path>`, it reads only that explicit regular, non-symlink JSON file after rejecting environment and secret-like filenames, validates exact typed fields, and emits structured `pass`, `fail`, or `manual-required` results. It does not read environment files or values, use the network, contact a database/service, deploy, or mutate anything. Evidence references must be non-secret pointers, not embedded evidence content, and the reporter deliberately omits their values from output.

The reporter is advisory/offline; no current workflow calls it. It models only the always-on `PR Gate` repository check. A reviewer must separately inspect the changed paths and require the final-commit `Web` and/or `Supabase` jobs when those path-filtered workflows apply; absence of an applicable job is not waivable with a truthy value or a caller-provided “not applicable” string. A reporter `pass` only means the supplied strictly shaped assertions satisfy its enumerated advisory gates. Review the underlying check records, path applicability, evidence, and approvals independently. Missing, stale-commit, failed, malformed, string/truthy, or unperformed evidence cannot produce `releaseReady: true`.

Developer verification for this slice is owned by the later controller/reviewer stage: `node --test --test-reporter=tap scripts/web-readiness.test.mjs` and `node scripts/validate-supabase.mjs`. Those commands do not perform hosted acceptance or any drill.
