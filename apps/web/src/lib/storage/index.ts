import { hostedRuntime } from "../runtime-policy.ts";
import { diskRoom, type DiskRoom } from "./disk-guard.ts";
import { assertPrivateRoot, createObjectStore, type ObjectStore } from "./object-store.ts";

export const DEFAULT_MEDIA_ROOT = "/var/lib/beachhero/media";
let shared: { root: string; hosted: boolean; store: ObjectStore } | undefined;

export function mediaRoot() {
  return process.env.BEACHHERO_MEDIA_ROOT?.trim() || DEFAULT_MEDIA_ROOT;
}

/**
 * In the hosted deployment every operation first checks, once per process, that the media root is a
 * directory only the service account can enter. A root that fails the check fails every call (and
 * is checked again on the next one), so a bad mode never goes unnoticed behind a working upload.
 */
function checked(store: ObjectStore, root: string): ObjectStore {
  let ready: Promise<void> | undefined;
  const gate = () => {
    ready ??= assertPrivateRoot(root).catch((error: unknown) => { ready = undefined; throw error; });
    return ready;
  };
  return {
    put: async (...args) => { await gate(); return store.put(...args); },
    stat: async (...args) => { await gate(); return store.stat(...args); },
    open: async (...args) => { await gate(); return store.open(...args); },
    readAll: async (...args) => { await gate(); return store.readAll(...args); },
    remove: async (...args) => { await gate(); return store.remove(...args); },
    quarantine: async (...args) => { await gate(); return store.quarantine(...args); },
    unquarantine: async (...args) => { await gate(); return store.unquarantine(...args); },
    sweep: async (...args) => { await gate(); return store.sweep(...args); },
  };
}

/** The one store this process uses. The root comes from BEACHHERO_MEDIA_ROOT, read at first use. */
export function mediaStore(): ObjectStore {
  const root = mediaRoot();
  const hosted = hostedRuntime();
  if (!shared || shared.root !== root || shared.hosted !== hosted) {
    const store = createObjectStore(root);
    shared = { root, hosted, store: hosted ? checked(store, root) : store };
  }
  return shared.store;
}

/** Whether `bytes` more still leave the reserved free space on the media filesystem. */
export function mediaRoom(bytes: number): Promise<DiskRoom> {
  return diskRoom(mediaRoot(), bytes);
}

export * from "./object-store.ts";
export { diskRoom, reservePercent } from "./disk-guard.ts";
