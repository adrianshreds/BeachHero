# Offline notice — bounded HERO-20 slice

Task: `HERO-20-OFFLINE-NOTICE-BUILD-01`. This implements the missing E-04 banner only, not full E-04 or HERO-20 acceptance.

## Contract

`OfflineNotice` is mounted once as a stable sibling between the site header and route content in the root layout. It never owns/wraps route children, changes their keys, handles forms, moves focus, or persists drafts. Protected layouts, guards and actions are unchanged.

The client component uses React `useSyncExternalStore` with an `unknown` server snapshot. Module initialization, SSR and hydration's first render do not read browser globals and render an empty, stable polite/atomic status region. After subscription, exactly `navigator.onLine === false` reveals the passive warning. Exactly `true` removes it; absent/nonboolean hints are unknown and show no warning. An already-offline device is detected by the post-subscription snapshot check, without waiting for a new offline event.

The store has one shared online/offline listener pair while subscribers exist. Identical snapshot events are suppressed; each cleanup removes its own subscriber idempotently and the last cleanup removes the original listener functions. Strict Mode setup/cleanup/setup is supported. No backend/network health probe is performed: device online does not prove server reachability, and device offline does not prove that a previous mutation failed. No automatic reload, refresh, retry, upload replay, mutation, storage, telemetry or submission interception is added.

The warning uses existing provisional amber styles, ordinary wrapping text and normal document flow. The empty live region has no padding/border; only the offline paragraph has visible styling. No focusable/dismiss control or focus stealing. Forced-colors adjustment is left to the browser.

## Reproducible offline checks

From `apps/web` with the installed dependencies:

```sh
node --experimental-strip-types --test scripts/offline-notice.test.mts
npm run smoke
npm run lint
npm run typecheck
git diff --check
```

Tests transpile the actual component/store with installed TypeScript and render actual React markup with real React hooks/server rendering. Native Node `EventTarget` exercises listener ownership, transitions and teardown. The store/source injection is a unit-test seam, not a substituted UI. A snapshot-driven server render exercises offline/online/unknown presentation; it is **not** browser hydration evidence.

Coverage includes SSR with browser-global getter traps, offline before subscription, subsequent offline/online/unknown transitions, repeated events, shared subscribers, exact listener cleanup, Strict Mode-like subscription lifecycle, missing navigator/nonboolean hints, default window/navigator wiring and safe passive single-notice markup.

## Remaining work / limitations

**NOT RUN:** real browser hydration, navigation, screen-reader announcement, focused form/input preservation, 320px/zoom/forced-colors visual checks, authenticated flows and production build. Build is intentionally deferred to the coordinator's offline-font fixture; no Google Fonts access was attempted. Node SSR/event tests do not establish these browser properties. Independent review and authorized browser QA remain required.

**Unmet separate E-04 milestones:** offline submit gating, safe draft retention/persistence and per-form ambiguous-save recovery. This warning intentionally does not disable submissions or promise draft recovery. It does not make uploads reliable, prevent duplicates, fix races/revocation/scoring, or establish backend availability. No broader security/pilot/release claim follows from these checks.
