# Army lane 3 — actual action auth/ownership tests

Assigned checkout: `/home/adrian/BeachHero-army01-03`; unchanged HEAD: `c10ce7969b83e9f237e14b3b9b41d50515f19f9c`. Coordinator-supplied current HERO-45 single-normal-account criteria override older role language in local product/UX docs. No external tracker access occurred.

## Donor provenance and mismatch

The clarified donor files `/home/adrian/BeachHero-wave10-08/scripts/wave10-auth-ownership.test.mjs` and `/home/adrian/BeachHero-wave10-08/docs/WAVE10_AUTH_TESTS.md` are both absent (`ls` exit 2, `.army-lane-3-corrected-donor.log`). The initially assumed army filenames were new outputs, not donor names; the initial discovery log records that mistaken lookup separately. The user explicitly authorized authoring against actual modules when the corrected donor was absent. This suite is newly authored, not a port of an unavailable reviewed suite. No donor coverage or historical test-first evidence is invented.

Related existing donor tests were inspected and remain unchanged:

- `auth-security.test.mts` tests password helpers and role routing, not the requested actions. Its old surfer-to-studio denial and empty-role onboarding expectations are incompatible with the approved single account candidate; they were not imported into this suite.
- `owner-publication.test.mjs` exercises the production publication action with mocked guard/RPC. Its substantive owner RPC success, five backend refusals (foreign owner/uploading/missing object/rejected/removed), guest rejection, invalid ID and malformed acknowledgment expectations are represented here, using the actual current guard. Withdrawal RPC coverage is also retained in equivalent form. Its gallery-byte tests remain inherited, outside this new action slice, and ran in the focused regression command.
- `moderation-middle.test.mjs` includes a report action invocation, but is not the missing integrated donor. It is unchanged.
- `video-duration.test.mjs` and publication correction tests mock prepare/finalize actions to test upload clients. They cannot certify server-action authorization; unchanged.

## Standalone command and fixture boundaries

From repository root:

```sh
node --experimental-vm-modules --test scripts/army-auth-ownership.test.mjs
```

Node v22.23.3. No package imports, dependency installation, network, server or service is needed. The inline VM loader strips TypeScript and recursively loads real production source. Unknown external imports fail setup. It loads actual `studio.ts`, `owner-media-status.ts`, `media-report.ts`, `moderation-reports.ts`, guards/profile/roles and their real media/capture helpers. It does not replace the guarded actions or guards with mocks.

Only Supabase client construction, Next redirect and Next revalidation are mocked. Auth users/profile/roles, table replies and RPC acknowledgments are explicit fixtures. Query filters are emulated for beach/media rows; no RLS engine is implemented. Foreign finalize rows are returned by the fixture unless the actual query excludes them, exercising the action's explicit ownership check. Assertions inspect recorded predicates and RPC calls as well as returned results. Report foreign ownership is not treated as a required denial: reporting another owner's eligible media is a normal operation.

This is **not genuine JWT/Auth, SQL/RLS, Storage, HTTP or browser proof**. Publication foreign-owner denial is a simulated RPC error, not an independently executed database authorization check. Status missing-profile refusal likewise simulates backend permission denial; that action does not check profiles itself. Anonymous/missing-profile report refusal is RPC-error propagation, not an app-level pre-RPC guard. Retry cleanup verifies every delete predicate, not actual database deletion or immutability enforcement. Real content bytes and upload retry transport are outside this slice.

## Acceptance map for this slice

| Requirement | Evidence / limitation |
| --- | --- |
| Actual active upload/finalize/publish/status/report modules | Loaded and executed by 55 passing tests; moderator triage also exercised |
| Ordinary single account without surfer/photographer role | Positive prepare, finalize, publish, withdraw, status and report controls |
| Upload beach/date required; exact time optional | Empty beach/date refuse without reservation; omitted time remains NULL; owner/private bucket/pending/uploading fields asserted |
| Anonymous, signed-out, missing-profile denial | Real guard before media access for prepare/finalize/publish/cleanup/withdraw; profile read error also denies |
| Foreign ownership | Actual foreign drop/finalize denial; own-status owner predicate even for moderator; publication simulated backend refusal |
| Finalize boundary | Foreign owner/path, public bucket, ready and removed reservations acquire no finalize RPC; valid reservation uses only finalize RPC |
| Retry immutable-media guards | Exact id, owner, uploading, pending and private-bucket delete predicates asserted |
| Status safety | Signed-out/anonymous denial; foreign not-found; no writes; non-atomic result; no storage fields; missing-profile backend refusal propagation |
| Moderator privilege separation | Real guard rejects empty/surfer/photographer roles; moderator positive triage RPC; owner status never broadens for moderator |
| Reports do not authorize takedown | Submission and triage each call only their respective RPC, with no direct mutations |
| Preserve donor/inherited assertions | Existing files untouched; equivalent publication expectations enumerated above; missing intended donor explicitly disclosed |
| Package/workflow registration | Unchanged; exact proposed lane-5 registration below |
| Source identity / unchanged outside scope | Before/delta/full-union manifests and Git status/HEAD in logs; only two requested output files changed |

## Actual check results

- **Implemented:** `scripts/army-auth-ownership.test.mjs` (inline loader, no helper file) and this document only.
- **Verified:** standalone suite 55/55; focused existing suites 60/60; `node --check`; explicit ESLint `no-unused-vars` and `no-undef`; final `git diff --check`.
- **RED:** no demonstrated product security RED. Initial run was 54/55 because the beach fixture ignored its query filters and returned a beach for an empty ID. The assertion was preserved, the fixture corrected, and the initial raw log retained. This is a fixture defect, not a product RED or vertical-TDD proof. No production behavior was added or changed; no product code was rewritten to manufacture RED.
- **Blocked check:** `tsc --noEmit --incremental false` exits 2: missing generated `LayoutProps` in five existing layouts. No typegen/build/server was run. This compiler invocation does not typecheck the root MJS test.
- **Lint qualification:** the initial web-config invocation skipped the root test as outside its base path. A second explicit scoped lint command actually checked it and passed; it is not a full repository lint claim.
- **NOT RUN:** genuine JWT/Auth, DB/RLS/SQL/Storage, HTTP/browser/accessibility, live retry/immutable-media behavior, deployment, independent opposite-provider review and parent QA. Historical revocation/takedown and other runtime gates remain unchanged.

Raw stdout/stderr and command exit codes are under ignored `.army-lane-3-*.log` in this checkout. `.army-lane-3-tests-initial.log` preserves original TAP (54 pass / 1 fixture failure); `.army-lane-3-tests-final.log` contains final TAP (55 pass / 0 fail). `.army-lane-3-focused.log` records:

```sh
# Working directory: apps/web
node --experimental-vm-modules --test scripts/owner-publication.test.mjs scripts/owner-media-status.test.mts scripts/single-account-media.test.mts
```

Those existing suites mix executable behavior and source/SQL assertions. Their 60 passing tests are not 60 runtime backend tests. `.army-lane-3-syntax.log`, `-lint.log`, `-lint-scoped.log`, and `-typecheck.log` preserve the other commands/results. A read-only filesystem rejection interrupted the first correction/log attempt; approved execution subsequently completed it. No permission settings changed.

## Integration proposal and source identity

Lane 5 only: run the standalone command above from repository root; if registering under `apps/web/package.json`, the exact command is `node --experimental-vm-modules --test ../../scripts/army-auth-ownership.test.mjs` (suggested alias `test:army-auth-ownership`). No registry/workflow file was changed here.

`.army-lane-3-before.log` records entry HEAD/status and full source manifest. `.army-lane-3-final.log` records final HEAD/status, exact before/after delta and full union, outside-scope comparison, diff check and ignored-log verification. Manifests cover tracked plus nonignored untracked paths, preserving inherited dirty work. Dotenv paths are explicitly excluded without reading their bytes; ignored logs and shared node_modules are excluded. No dependency symlink was traversed for writes. Logs cannot include their own final hashes recursively.

The missing donor's earlier evidence remains unavailable. Finalize RPC transport/error branches, backend enforcement, real JWT, private authorization/revocation, UI accessibility, end-to-end retry and independent review/QA remain separate gates; passing mock tests do not close them. No product issue Done, automatic handoff, extra worker, later defect-correction release, commit/push/merge/deploy or external message occurred.
