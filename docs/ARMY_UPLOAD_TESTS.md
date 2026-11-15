# Lane 4 — upload retry test integration

HERO-45 slice; test-only candidate, not product acceptance. Uses the coordinator's supplied live criteria (single normal account, required beach/date, optional exact time). No Linear/network access was made. Product source, package registration, workflows, existing assertions and inherited dirty work are unchanged.

## Run and evidence

From the repository root, using existing locked dependencies:

```sh
node --experimental-vm-modules --experimental-strip-types --test-reporter=tap --test scripts/army-upload-retry.test.mjs
```

After correction 1 the command deliberately exits 1: **18 tests, 15 PASS, 3 behavioral RED**, zero cancelled/skipped/todo tests. The original candidate had 14 tests: 13 PASS and 1 RED; all thirteen passing cases and the original reserved-ID assertion remain intact. `.army-lane-4-red.log` captures the first execution (10 inherited PASS, 1 new RED); `.army-lane-4-final-test.log` captures the original complete suite; `.army-lane-4-c1-final-test.log` is the corrected final suite. No product implementation was authorized or changed to turn the RED green. Existing code was not rewritten to manufacture historical test-first evidence.

The new file imports the candidate's `apps/web/scripts/owner-publication-correction.test.mjs`, retaining its ten substantive donor tests once. The donor is `/home/adrian/BeachHero-wave10-10/apps/web/scripts/owner-publication-correction.test.mjs`. This candidate already has its necessary capture-time and saved-state-helper import adaptations; all donor assertions remain. The output filenames were confirmed to be new, not missing donor artifacts. No separate import adapter was needed.

Original-stage checks (preserved evidence, not rerun claims):

| Check | Actual outcome / raw evidence |
| --- | --- |
| Existing upload accessibility, video duration, bulk queue, owner media status suites | 89 PASS; `.army-lane-4-focused.log` |
| `node --check scripts/army-upload-retry.test.mjs` | Exit 0; `.army-lane-4-syntax.log` |
| Scoped ESLint with existing web config | Exit 0; `.army-lane-4-lint-final.log`; root-path React/pages detection warnings remain |
| Initial lint | One `no-assign-module-variable` error, corrected by renaming a test-local variable; `.army-lane-4-lint.log` retained |
| `apps/web/node_modules/.bin/tsc --noEmit --incremental false --project apps/web/tsconfig.json` | Exit 2; five missing generated `LayoutProps` names in existing layouts; `.army-lane-4-typecheck.log`. No compiler success claimed. |
| Diff whitespace | `.army-lane-4-diff-check.log` |

Focused command:

```sh
node --experimental-vm-modules --experimental-strip-types --test apps/web/scripts/upload-accessibility.test.mjs apps/web/scripts/video-duration.test.mjs apps/web/scripts/bulk-queue.test.mts apps/web/scripts/owner-media-status.test.mts
```

## Slice acceptance map

| Assigned behavior | Evidence / status |
| --- | --- |
| Preserve donor substantive assertions | Imported existing correction suite: both publication failure modes, validation identity absence, two caller source checks, four actual handler retry tests, SQL lock-order source check. All 10 PASS. |
| Upload success / publication failure retains saved ID | Existing correction suite `saved identity survives denied/unknown...`; new mixed bulk tests assert saved-1, unknown publication, no false private claim. PASS. |
| Lost publication acknowledgement | New mixed bulk `lost acknowledgement` exercises actual queue + actual upload client, synthetic thrown action response. PASS. |
| Already-saved retry reuse | New mixed bulk retries with an intentionally invalid replacement file, observes only publication of the same ID: no validation/decode/reservation/upload/finalize; sibling results untouched. PASS. |
| Mixed bulk results | New queue compositions cover private photo, publication failure, invalid file, valid video; settlement happens once per run; only failed publication retried. PASS. |
| Image/video preflight ordering | New explicit event sequence: image bypasses decode; video metadata precedes reservation/bytes; oversized video fails before decode; overlong video fails after decode but before reservation. PASS. |
| Optional exact capture time / required context forwarded | New mixed queue asserts empty time remains empty and beach/date stay unchanged in every reservation. PASS for client forwarding only; not server validation proof. |
| Immutable upload / private-first request | New queue asserts all mocked uploads use private bucket and `upsert:false`. PASS for invocation only; immutable Storage/DB enforcement is NOT RUN. |
| Finalize lost acknowledgement / saved finalize retry | Existing `upload-accessibility.test.mjs` tests `client: finalize ...`, `client: lost finalize ack...`, returned RPC error, plus actual UI retry checks. PASS in focused run. Not duplicated. |
| Saved publication retry requires current intent | Existing upload-accessibility `client: saved publication retry with publish unchecked...`, positive control and composed single/bulk retries. PASS. Not duplicated. |
| Lost Storage acknowledgement | **RED**: the real queue drops reserved `saved-1`. Correction 1 also verifies no finalize/publication result stage or publication outcome, executes real single/bulk saved-state helpers, and adds ID-only in-memory counterexamples: both consumers unsafely choose publication. Three failing tests, one unsafe unknown-transfer recovery contract. |
| Status reconciliation | Existing owner-status action tests PASS in focused run, but upload-client and upload callers do not call it. No connected retry reconciliation exists in this frozen candidate; no concurrent lane changes assumed or new interface invented. |
| Cancellation / upload timeout | Unsupported, NOT IMPLEMENTED / NOT RUN. Existing video metadata timeout test is only decoder-preflight behavior, not transfer cancellation or upload timeout. |
| Auth/ownership, public discovery, moderator pagination, report/viewer accessibility | Outside this slice. Existing source untouched; no broad HERO-45 acceptance claimed. |

## Evidence boundaries and blocked interfaces

The new tests execute unchanged production `upload-client.ts`, `upload-rules.ts` and `bulk-queue.ts` through the existing Node VM module pattern. Actions, Supabase Storage and video decoding are explicit mocks. File objects and IDs are synthetic. A mocked accepted PUT is a scenario assumption, not evidence that Storage stored bytes. The RED proves the client's/queue's loss of the reserved identity when upload throws. The minimal next product contract must preserve reserved identity **and explicitly represent upload/unknown-transfer state**. Neither missing stage nor identity alone is sufficient. It must prohibit automatic finalization, publication and reupload until separately approved reconciliation establishes what is safe. This is a blocked interface requirement, not an implemented stage/API or authority to change product code. Returned-error ambiguity (refusal versus transport uncertainty) remains unresolved and separately scoped.

The inherited caller tests run actual handler source with synthetic hooks and excluded JSX. Their two caller regex checks and SQL regex/ordering check are source evidence only. Owner-status action tests use synthetic data/service responses; they are not executed Auth/RLS or DB proof. Neither a status snapshot nor passing mocks proves authorization, consistency under real concurrent mutations, byte integrity, takedown or five-second revocation.

NOT RUN: build, server, browser, HTTP, live Auth, DB/SQL/psql/docker, Storage, deployment, dependency changes, full broad smoke aliases, CI or parent QA. The parent reports completed independent review HOLD; this correction awaits independent rereview, not performed here. No environment/credential contents were read. Type generation was not run; it remains an integration prerequisite for full web compiler verification. No cancellation, timeouts, scoring, claims, or product policy was implemented.

## Integration proposal (lane 5 only)

Keep the RED visible; do not silently skip it or claim a green release gate. Exact standalone proposed registration from `apps/web`:

```json
"test:army-upload-retry": "node --experimental-vm-modules --experimental-strip-types --test-reporter=tap --test ../../scripts/army-upload-retry.test.mjs"
```

No package/workflow edit was made. Avoid adding this wrapper to the same invocation that already registers `owner-publication-correction.test.mjs`, since it imports that suite. A standalone job can run it without rerunning donor assertions in a combined suite. Integration, resolution of the RED, independent opposite-provider review and parent QA remain gated; no auto handoff or issue Done.

## Exact candidate identity

`.army-lane-4-before.log` contains the initial HEAD, Git status and SHA-256 manifest of tracked plus nonignored untracked source paths. `.army-lane-4-full-union.log` contains the final equivalent; `.army-lane-4-delta.log` contains exact changed/added/removed hashes and unchanged-outside-scope result. Dotenv contents are deliberately excluded; generated/dependency/ignored files are not source-manifest entries. `.army-lane-4-evidence.log` hashes the raw lane logs separately. No shared dependency symlink was traversed for writes. The only source delta is this document and `scripts/army-upload-retry.test.mjs`. All evidence logs are ignored by the existing `*.log` rule.


## Correction 1: prevent an unsafe ID-only fix from passing

Scope: only this document and `scripts/army-upload-retry.test.mjs`. The review HOLD supplied actionable findings; this is the authorized first correction, not a reset of historical budgets or release of correction 2. Test-authoring outcome is meaningful RED, **not product GREEN**.

The original lost-transfer case now checks `result.stage` is neither `finalize` nor `publication`, and `result.publication` is undefined. It executes actual `nextSavedUploadState(undefined, result)` and actual bulk `failedItem(...)`, checking that neither yields a saved finalize/publication stage, before reaching the unchanged reserved-ID assertion. With the current missing ID those safety predicates pass, then the original identity assertion fails.

Correction 2 makes the two isolated in-memory witnesses explicit rejected counterexamples: `const idOnly = { ok: false, message: result.message, mediaId: 'saved-1' };`. They do not copy the real outcome's stage or publication fields, so a future corrected client cannot alter the fixture contract; the original outcome is checked unchanged. No production bytes are patched. Both witnesses keep absent stage and undefined publication, then fail because the real saved-state decision returns `publication`. One tests the single helper and one executes the actual bulk consumer. These are multiple failing predicates of one recovery-contract defect, not three independent Storage incidents. The ordinary real-client finalize and publication acknowledgement-loss positive controls each pass through both real consumers, preserve the correct retry stage/ID and set uncertainty true; an always-denying replacement helper would fail these controls.

### Current consumer trace and evidence type

- `apps/web/src/components/studio/single-upload-form.tsx`: `nextSavedUploadState` chooses explicit finalize/publication, otherwise `previous?.stage ?? "publication"` once an ID exists. `runUpload` calls that helper on a returned failure, stores its state, and passes `resumeFrom: savedMediaId && savedStage === "finalize" ? "finalize" : undefined` on retry. Its catch currently has no newly reserved ID to retain.
- `apps/web/src/components/studio/bulk-upload-queue.tsx`: imports that exact helper; `failedItem` calls it and assigns `savedMediaId`/`savedStage`; `processQueue` carries those fields into the next job and uses the same finalize-only resume expression. Its catch carries only the job's previously saved ID.
- `apps/web/src/lib/media/upload-client.ts`: saved ID plus `resumeFrom === "finalize"` finalizes; otherwise affirmative public intent invokes publication. Thus a default publication state routes the retry toward publication even though transfer completion is unknown. This trace establishes client routing risk, not successful backend publication or accepted bytes.

The adapter strips types from unchanged non-JSX helper declarations in the single form and unchanged `savedStateOf`/`failedItem` declarations in bulk. It links bulk to those real single helpers, not a mocked safety decision. Extraction-boundary assertions are setup checks. Source tracing of full handlers is not a new rendered browser test. Existing donor handler tests remain imported unchanged.

### Correction checks and preserved failures

| Check | Result |
| --- | --- |
| Exact requested Node command shown above | `.army-lane-4-c1-final-test.log`: exit 1, 18 tests, 15 pass, 3 behavioral failures, no skips/todos |
| Pre-edit baseline with the same VM/TAP flags | `.army-lane-4-c1-baseline-test.log`: exit 1, 14 tests, 13 pass, original reserved-ID failure |
| First correction execution | `.army-lane-4-c1-test.log`: original behavioral RED plus two cross-VM prototype comparison setup failures; these two are **not behavioral RED**. Fixed by comparing the outcome's own fields in the host realm; raw output retained. |
| Focused upload accessibility + bulk queue | `.army-lane-4-c1-focused.log`: exit 0, 48 tests pass, no failures/skips/todos |
| Scoped ESLint | `.army-lane-4-c1-lint.log`: exit 0; existing root-path React/pages detection warnings |
| Syntax | `.army-lane-4-c1-syntax.log`: exit 0 |
| Preservation and whitespace | `.army-lane-4-c1-delta.log`, `.army-lane-4-c1-diff-check.log` |

The parent's earlier VM-flag omission is a setup failure, not production RED. The reproducible command includes both `--experimental-vm-modules` and `--experimental-strip-types` plus `--test-reporter=tap`. No output from the omitted-flag parent run was fabricated here.

Focused command for this correction:

```sh
node --experimental-vm-modules --experimental-strip-types --test-reporter=tap --test apps/web/scripts/upload-accessibility.test.mjs apps/web/scripts/bulk-queue.test.mts
```

No compiler rerun or type generation in this test-only correction; earlier missing `LayoutProps` results remain historical evidence. All runtime-byte, service, network, browser, build, SQL/Auth/Storage, cancellation/timeout and independent rereview/parent-QA gates remain NOT RUN. No automatic review, handoff or issue closure.

`.army-lane-4-c1-before.log` preserves full original contents of both allowed files, full source hashes, HEAD/status and hashes of all prior evidence logs before editing. `.army-lane-4-c1-delta.log` records before/after hashes, exact unified source diff, original-test-line preservation and verification that prior evidence and all outside-scope source bytes are unchanged. `.army-lane-4-c1-full-union.log` records final source hashes and Git status/HEAD. `.army-lane-4-c1-evidence.log` hashes the correction logs. Existing initial evidence files are untouched. Dotenv contents and ignored dependencies/generated files remain excluded from source manifests.
