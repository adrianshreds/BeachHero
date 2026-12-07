import type { Pool, PoolClient } from "pg";

export type AuthAttempt = "mail" | "password";
const minute = 60_000;
const limits = {
  // clientDay bounds how many sign-in emails, and so how many new accounts, one client address
  // can create in a day. The global day budget (90 emails) still bounds the whole site.
  mail: { client: 24, clientDay: 12, recipient: 6, global: 40, day: 90 },
  password: { client: 30, clientDay: 500, recipient: 6, global: 150, day: 500 },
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
  override: { clientDay?: number } = {},
): Promise<boolean> {
  // The operator may tune the daily cap per client address (default 12 sign-in emails); the browser
  // suites send far more mail than that from one loopback address and raise it for their own stack.
  // A dynamic name keeps Next from inlining the value at build time (same trick as the Maps key).
  const name = "BEACHHERO_AUTH_CLIENT_DAY_LIMIT";
  const configured = Number(process.env[name]);
  if (override.clientDay === undefined && kind === "mail" && Number.isInteger(configured) && configured >= 1 && configured <= 100_000) {
    override = { clientDay: configured };
  }
  const db = await pool.connect();
  try {
    const now = fixtureTime ?? (await db.query<{ now: Date }>("select now()")).rows[0].now;
    const limit = limits[kind];
    await db.query("delete from auth_budget where expires_at <= $1", [now]);

    // Charge the client even if a shared or recipient limit later refuses
    // the attempt. A refused client never consumes a shared allowance.
    if (!await takeBucket(db, now, kind, `client:${clientKey}`, 15, limit.client)) return false;
    if (!await takeBucket(db, now, kind, `client-day:${clientKey}`, 1_440, override.clientDay ?? limit.clientDay)) return false;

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
