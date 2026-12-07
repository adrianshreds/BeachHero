import type { Pool } from "pg";

// Session-level advisory locks held on one leased connection while the bytes stream in. They are
// shared by every process that talks to this database and vanish with the connection, so a crashed
// process never keeps a slot. hashtext() maps an id to the second key; a collision only makes two
// unrelated uploads wait for each other, never run together.
const MEDIA_KEY = 1112032077;
const ACCOUNT_KEY = 1112032078;
const GLOBAL_KEY = 1112032079;

export type SlotRefusal = "media_busy" | "account_busy" | "server_busy";

export function globalSlots(env: Record<string, string | undefined> = process.env) {
  const value = Math.trunc(Number(env.BEACHHERO_UPLOAD_SLOTS ?? 3));
  return Number.isFinite(value) ? Math.min(8, Math.max(1, value)) : 3;
}

/**
 * Runs `work` while this media item, this account (one upload at a time) and one of the
 * project-wide upload slots are held. Nothing is read from the request until a slot is granted.
 */
export async function withUploadSlot<T>(
  pool: Pool, accountId: string, mediaId: string, work: () => Promise<T>, slots = globalSlots(),
): Promise<{ ok: true; value: T } | { ok: false; reason: SlotRefusal }> {
  const lease = await pool.connect();
  const held: [number, string | number][] = [];
  let discard = false;
  const onError = () => { discard = true; };
  lease.on("error", onError);
  const take = async (key: number, id: string | number) => {
    const { rows: [row] } = typeof id === "number"
      ? await lease.query<{ ok: boolean }>("select pg_try_advisory_lock($1::int, $2::int) as ok", [key, id])
      : await lease.query<{ ok: boolean }>("select pg_try_advisory_lock($1::int, hashtext($2)) as ok", [key, id]);
    if (row?.ok) held.push([key, id]);
    return row?.ok === true;
  };
  try {
    if (!await take(MEDIA_KEY, mediaId)) return { ok: false, reason: "media_busy" };
    if (!await take(ACCOUNT_KEY, accountId)) return { ok: false, reason: "account_busy" };
    let slot = false;
    for (let index = 0; index < slots && !slot; index++) slot = await take(GLOBAL_KEY, index);
    if (!slot) return { ok: false, reason: "server_busy" };
    return { ok: true, value: await work() };
  } finally {
    try {
      for (const [key, id] of held.reverse()) {
        if (typeof id === "number") await lease.query("select pg_advisory_unlock($1::int, $2::int)", [key, id]);
        else await lease.query("select pg_advisory_unlock($1::int, hashtext($2))", [key, id]);
      }
    } catch {
      discard = true;
    }
    lease.off("error", onError);
    // A connection that could not unlock is destroyed: closing it releases every lock it holds.
    lease.release(discard);
  }
}
