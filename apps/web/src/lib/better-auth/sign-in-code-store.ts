// The sign-in code table (better_auth.sign_in_code, created by `npm run auth-schema`). One row per requesting
// browser: asking again from the same browser replaces the code. Nothing here stores an email address, an IP
// address or a usable token in the clear: the two browser keys and the code are keyed hashes, and the
// magic-link token and its address are sealed (see sign-in-code-core.ts).
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  codeHash, intentHash, linkHash, magicLinkIdentifier, MAX_CODE_ATTEMPTS, open, sameHash, seal, type Sealed,
} from "./sign-in-code-core.ts";

export type CodeStore = { pool: Pick<Pool, "query">; secret: string };
export type CodeTry = ({ status: "ok" } & Sealed) | { status: "failed" };
/**
 * A code or button that matched this browser's live row but is not used up yet. `spend` deletes the row and is true
 * for the one caller that deleted it: the sign-in calls it only once the mailbox lock is held, so a lock that is
 * busy for a moment leaves the code and its button working (see redeemSignIn).
 */
export type Matched = Sealed & { spend: () => Promise<boolean> };
/** `uncount` gives back the try that found the right code, when a passing fault stopped it before `spend`. */
export type CodeMatch = ({ status: "ok" } & Matched & { uncount: () => Promise<void> }) | { status: "failed" };

type Row = { id: string; code_hash: string; sealed: string; purpose: string; attempts: number; expires_ms: string };
const bind = (row: Row) => ({ id: row.id, purpose: row.purpose, expiresMs: Number(row.expires_ms) });

/**
 * Remembers a freshly issued code, BEFORE the email is sent, replacing any earlier one from this browser.
 * `cookieKey` is the random value of the code cookie, `linkIntent` the value of the cookie the emailed button is
 * bound to. Expired rows are purged here.
 *
 * Returns an undo for when the email does not go. The earlier code, if it was still live, comes back, so a failed
 * resend leaves the code and button of the email already received working; with no earlier code the new row is
 * removed. The earlier row is read and replaced in ONE statement that locks it, so no wrong try can land between
 * the two and be lost; a try made against the new code before the undo is added to the restored count.
 */
export async function storeCode(store: CodeStore, parts: {
  cookieKey: string; linkIntent: string; purpose: string; code: string; token: string; email: string; ttlSeconds: number;
  /** The validated destination of this request (sealed with the token; see Sealed). */
  next?: string;
}): Promise<() => Promise<void>> {
  const id = randomUUID();
  const intent = intentHash(store.secret, parts.cookieKey);
  const expiresMs = Math.floor(Date.now() + parts.ttlSeconds * 1000);
  const { rows: [earlier] } = await store.pool.query<Record<string, unknown>>(
    `with earlier as (
       select id, link_hash, code_hash, sealed, purpose, attempts, expires_at, created_at from sign_in_code
        where intent_hash = $2 and expires_at > now() for update),
     expired as (delete from sign_in_code where expires_at <= now()),
     stored as (
       insert into sign_in_code (id, intent_hash, link_hash, code_hash, sealed, purpose, attempts, expires_at, created_at)
       values ($1, $2, $3, $4, $5, $6, 0, to_timestamp($7::bigint / 1000.0), now())
       on conflict (intent_hash) do update set id = excluded.id, link_hash = excluded.link_hash, code_hash = excluded.code_hash,
         sealed = excluded.sealed, purpose = excluded.purpose, attempts = 0, expires_at = excluded.expires_at,
         created_at = excluded.created_at
       returning id)
     select earlier.id, earlier.link_hash, earlier.code_hash, earlier.sealed, earlier.purpose, earlier.attempts,
       earlier.expires_at, earlier.created_at from earlier, stored`,
    [id, intent, linkHash(store.secret, parts.linkIntent),
      codeHash(store.secret, id, parts.purpose, parts.code),
      seal(store.secret, { id, purpose: parts.purpose, expiresMs }, { token: parts.token, email: parts.email, ...(parts.next ? { next: parts.next } : {}) }),
      parts.purpose, expiresMs],
  );
  return async () => {
    if (!earlier) {
      await store.pool.query("delete from sign_in_code where intent_hash = $1 and id = $2", [intent, id]);
      return;
    }
    // Only if the row is still the one just written (nothing has replaced or used it since). Tries already made
    // against it count toward the restored code too.
    await store.pool.query(
      `update sign_in_code set id = $3, link_hash = $4, code_hash = $5, sealed = $6, purpose = $7, attempts = $8 + attempts,
         expires_at = $9, created_at = $10
       where intent_hash = $1 and id = $2`,
      [intent, id, earlier.id, earlier.link_hash, earlier.code_hash, earlier.sealed, earlier.purpose, earlier.attempts,
        earlier.expires_at, earlier.created_at]);
  };
}

export async function forgetCode(store: CodeStore, cookieKey: string) {
  await store.pool.query("delete from sign_in_code where intent_hash = $1", [intentHash(store.secret, cookieKey)]);
}

/** Ends a code and the magic link behind it: the row, and Better Auth's own pending verification. */
async function kill(store: CodeStore, row: Row) {
  await store.pool.query("delete from sign_in_code where id = $1", [row.id]);
  const sealed = open(store.secret, bind(row), row.sealed);
  if (sealed) await store.pool.query("delete from verification where identifier = $1", [magicLinkIdentifier(sealed.token)]);
}

// (Every statement below is constant text: the column list is spelled out each time, never spliced in.)
const DUMMY = codeHash("dummy", "00000000-0000-0000-0000-000000000000", "sign-in", "AAAAAAAA");

/** The address this browser's live code was sent to, for this purpose, or null (no row, used up, expired). */
export async function liveEmail(store: CodeStore, cookieKey: string, purpose: string): Promise<string | null> {
  const { rows } = await store.pool.query<Row>(
    `select id, code_hash, sealed, purpose, attempts, floor(extract(epoch from expires_at) * 1000)::bigint::text as expires_ms from sign_in_code where intent_hash = $1 and expires_at > now() and attempts < $2 and purpose = $3`,
    [intentHash(store.secret, cookieKey), MAX_CODE_ATTEMPTS, purpose]);
  return rows[0] ? open(store.secret, bind(rows[0]), rows[0].sealed)?.email ?? null : null;
}

/** Whether this browser holds a live code that was sent to this address (for the resend allowance). */
export async function liveFor(store: CodeStore, cookieKey: string, email: string, purpose: string): Promise<boolean> {
  return await liveEmail(store, cookieKey, purpose) === email;
}

/** Deletes the row: true only for the one caller that deleted it, and only while the code is still in time. */
const spendRow = (store: CodeStore, row: Row) => async () =>
  (await store.pool.query("delete from sign_in_code where id = $1 and expires_at > now() returning id", [row.id])).rowCount === 1;

/**
 * One typed code against this browser's row, for one purpose. The try is counted FIRST, in the one statement
 * that finds the row, so parallel tries cannot share an attempt; the fifth miss ends the code and its link. A
 * right code is not used up here: `spend` does that (once, for one caller). Every way to fail looks the same
 * ("failed"), including having no row, which still does one comparison's work.
 */
export async function matchCode(store: CodeStore, cookieKey: string, code: string, purpose: string): Promise<CodeMatch> {
  const { rows } = await store.pool.query<Row>(
    `update sign_in_code set attempts = attempts + 1
      where intent_hash = $1 and expires_at > now() and attempts < $2
      returning id, code_hash, sealed, purpose, attempts, floor(extract(epoch from expires_at) * 1000)::bigint::text as expires_ms`, [intentHash(store.secret, cookieKey), MAX_CODE_ATTEMPTS]);
  const row = rows[0];
  if (!row) {
    sameHash(codeHash(store.secret, "00000000-0000-0000-0000-000000000000", purpose, code), DUMMY);
    return { status: "failed" };
  }
  if (!sameHash(codeHash(store.secret, row.id, purpose, code), row.code_hash)) {
    if (row.attempts >= MAX_CODE_ATTEMPTS) await kill(store, row);
    return { status: "failed" };
  }
  const sealed = open(store.secret, bind(row), row.sealed);
  if (!sealed) return { status: "failed" };
  return {
    status: "ok", ...sealed, spend: spendRow(store, row),
    // Only the right code reaches this, and only for the row it counted against (a resend's row has another id).
    uncount: async () => {
      await store.pool.query("update sign_in_code set attempts = attempts - 1 where id = $1 and attempts > 0", [row.id]);
    },
  };
}

/** A typed code checked and used up in one step, for callers that need no lock in between. */
export async function tryCode(store: CodeStore, cookieKey: string, code: string, purpose: string): Promise<CodeTry> {
  const matched = await matchCode(store, cookieKey, code, purpose);
  if (matched.status !== "ok") return matched;
  const { token, email, next } = matched;
  return await matched.spend() ? { status: "ok", token, email, ...(next === undefined ? {} : { next }) } : { status: "failed" };
}

/**
 * The emailed button. It matches only the token this browser's live row holds, for the purpose it was made for;
 * `spend` spends it once. A link whose code was replaced, used up or killed by wrong tries finds nothing.
 */
export async function matchLink(store: CodeStore, linkIntent: string, token: string, purpose: string): Promise<Matched | null> {
  const { rows } = await store.pool.query<Row>(
    `select id, code_hash, sealed, purpose, attempts, floor(extract(epoch from expires_at) * 1000)::bigint::text as expires_ms from sign_in_code where link_hash = $1 and expires_at > now() and attempts < $2 and purpose = $3`,
    [linkHash(store.secret, linkIntent), MAX_CODE_ATTEMPTS, purpose]);
  const row = rows[0];
  const sealed = row ? open(store.secret, bind(row), row.sealed) : null;
  if (!row || !sealed || !sameHash(sealed.token, token)) return null;
  return { ...sealed, spend: spendRow(store, row) };
}

/** The emailed button matched and used up in one step, for callers that need no lock in between. */
export async function takeLink(store: CodeStore, linkIntent: string, token: string, purpose: string): Promise<Sealed | null> {
  const matched = await matchLink(store, linkIntent, token, purpose);
  if (!matched) return null;
  const { spend, ...sealed } = matched;
  return await spend() ? sealed : null;
}
