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
