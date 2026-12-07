// The sign-in code table (better_auth.sign_in_code, created by `npm run auth-schema`). One row per requesting
// browser: asking again from the same browser replaces the code. Nothing here stores an email address, an IP
// address or a usable token: the browser is a keyed hash of its cookie, the code a keyed hash, the token sealed.
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { codeHash, intentHash, MAX_CODE_ATTEMPTS, openToken, sameHash, sealToken } from "./sign-in-code-core.ts";

export type CodeStore = { pool: Pick<Pool, "query">; secret: string };

export type StoredCode = { token: string; purpose: string };
export type CodeTry = ({ status: "ok" } & StoredCode) | { status: "wrong"; left: number } | { status: "dead" };

/** Remembers a freshly issued code. `purpose` is "sign-in" or the settings subject the link was made for. */
export async function storeCode(store: CodeStore, parts: { intent: string; token: string; purpose: string; code: string; ttlSeconds: number }) {
  const id = randomUUID();
  await store.pool.query(
    `with expired as (delete from sign_in_code where expires_at <= now())
     insert into sign_in_code (id, intent_hash, code_hash, token_enc, purpose, attempts, expires_at, created_at)
     values ($1, $2, $3, $4, $5, 0, now() + $6 * interval '1 second', now())
     on conflict (intent_hash) do update set id = excluded.id, code_hash = excluded.code_hash,
       token_enc = excluded.token_enc, purpose = excluded.purpose, attempts = 0,
       expires_at = excluded.expires_at, created_at = excluded.created_at`,
    [id, intentHash(store.secret, parts.intent), codeHash(store.secret, id, parts.code),
      sealToken(store.secret, id, parts.token), parts.purpose, parts.ttlSeconds],
  );
}

export async function forgetCode(store: CodeStore, intent: string) {
  await store.pool.query("delete from sign_in_code where intent_hash = $1", [intentHash(store.secret, intent)]);
}

/** Whether this browser asked for a code in the last `seconds` seconds. */
export async function askedRecently(store: CodeStore, intent: string, seconds: number) {
  const { rowCount } = await store.pool.query(
    "select 1 from sign_in_code where intent_hash = $1 and created_at > now() - $2 * interval '1 second' and expires_at > now()",
    [intentHash(store.secret, intent), seconds]);
  return rowCount === 1;
}

/**
 * One typed code against this browser's row. Every try on a live code is counted first (in one statement, so
 * parallel tries cannot share an attempt); the fifth wrong one deletes the row, which kills the link with it.
 * A right code is used once: the row is deleted and only the request that deleted it gets the token.
 */
export async function tryCode(store: CodeStore, intent: string, code: string): Promise<CodeTry> {
  const hash = intentHash(store.secret, intent);
  const { rows } = await store.pool.query<{ id: string; code_hash: string; token_enc: string; purpose: string; attempts: number }>(
    `update sign_in_code set attempts = attempts + 1
      where intent_hash = $1 and expires_at > now() and attempts < $2
      returning id, code_hash, token_enc, purpose, attempts`, [hash, MAX_CODE_ATTEMPTS]);
  const row = rows[0];
  if (!row) return { status: "dead" };
  if (!sameHash(codeHash(store.secret, row.id, code), row.code_hash)) {
    if (row.attempts >= MAX_CODE_ATTEMPTS) {
      await store.pool.query("delete from sign_in_code where id = $1", [row.id]);
      return { status: "dead" };
    }
    return { status: "wrong", left: MAX_CODE_ATTEMPTS - row.attempts };
  }
  const used = await store.pool.query("delete from sign_in_code where id = $1 returning id", [row.id]);
  const token = used.rowCount === 1 ? openToken(store.secret, row.id, row.token_enc) : null;
  return token ? { status: "ok", token, purpose: row.purpose } : { status: "dead" };
}

/**
 * The button link: it works only for the token this browser's live row holds, and only once. A link whose
 * code was replaced, used up or killed by wrong tries finds nothing.
 */
export async function takeLink(store: CodeStore, intent: string, token: string, purpose: string): Promise<boolean> {
  const hash = intentHash(store.secret, intent);
  const { rows } = await store.pool.query<{ id: string; token_enc: string; purpose: string }>(
    "select id, token_enc, purpose from sign_in_code where intent_hash = $1 and expires_at > now() and attempts < $2",
    [hash, MAX_CODE_ATTEMPTS]);
  const row = rows[0];
  if (!row || row.purpose !== purpose) return false;
  const stored = openToken(store.secret, row.id, row.token_enc);
  if (!stored || !sameHash(stored, token)) return false;
  const used = await store.pool.query("delete from sign_in_code where id = $1 returning id", [row.id]);
  return used.rowCount === 1;
}
