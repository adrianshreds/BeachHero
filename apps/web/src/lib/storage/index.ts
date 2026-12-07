import { createObjectStore, type ObjectStore } from "./object-store.ts";

export const DEFAULT_MEDIA_ROOT = "/var/lib/beachhero/media";
let shared: { root: string; store: ObjectStore } | undefined;

/** The one store this process uses. The root comes from BEACHHERO_MEDIA_ROOT, read at first use. */
export function mediaStore(): ObjectStore {
  const name = "BEACHHERO_MEDIA_ROOT";
  const root = process.env[name]?.trim() || DEFAULT_MEDIA_ROOT;
  if (!shared || shared.root !== root) shared = { root, store: createObjectStore(root) };
  return shared.store;
}

export * from "./object-store.ts";
