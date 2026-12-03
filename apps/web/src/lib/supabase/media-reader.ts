import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";

const ROLE = "beachhero_media_reader";
const REFRESH_BEFORE_MS = 30_000;
const FAILED_SIGN_IN_DELAY_MS = 5_000;
let cached: { client: SupabaseClient; expiresAt: number } | undefined;
let signingIn: Promise<SupabaseClient | null> | undefined;
let retryAfter = 0;

async function signInReader(): Promise<SupabaseClient | null> {
  const email = process.env.SUPABASE_MEDIA_READER_EMAIL;
  const password = process.env.SUPABASE_MEDIA_READER_PASSWORD;
  if (!email || !password) return null;

  const client = createClient(getPublicSupabaseUrl(), getPublicSupabaseKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store", redirect: "error" }),
    },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || data.user?.role !== ROLE || !data.session?.expires_at) return null;

  const { data: token } = await client.auth.getClaims(data.session.access_token);
  if (token?.claims.role !== ROLE) return null;

  cached = { client, expiresAt: data.session.expires_at * 1000 };
  return client;
}

export async function getPublishedMediaReader(): Promise<SupabaseClient | null> {
  if (cached && cached.expiresAt - REFRESH_BEFORE_MS > Date.now()) return cached.client;
  if (retryAfter > Date.now()) return null;
  signingIn ??= signInReader().catch(() => null).then((client) => {
    if (!client) retryAfter = Date.now() + FAILED_SIGN_IN_DELAY_MS;
    return client;
  }).finally(() => { signingIn = undefined; });
  return signingIn;
}
