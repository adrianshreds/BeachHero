# CI path-filter and test-registration coverage

`scripts/army-ci-coverage.test.mjs` is an offline check that runs in the Supabase `validate` job (Node only, no install or service). It reads the workflow YAML and package scripts as plain text and checks that each test's real file inputs fall inside the path filter of the workflow that runs it.

## Rules

1. The `push` and `pull_request` path filters in `web.yml` and `supabase.yml` must be identical, and every literal path in them must exist.
2. PR Gate stays unfiltered. It still runs lint, typecheck, smoke, build and the offline Supabase validator, and its `contents: read` permission is unchanged.
3. `web.yml` must trigger on web source and tests, and on every file outside `apps/web` that the smoke tests read (`supabase/**`, `docs/TESTING.md`).
4. Every offline `apps/web/scripts/*.test.{mts,mjs}` file is registered in `smoke`. `test:mvp-integration` is a strict subset of `smoke`.
5. Every root `scripts/*.test.mjs` runs in the Supabase `validate` job, and the files it reads through `import.meta.url` trigger `supabase.yml`. One example is `apps/web/src/app/actions/media-report.ts`, which the report-eligibility test reads. A registration line is `run: node --test <file>`; the only other accepted forms are `run: node --experimental-vm-modules --test <file>` and `run: node --experimental-vm-modules --experimental-strip-types --test <file>`.
6. Each `npm run test:*` suite that the `rls` job runs triggers `supabase.yml` when its integration script changes, or when any file it imports through a relative path changes (`scripts/lib/**`, `src/lib/sessions/selects.ts`).
7. `supabase.yml` triggers on `apps/web/**` for both push and pull_request. This is required coverage. The reasons:
   - The `rls` job runs `npm ci`, `npm run build` and the invite HTTP journey against the built app, so route handlers (`src/app/api/invite/**`), build-only modules (`src/lib/referrals/prefill.ts`) and `package-lock.json` are all inputs.
   - The `validate` job's coverage check must also run when someone adds a new web test that is not registered yet.
   - The representative paths for these cases are probed explicitly, because the import closure in rule 6 cannot see them.
8. The existing SQL suites, the retirement TAP runner and the workflow permissions are kept.
9. `scripts/army-auth-ownership.test.mjs` (55 offline auth, role and ownership boundary tests) runs exactly once in the Supabase `validate` job as `node --experimental-vm-modules --test scripts/army-auth-ownership.test.mjs`. It needs Node 22 only: no `npm ci`, network, database or service. The flag is required because the suite evaluates real `apps/web/src` server actions through `vm.SourceTextModule`. Both the push and pull_request filters must cover the suite file and every `apps/web/src` module it evaluates, including transitive `@/` and relative imports (`app/actions/studio.ts`, `media-report.ts`, `moderation-reports.ts`, `owner-media-status.ts` and their imports). The `validate` job may not contain `if:` or `continue-on-error`. The local alias `npm run test:army-auth-ownership` is kept. Supabase clients, auth identities and RPC replies in this suite are fixtures, so it is boundary proof only and never RLS or JWT proof.
10. `scripts/army-upload-retry.test.mjs` (offline upload retry and unknown-outcome regressions) runs exactly once in the Supabase `validate` job as `node --experimental-vm-modules --experimental-strip-types --test scripts/army-upload-retry.test.mjs`; both flags are required because it evaluates `apps/web/src` `.ts` sources through `vm.SourceTextModule`. Both filters list the file literally, and the `validate` job may not contain `if:` or `continue-on-error`. The UI suite `apps/web/scripts/unknown-upload-transfer.test.mjs` is registered exactly once in `smoke` and in `test:mvp-integration`. The checker also feeds mutated copies (step removed, a flag dropped, duplicated, conditional, non-blocking, a filter path missing, a registration removed or duplicated) and requires each to be rejected. Actions, Storage and browser boundaries in these suites are mocked: source-wired; CI/runtime acceptance pending.
11. `scripts/returned-upload-outcome.test.mjs` (offline returned-error upload outcome tests) runs exactly once in the Supabase `validate` job as `node --experimental-vm-modules --experimental-strip-types --test scripts/returned-upload-outcome.test.mjs`; both flags are required because it evaluates `apps/web/src` `.ts` sources through `vm.SourceTextModule`. Both filters list the file literally, the `validate` job may not contain `if:` or `continue-on-error`, and mutated copies (step removed, a flag dropped, duplicated, conditional, non-blocking, a filter path missing) must be rejected. Its Storage, action and browser boundaries are mocked: source-wired; CI/runtime acceptance pending.

## Overlap between smoke and mvp-integration

`test:mvp-integration` (28 files) is a subset of `smoke` (45 files) in this candidate. On CI the same files run once, through `smoke`. Count them only once. Do not add the two numbers together.

## Not registered (needs later integration)

- Concurrent-lane files that are not frozen yet (including the other `army01-0x` lanes): register them during integration once each one has passed its own review.
- These SQL fixtures exist but no CI step runs them, so they are not accepted proof: `grouped_moderation_pagination.sql`, `single_account_optional_time.sql`, `owner_publication*.sql`, `owner_publication_concurrency.spec`. `identity_claims_retirement.sql` runs only through `run-retirement-tap.mjs`.
