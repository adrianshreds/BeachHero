# MVP interaction reliability — planned client wave

HERO-20 and HERO-19 remain In Progress. This wave changes client interactions
only. It does not release prior backend, publication, SQL, revocation or harness
budgets, install migrations, or establish full MVP acceptance.

## Behavior

- Single upload acquires a synchronous lock before validation/upload and releases
  it in `finally`. Known-offline submissions keep the file and capture fields.
  Publication stays default-OFF; returned saved IDs still drive publication-only
  retries through the unchanged upload client.
- Bulk upload uses the same acquisition rule, retains concurrency two, checks
  connectivity before each job, and preserves completed items and saved IDs.
  A job blocked before upload says it did not start; earlier or in-flight work
  is not described as canceled or rolled back. Reconnect never resends work.
- Owner publish/unpublish retains existing permission predicates and server
  calls. Pending, rejected and successful responses have distinct announcements.
  An exception leaves the result unconfirmed and offers an explicit refresh to
  check publication. Only a successful response triggers automatic refresh.
- Reporting and triage use explicit submit handlers with controlled drafts in
  React memory. Failed or blocked submission does not reset reason/details or
  status/notes. Pending/success/error announcements retain accessible roles.
  Reports and triage do not remove media. Verified violations and authorized
  moderation remain separate from owner publication.

The small shared hook reads the existing connectivity store synchronously. An
online/unknown hint permits an explicit attempt but is not network/server proof.
No localStorage, persistent drafts, reconnect replay or optimistic server state
was added. Leaving/reloading the page can lose unsaved drafts and selected files.

## Offline verification

`apps/web/scripts/interaction-reliability.test.mjs` imports/transpiles the actual
five components and local helper/queue/validation modules. Only hooks, DOM form
data, router and external action/upload boundaries are synthetic. It exercises
actual handlers with persistent test hook state, including same-tick duplicate
calls, rejected promises, retained drafts, saved-ID retries, concurrency two and
offline between jobs. These are not real React hydration or browser tests.

Initial corrected-harness RED: 2 existing saved-ID controls passed, 13 new
interaction assertions failed. The first harness draft also had a useCallback
stub mistake; corrected before implementation (first run 1 pass / 14 fail).
Final new suite: 19 passed, zero failures/skips. Registered once in both `smoke`
and `test:mvp-integration`; prior registrations/assertions retained.

Requested checks in the authoring sandbox:

- `node scripts/interaction-reliability.test.mjs` from apps/web: 19/19.
- `npm --prefix apps/web run test:mvp-integration`: final 10/10 test-file entries pass.
- `npm --prefix apps/web run smoke`: final 27/27 test-file entries pass.
- Initial aggregate commands failed in `owner-publication-correction.test.mjs`:
  its strict import allowlist does not know the new helper/connectivity imports.
  Direct diagnosis: 6/10 pass; four caller tests stop before their assertions.
  The user explicitly approved narrow import/hook adaptation in that existing
  harness. It now loads the real shared helper/connectivity store and supports
  their hooks; every original assertion remains unchanged. Its first adaptation
  lacked useSyncExternalStore export (6/10); adding that hook completed the
  import contract. Final direct run: 10/10. Initial aggregate results were
  9/10 and 26/27 test-file entries, retained as failure evidence.
- `npm --prefix apps/web run lint`: zero errors, three existing unused-argument
  warnings in public-url.ts and signed-url.ts.
- `npm --prefix apps/web run typecheck`: blocked at Next type generation by
  EROFS writing `.next/types/routes.d.ts`; no permission broadening or success
  claim. TypeScript checking after that command did not run.
- `git diff --check`: passed.

Atlas owns independent review and real browser/backend acceptance: actual
photo/video transfer, separate users and real Auth/RLS, public beach/date viewing,
keyboard/focus/mobile behavior, real connectivity loss, physical revocation and
audited takedown remain explicitly outside this mocked offline proof.
