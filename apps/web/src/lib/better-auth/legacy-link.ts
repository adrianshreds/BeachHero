import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "../supabase/env";
import { betterAuthRuntime, proofSignature } from "./config";
import { supabaseFetch } from "../supabase/fetch";

export const LEGACY_PATH = "/auth/link-existing";
export const LEGACY_CALLBACK = `${LEGACY_PATH}/callback`;
export const LEGACY_INTENT_COOKIE = "bh-link-existing";
export const LEGACY_RETURN_COOKIE = "bh-link-existing-return";
const STORAGE_KEY = "bh-legacy-link";
const VERIFIER_KEY = `${STORAGE_KEY}-code-verifier`;

export function nativeLinkClient(verifier?: string) {
  const origin = getPublicSupabaseUrl();
  const storage = new Map<string, string>();
  if (verifier) storage.set(VERIFIER_KEY, verifier);
  const client = createClient(origin, getPublicSupabaseKey(), {
    auth: { flowType: "pkce", detectSessionInUrl: false, autoRefreshToken: false,
      storageKey: STORAGE_KEY,
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => { storage.set(key, value); },
        removeItem: (key) => { storage.delete(key); },
      } },
    global: { fetch: supabaseFetch(origin) },
  });
  return { client, verifier: () => storage.get(VERIFIER_KEY) };
}

export async function saveNativeChallenge(subject: string, token: string, verifier: string) {
  const { pool } = betterAuthRuntime();
  const id = proofSignature("legacy-pkce", subject, token);
  await pool.query(`with expired as (delete from legacy_link_challenge where expires_at <= now() and id <> $1)
    insert into legacy_link_challenge (id, user_id, verifier, expires_at) values ($1, $2, $3, now() + interval '10 minutes')
    on conflict (id) do update set verifier = excluded.verifier, expires_at = excluded.expires_at`,
    [id, subject, verifier]);
}

export async function consumeNativeChallenge(subject: string, token: string) {
  const { pool } = betterAuthRuntime();
  const id = proofSignature("legacy-pkce", subject, token);
  const { rows } = await pool.query<{ verifier: string }>(
    "delete from legacy_link_challenge where id = $1 and expires_at > now() returning verifier", [id],
  );
  return rows[0]?.verifier;
}
