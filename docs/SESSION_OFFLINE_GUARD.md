# Session form offline submit guard — partial HERO-20 milestone

Task: `HERO-20-SESSION-OFFLINE-GUARD-BUILD-01`.

## Invariant and implementation

A hydrated `SessionForm` must not initiate a new create/update/submit/delete through its form submission path when the current browser connectivity hint is exactly offline. This is client UX protection, not authentication/authorization, idempotency, reliable transport or a server security boundary.

The existing offline-notice module now exposes `useConnectivityHint` and `getCurrentConnectivityHint`. Both use the existing single `browserConnectivity` store; banner copy, styling, SSR unknown snapshot, source logic and listener lifecycle are retained. No second network store/listener pair or backend probe was introduced.

`SessionForm` uses that shared hook to add offline to its existing button gates: save/submit stay disabled for `pending || offline`; draft delete stays disabled for `deletePending || offline`. Existing editability and conditional draft-delete rendering remain intact. Ordinary editable beach/date/time/notes fields remain editable offline. A short non-live contextual explanation is associated with the forms/buttons using a generated ID; the global banner remains the sole new connectivity live status. No focus movement is added.

Both form `onSubmit` entrypoints run the same synchronous guard. It reads the current hint at the event, not the previous render, and calls `preventDefault` only for exact offline. This protects the client submission event even if a control was enabled before the browser hint changed. No form values, submitter intent fields, action references, action-state hooks or server actions are wrapped/reimplemented. Reconnection never invokes an action: a fresh explicit user submission is required.

The installed React 19.3 renderer was inspected before implementation:

- `react-dom/cjs/react-dom-client.development.js`, `SyntheticBaseEvent.preventDefault` forwards to the native event's `preventDefault`.
- `react-dom/cjs/react-dom-client.production.js`, form-action `extractEvents$1` checks `nativeEvent.defaultPrevented` before starting the action. The prevented branch does not dispatch the action; in a transition it can update pending status with a null action. This guard does not start a transition.
- Installed Next 16.4 forms documentation preserves form `action` and server-side auth/validation responsibilities.

## Data and recovery limits

No DOM reset, conditional form subtree/key changes, storage, persistence, input clearing, focus effects, auto replay, route refresh or navigation is added by the guard. Existing successful-action redirect/refresh behavior remains unchanged. Already-in-flight actions are not cancelled or assumed rolled back. The device hint does not prove previous save failure or server reachability. Unknown/online permit the original flow; errors and validation remain authoritative on the server.

No promise is made about pre-hydration or no-JavaScript submissions, direct native `form.submit()` (which bypasses submit events), direct action calls or connectivity changes after the synchronous check. Enter/requestSubmit/native React action dispatch and focused input/selection retention require actual browser QA.

## Executed unit/source evidence

The new suite transpiles the actual SessionForm, shared connectivity module and local status/styles, renders actual React markup with real React hooks, captures actual JSX form event callbacks and invokes them with native Node cancelable Events. Only server actions/router are side-effect-rejecting external mocks. React hooks/JSX creation are instrumented to observe original action/dispatcher and subscription function identities, not replaced with fake state or UI.

TDD used two real behavior slices:

1. The existing form rendered successfully, but the first test failed because its actual `onSubmit` was undefined. After the current-reader and both guards were added, it passed.
2. The shared-store test then failed because only the banner subscribed. After adding/reusing the shared hook in SessionForm/banner, both tests passed. Additional regressions cover unknown/online/new explicit events, original action and dispatcher wiring/submitter intents, SSR editable fields and locked-session behavior.

From `apps/web`:

```sh
node --experimental-strip-types --test scripts/session-offline-guard.test.mts scripts/offline-notice.test.mts
npm run smoke
npm run lint
npm run typecheck
git diff --check
```

All 8 existing banner cases remain unmodified and registered. Exact counts, raw RED/GREEN logs and candidate hashes are in the task handoff report.

## NOT RUN / remaining scope

No browser, build, Auth/DB/API/Storage or production execution was run. Node SSR is not hydration, mounted pending-state/reconnect behavior, assistive-technology or actual React DOM submit-dispatch evidence. Offline disabled-state rendering, pending/permission retention on reconnect, form mount/input/selection/focus preservation and Enter/requestSubmit/stale-DOM action suppression need independent browser QA before acceptance.

Other forms, confirmations outside SessionForm, uploads, persisted draft retention, duplicate-upload/idempotency, races, media revocation and broader HERO-20 gates remain out of scope and unmet by this milestone. Server actions and authorization stay byte-identical. This does not close E-04/HERO-20 or authorize merge/release.

## Session-flow extension — HERO-20-SESSION-FLOW-OFFLINE-GUARDS-BUILD-01

This separate extension adds the same current-hint guard to `SessionConfirmForm` (all three responses, including the mutating Skip for now) and `ModSessionReviewForm` (all four decisions). `preventOfflineSubmit(event: { preventDefault(): void })` is exported from the existing client offline-notice module. It reads the existing store's current hint and prevents only exact offline. SessionForm now imports that same helper instead of defining an equivalent private function; its copy, gates and other behavior remain unchanged.

Both target forms retain their original useActionState action/dispatcher, hidden context, submitter names/values and successful-action redirect effects. Offline is OR-ed with existing pending conditions. Eligible approval still additionally requires surfer confirmation `yes`; reconnect does not override that condition. Ordinary time/notes fields remain editable offline. Each form has a unique useId reason associated only while offline, with one complete literal: “Your device appears offline. Check your connection before submitting.” These local reasons are non-live; the existing global banner remains the connectivity live region. No focus, reset, persistence, form-parent/key changes, automatic replay/refetch or in-flight cancellation was added.

The new `scripts/session-flow-offline-guards.test.mts` executes actual production components/store/helper with real React hooks/markup and Node cancelable Events. External server/router boundaries reject unexpected side effects rather than returning fake successes. JSX/action-hook instrumentation forwards real behavior. Opt-in TEST-only snapshot-driven markup supplies the current snapshot to the real server-render hook argument solely to inspect offline controls/reasons; it is not production SSR/hydration. Tests cover actual stale-render callback prevention, exact-false/online/unknown helper behavior, original action/dispatcher/hidden fields/all seven submitter values, all seven disabled offline buttons, editable ordinary fields, exact reason text/associations and approval remaining disabled without confirmation after an online snapshot. The original fourteen focused cases remain unchanged.

No browser or build was run in this source stage. Mounted pending state and real reconnect behavior, React DOM action suppression for click/Enter/requestSubmit, input/selection/focus/mount preservation and assistive-technology behavior require independent authorized browser QA. Server actions/authorization/eligibility/scoring are byte-identical and remain authoritative; this is not a security boundary or proof of real Auth. No protection is claimed before hydration/no-JS, direct native form.submit, direct actions or a hint changing after the synchronous check. Other forms/uploads, persisted private drafts, transport ambiguity, idempotency/concurrency/media/security/pilot gates remain outside this extension; full E-04/HERO-20 is not complete.
