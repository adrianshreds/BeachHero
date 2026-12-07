import type { Pool, PoolClient } from "pg";

export type AuthAttempt = "mail" | "password";
const minute = 60_000;
// Sign-in emails. Three things are being protected, and each has its own limit:
//  - the people on the site: one client address cannot lock others out, so the global limits are far
//    above what any real day needs (a few hundred sign-ins) and no single address can use much of them;
//  - one recipient: nobody can mail-bomb a person (recipient: 6 per 15 minutes, recipientDay: 12 a day);
//  - the mail provider: `day` is the site's ceiling, and it is the number to match to the provider's
//    daily send allowance (BEACHHERO_AUTH_GLOBAL_DAY_LIMIT; the hourly limit follows as a fifth of it).
// clientDay is per client address and covers shared mobile-carrier addresses (many real people behind
// one address) while still bounding how many new accounts one address can make: 30 a day.
// Passwords: one account is tried at most 6 times in 15 minutes (that is also the lock after repeated
// failures) and 25 times a day, whoever the client is.
// A resend from a browser that already holds a live code for the same address spends its own small
// allowance (`resend`, per 15 minutes) instead of the recipient's, so someone who asks for codes for
// another person's address cannot use up that person's allowance and lock them out of signing in; the
// client and site limits still apply to every resend.
// Exhausting the site-wide ceiling takes about 34 addresses at the default, not the 8 that 12 a day
// against a 90 ceiling needed. A site-wide ceiling can always be used up by enough addresses; the
// operator alert and these env knobs are the response (see deploy/README.md).
const limits = {
  mail: { client: 24, clientDay: 30, recipient: 6, recipientDay: 12, resend: 10, global: 200, day: 1_000 },
  password: { client: 30, clientDay: 500, recipient: 6, recipientDay: 25, resend: 0, global: 150, day: 500 },
};

/** An operator knob read at call time (a dynamic name keeps Next from inlining it at build time). */
function configured(name: string, min: number, max: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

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
  override: { clientDay?: number; day?: number; resend?: boolean } = {},
): Promise<boolean> {
  // The operator may tune the daily cap per client address and the site-wide daily ceiling for mail;
  // the browser suites send far more mail than that from one loopback address and raise them for their
  // own stack.
  if (kind === "mail") {
    override = {
      clientDay: override.clientDay ?? configured("BEACHHERO_AUTH_CLIENT_DAY_LIMIT", 1, 100_000),
      day: override.day ?? configured("BEACHHERO_AUTH_GLOBAL_DAY_LIMIT", 10, 100_000),
      resend: override.resend,
    };
  }
  const limit = limits[kind];
  const day = override.day ?? limit.day;
  const hour = override.day === undefined ? limit.global : Math.max(40, Math.ceil(day / 5));
  const db = await pool.connect();
  try {
    const now = fixtureTime ?? (await db.query<{ now: Date }>("select now()")).rows[0].now;
    await db.query("delete from auth_budget where expires_at <= $1", [now]);

    // Charge the client even if a shared or recipient limit later refuses
    // the attempt. A refused client never consumes a shared allowance.
    if (!await takeBucket(db, now, kind, `client:${clientKey}`, 15, limit.client)) return false;
    if (!await takeBucket(db, now, kind, `client-day:${clientKey}`, 1_440, override.clientDay ?? limit.clientDay)) return false;

    await db.query("begin");
    const allowed = await takeBucket(db, now, kind, "global-day", 1_440, day) &&
      await takeBucket(db, now, kind, "global-hour", 60, hour) &&
      (override.resend
        ? await takeBucket(db, now, kind, `resend:${recipientKey}`, 15, limit.resend)
        : await takeBucket(db, now, kind, recipientKey, 15, limit.recipient) &&
          await takeBucket(db, now, kind, `recipient-day:${recipientKey}`, 1_440, limit.recipientDay));
    await db.query(allowed ? "commit" : "rollback");
    return allowed;
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    db.release();
  }
}
