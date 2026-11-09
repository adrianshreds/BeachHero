"use client";

import { useSyncExternalStore } from "react";

type ConnectivityHint = "online" | "offline" | "unknown";
type ConnectivitySource = {
  events: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  readOnline: () => unknown;
};

function browserSource(): ConnectivitySource | null {
  if (typeof window === "undefined" || typeof navigator === "undefined") return null;
  return { events: window, readOnline: () => navigator.onLine };
}

/** Passive browser hint, with an injectable event source for offline unit tests. */
export function createConnectivityStore(getSource: () => ConnectivitySource | null = browserSource) {
  const subscribers = new Set<() => void>();
  let source: ConnectivitySource | null = null;
  let previous: ConnectivityHint = "unknown";

  function getSnapshot(): ConnectivityHint {
    const online = getSource()?.readOnline();
    return online === false ? "offline" : online === true ? "online" : "unknown";
  }
  function notify() {
    const next = getSnapshot();
    if (next === previous) return;
    previous = next;
    for (const subscriber of subscribers) subscriber();
  }
  function subscribe(onChange: () => void) {
    // Separate entries make each cleanup own exactly one subscription, even
    // when the same callback is registered more than once.
    const subscriber = () => onChange();
    subscribers.add(subscriber);
    if (subscribers.size === 1) {
      source = getSource();
      previous = getSnapshot();
      source?.events.addEventListener("online", notify);
      source?.events.addEventListener("offline", notify);
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      subscribers.delete(subscriber);
      if (subscribers.size === 0) {
        source?.events.removeEventListener("online", notify);
        source?.events.removeEventListener("offline", notify);
        source = null;
      }
    };
  }
  // Used for both SSR and hydration's first render. Never reads browser globals.
  function getServerSnapshot(): ConnectivityHint { return "unknown"; }
  return { subscribe, getSnapshot, getServerSnapshot };
}

type ConnectivityStore = ReturnType<typeof createConnectivityStore>;
const browserConnectivity = createConnectivityStore();

/** Read at the submission event, not from an earlier rendered snapshot. */
export function getCurrentConnectivityHint() {
  return browserConnectivity.getSnapshot();
}

/** Synchronous client submit gate; does not infer the result of prior work. */
export function preventOfflineSubmit(event: { preventDefault(): void }) {
  if (getCurrentConnectivityHint() === "offline") event.preventDefault();
}

/** Shared with forms; the default store is also the banner's store. */
export function useConnectivityHint(store: ConnectivityStore = browserConnectivity) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}

/** A sibling of route content, never a conditional parent of forms or layouts. */
export function OfflineNotice({ store = browserConnectivity }: { store?: ConnectivityStore } = {}) {
  const hint = useConnectivityHint(store);
  return (
    <div role="status" aria-live="polite" aria-atomic="true">
      {hint === "offline" ? (
        <p className="border-b border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950 break-words sm:px-6">
          Your device appears offline. Check your connection before saving or uploading.{" "}
          This does not confirm whether an earlier action completed.
        </p>
      ) : null}
    </div>
  );
}
