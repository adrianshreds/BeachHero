import "server-only";
import { betterAuthRuntime, proofSignature } from "./config";

type Attempt = "mail" | "password";
const minute = 60_000;

const limits = {
  mail: { recipient: 6, global: 40, day: 90 },
  password: { recipient: 6, global: 150, day: 500 },
} satisfies Record<Attempt, { recipient: number; global: number; day: number }>;

export async function takeAuthBudget(kind: Attempt, email: string): Promise<boolean> {
  const { pool } = betterAuthRuntime();
  const db = await pool.connect();
  try {
    await db.query("begin");
    const { rows: [{ now }] } = await db.query<{ now: Date }>("select now()");
    const limit = limits[kind];
    const buckets = [
      { key: "global-day", duration: 1_440 * minute, limit: limit.day },
      { key: "global-hour", duration: 60 * minute, limit: limit.global },
      { key: proofSignature("auth-budget", email), duration: 15 * minute, limit: limit.recipient },
    ];
    await db.query("delete from auth_budget where expires_at <= now()");
    for (const bucket of buckets) {
      const window = Math.floor(now.getTime() / bucket.duration);
      const result = await db.query(`
        insert into auth_budget (bucket, count, expires_at) values ($1, 1, $2)
        on conflict (bucket) do update set count = auth_budget.count + 1
        where auth_budget.count < $3
        returning count`, [`${kind}:${bucket.key}:${window}`, new Date((window + 1) * bucket.duration), bucket.limit]);
      if (!result.rowCount) {
        await db.query("rollback");
        return false;
      }
    }
    await db.query("commit");
    return true;
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    db.release();
  }
}
