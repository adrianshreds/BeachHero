import type { Pool, PoolClient } from "pg";

export type AuthAttempt = "mail" | "password";
const minute = 60_000;
const limits = {
  mail: { client: 24, recipient: 6, global: 40, day: 90 },
  password: { client: 30, recipient: 6, global: 150, day: 500 },
};

async function takeBucket(db: PoolClient, now: Date, kind: AuthAttempt, key: string, minutes: number, limit: number) {
  const duration = minutes * minute;
  const window = Math.floor(now.getTime() / duration);
  const result = await db.query(`
    insert into auth_budget (bucket, count, expires_at) values ($1, 1, $2)
    on conflict (bucket) do update set count = auth_budget.count + 1
    where auth_budget.count < $3
    returning count`, [`${kind}:${key}:${window}`, new Date((window + 1) * duration), limit]);
  return result.rowCount === 1;
}

export async function takeDatabaseAuthBudget(
  pool: Pool, kind: AuthAttempt, recipientKey: string, clientKey: string, fixtureTime?: Date,
): Promise<boolean> {
  const db = await pool.connect();
  try {
    const now = fixtureTime ?? (await db.query<{ now: Date }>("select now()")).rows[0].now;
    const limit = limits[kind];
    await db.query("delete from auth_budget where expires_at <= $1", [now]);

    // Charge the client even if a shared or recipient limit later refuses
    // the attempt. A refused client never consumes a shared allowance.
    if (!await takeBucket(db, now, kind, `client:${clientKey}`, 15, limit.client)) return false;

    await db.query("begin");
    const allowed = await takeBucket(db, now, kind, "global-day", 1_440, limit.day) &&
      await takeBucket(db, now, kind, "global-hour", 60, limit.global) &&
      await takeBucket(db, now, kind, recipientKey, 15, limit.recipient);
    await db.query(allowed ? "commit" : "rollback");
    return allowed;
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    db.release();
  }
}
