// Removes files that no registry row names (a crash between writing the bytes and inserting the
// row leaves one) once they are older than the grace period. Any database error aborts the sweep
// before it removes anything it cannot vouch for. Operator tool; the application logins never run it.
import type { ObjectStore } from "../../src/lib/storage/object-store.ts";

type Operator = { query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }> };

export const DEFAULT_GRACE_MS = 60 * 60 * 1000;

export function sweepUnregistered(store: ObjectStore, operator: Operator, graceMs = DEFAULT_GRACE_MS) {
  return store.sweep(async (_kind, id) => {
    const { rows } = await operator.query<{ known: boolean }>(
      "select exists (select 1 from storage.objects where id = $1::uuid and bucket_id = 'media') as known", [id]);
    return rows[0]?.known === true;
  }, graceMs);
}
