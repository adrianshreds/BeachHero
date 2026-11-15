# Returned Storage error regression — test-only handoff

Correction 1/2 source authoring is complete following independent HOLD; review
of the corrected candidate remains pending. Expected product GREEN is **not achieved**. No product
fix, acceptance, issue completion, merge or deployment is claimed.

## Scope and premise

Only `scripts/returned-upload-outcome.test.mjs` and this document are added.
The inherited 160-path candidate and all old tests are retained. The frozen
`/home/adrian/BeachHero-army01-04/scripts/army-upload-retry.test.mjs` supplies the
minimal VM pattern only; it is neither imported, edited nor executed. Its prior
THROWN-acknowledgement fixture budget remains closed at 2/2. This is a distinct
RETURNED-error operation, not a renamed retry of that work.

The fixture returns `{ data: null, error: { statusCode: '500', message:
'Opaque upstream error' } }` from mocked Storage upload. Its explicit premise is
an upstream error without trustworthy object-existence evidence. It asserts
neither bytes stored nor bytes absent. It does not generalize uncertainty to all
typed 403 or validation responses, and supplies no real SDK/API/RLS proof.

Unchanged production `upload-client.ts`, `bulk-queue.ts` and `upload-rules.ts`
execute through Node VM modules with TypeScript stripping. Studio actions and
the Storage client are mocks, including reservation/finalization success. There
is no network, HTTP, Auth, DB, SQL, real Storage, browser, or file-byte upload.
The successful control demonstrates actual client orchestration under mocks,
not actual private backend storage or access enforcement.

## Three tests and required behavior

1. Real MIME preflight rejects unsupported input before any preparation or
   external-boundary call.
2. Eligible private input reaches one preparation, one upload to `media-private`
   with `upsert: false`, and one finalization for the reserved ID; no publication.
   Required beach/date and omitted exact time pass through unchanged.
3. Eligible input with explicit publication intent receives the opaque returned
   500. It must retain `reserved-1`, report uncertainty, and stop after preparation
   and upload: no mark-failed, finalize, publish, removal, or repeated upload.
   Saved-byte retry stages and publication/finalization outcome claims are
   forbidden. No new production result-field schema is prescribed.

Assertions execute outside queue callbacks so the queue cannot swallow their
failures. The regression first checks actual eligible preparation and upload;
its aggregate assertion exposes both the missing ID and mark-failed call.
The message/stage assertions after that first failure are authored but **NOT RUN**
in the failing test. The no-reupload check covers this invocation only; no UI
retry/reload persistence or recovery workflow is certified.

Correction 1/2 removes only the two brittle English-copy regex gates, replacing
them with a string/nonempty-after-trimming check. Broad bans on words such as
“stored” or “public” reject honest hedged descriptions as well as false claims;
an uncertainty-synonym list also cannot establish truthful meaning. Honest
uncertainty wording remains a manual source/UI review requirement. Structural
ID, operation sequence, stage and outcome assertions, production imports,
positive controls and returned-500 premise are unchanged. There was no explicit
upload/unknown discriminant assertion to remove or replace. This correction
does not establish that any bytes were copied or stored.

## Commands and actual results

Working directory: `/home/adrian/BeachHero-followup-returned-error`.

```sh
node --experimental-vm-modules --experimental-strip-types --test-reporter=tap --test scripts/returned-upload-outcome.test.mjs
```

- Initial authoring run: exit 1; 3 tests, 0 pass, 3 fail, 0 skipped/cancelled/TODO.
  All failed with `ERR_VM_MODULE_NOT_MODULE`: the initial loader returned a
  namespace to the linker. This is a harness failure, **not product RED**.
  Preserved in `.coverage-returned-error-run.log`.
- Initial harness-corrected run: exit 1; 3 tests, 2 pass, 1 fail, 0 skipped/cancelled/TODO.
  Preserved with command, test hash and raw TAP in
  `.coverage-returned-error-run-final.log`. No test was removed or relaxed to
  obtain this result. Queue concurrency stayed 1.
  Both historical runs omitted the explicit strip-types and TAP-reporter flags;
  their original commands and evidence remain unchanged.
- Final failing sequence: `prepare` reserves `reserved-1`; `upload` returns the
  opaque error; actual client invokes `markfailed('reserved-1')`; actual queue
  delivers `{ ok: false, message: 'Opaque upstream error' }` without `mediaId`.
  The assertion expected only `prepare → upload` and retained `reserved-1`.
  This is a behavioral RED against actual production modules, not an import
  failure or self-caught sentinel.

Neither run reported a crash. The pre-existing unresolved Node SIGSEGV remains
an acceptance hold; these scoped runs do not resolve it. No crash retry,
concurrency change, core extraction, or acceptance run was performed.

Correction 1/2 executed the documented command exactly once: exit 1, 3 tests,
2 pass, 1 behavioral RED, 0 skipped/cancelled/TODO; no native SIGSEGV reported.
The failing sequence and missing-ID/no-markfailed assertion above are unchanged.
The new message checks remain unreached behind that assertion. Raw TAP, command,
exit code and executed test hash are in
`.coverage-returned-error-correction-01-run.log`. No rerun followed.

## Evidence and limits

Ignored checkout-local `.coverage-returned-error-before.log` records all 160
inherited paths and SHA-256 hashes before authoring. The final
`.coverage-returned-error-union.log` records full before/delta/union hashes,
inherited-path comparisons, frozen donor hash and verification commands with
exit codes. `.coverage-returned-error-delta.log` preserves the exact two-file
patch. The union is 162 paths: 160 inherited plus two new allowed files.

Correction evidence uses the existing ignored `.log` suffix (the literal
`.logs` suffix is not ignored; no ignore rules were changed).
`.coverage-returned-error-correction-01-before.log` freezes the prior 162-path
manifest and the two pre-correction file bodies.
`.coverage-returned-error-correction-01-delta.log` records the exact correction
patch, and `.coverage-returned-error-correction-01-union.log` records full
before/delta/union hashes and verification commands/exit codes. Only the two
allowed hashes change; all 160 inherited paths remain unchanged. Original
harness-failure and behavioral-RED logs are preserved.

NOT RUN: old/frozen suites, broad smoke/typecheck/lint, CI, build/type generation,
HTTP/Auth/DB/SQL/Storage/browser/backend acceptance, UI recovery, and independent
review of this correction. No dependencies, packages, workflows, production files, credentials,
permissions or services were changed. Current single-account ownership and
separate moderator authority, private-default explicit owner publication,
anonymous search, claims retirement, JWT and private-consent requirements are
preserved by leaving the existing candidate untouched, not newly certified.

The controller owns the opposite-provider review handoff. No reviewer was
self-assigned and no agent, tracker or PR operation was started.
