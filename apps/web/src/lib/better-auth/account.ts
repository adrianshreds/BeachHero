import "server-only";
import { Pool, type PoolClient } from "pg";
import { identityDatabaseOptions } from "../runtime-policy";
import { betterAuthRuntime, IDENTITY_REALM, requiredEnv } from "./config";

let locks: Pool | undefined;

export async function withActiveMailbox<T>(email: string, work: (db: PoolClient) => Promise<T>): Promise<T | null> {
  // Keep lock waiters separate from the SDK connections used inside the lock.
  locks ??= new Pool({
    ...identityDatabaseOptions(requiredEnv("BEACHHERO_AUTH_DB_URL")),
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
    return pending ? null : await work(db);
  } finally {
    await db.query("rollback").then(() => db.release(), () => db.release(true));
  }
}

export async function betterAccount(subject: string): Promise<string | null> {
  const { pool } = betterAuthRuntime();
  const { rows: [{ id }] } = await pool.query<{ id: string | null }>(
    "select beachhero_private.active_better_auth_account($1, $2) as id", [IDENTITY_REALM, subject],
  );
  return id;
}

export async function prepareEmailSignIn(subject: string) {
  const { pool } = betterAuthRuntime();
  const { rows: [{ state }] } = await pool.query<{ state: "prove" | "ready" | "blocked" }>(
    "select beachhero_private.prepare_better_auth_sign_in($1, $2) as state", [IDENTITY_REALM, subject],
  );
  return state;
}

export async function linkNativeAccount(subject: string, nativeId: string) {
  const { pool } = betterAuthRuntime();
  const { rows: [{ linked }] } = await pool.query<{ linked: boolean }>(
    "select beachhero_private.complete_better_auth_link($1, $2, $3) as linked",
    [IDENTITY_REALM, subject, nativeId],
  );
  return linked;
}
