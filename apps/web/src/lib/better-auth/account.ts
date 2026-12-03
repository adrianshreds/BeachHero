import "server-only";
import { Pool } from "pg";
import { betterAuthDatabaseUrl } from "../loopback-policy";
import { betterAuthRuntime, IDENTITY_REALM, requiredEnv } from "./config";

let locks: Pool | undefined;

export async function withActiveMailbox<T>(email: string, work: () => Promise<T>): Promise<T | null> {
  // Keep lock waiters separate from the SDK connections used inside the lock.
  locks ??= new Pool({
    connectionString: betterAuthDatabaseUrl(requiredEnv("BEACHHERO_AUTH_DB_URL")).href,
    max: 4,
    connectionTimeoutMillis: 5_000,
  });
  const db = await locks.connect();
  try {
    await db.query("begin");
    await db.query("set local lock_timeout = '4s'");
    await db.query("select beachhero_private.lock_auth_mailbox($1)", [email]);
    const { rows: [{ pending }] } = await db.query<{ pending: boolean }>(
      "select beachhero_private.mailbox_deletion_pending($1) as pending", [email],
    );
    return pending ? null : await work();
  } finally {
    await db.query("rollback").then(() => db.release(), () => db.release(true));
  }
}

export async function betterAccount(subject: string, allocate = false): Promise<string | null> {
  const { pool } = betterAuthRuntime();
  const sql = allocate
    ? "select beachhero_private.resolve_better_auth_account($1, $2) as id"
    : "select beachhero_private.account_for_better_auth($1, $2) as id";
  const { rows: [{ id }] } = await pool.query<{ id: string | null }>(sql, [IDENTITY_REALM, subject]);
  return id;
}

export async function linkNativeAccount(subject: string, nativeId: string) {
  const { pool } = betterAuthRuntime();
  const { rows: [{ linked }] } = await pool.query<{ linked: boolean }>(
    "select beachhero_private.link_verified_native_account($1, $2, $3) as linked",
    [IDENTITY_REALM, subject, nativeId],
  );
  return linked;
}
