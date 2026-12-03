import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";
import { createMediaReaderSession } from "./media-reader-session";

const privateFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: "no-store", redirect: "error" });

export const getPublishedMediaReader = createMediaReaderSession({
  issueVerifiedSession: async () => {
    const email = process.env.SUPABASE_MEDIA_READER_EMAIL;
    const password = process.env.SUPABASE_MEDIA_READER_PASSWORD;
    if (!email || !password) return null;

    const issuer = createClient(getPublicSupabaseUrl(), getPublicSupabaseKey(), {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: privateFetch },
    });
    const signedIn = await issuer.auth.signInWithPassword({ email, password });
    const token = signedIn.data.session?.access_token;
    if (signedIn.error || !token) return null;

    const verified = await issuer.auth.getClaims(token);
    if (verified.error || !verified.data?.claims) return null;
    return { token, claims: verified.data.claims };
  },
  // Supplying accessToken disables the SDK's Auth session management. Storage
  // can send only the verified token provided by this reader's callback.
  bindReader: (accessToken) => createClient(getPublicSupabaseUrl(), getPublicSupabaseKey(), {
    accessToken,
    global: { fetch: privateFetch },
  }).storage,
});
