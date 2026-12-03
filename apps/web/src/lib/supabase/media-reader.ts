import "server-only";
import { createClient } from "@supabase/supabase-js";
import { readerGatewaySession } from "@/lib/better-auth/tokens";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";
import { createMediaReaderSession } from "./media-reader-session";

const privateFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: "no-store", redirect: "error" });

export const getPublishedMediaReader = createMediaReaderSession({
  issueVerifiedSession: readerGatewaySession,
  bindReader: (accessToken) => createClient(getPublicSupabaseUrl(), getPublicSupabaseKey(), {
    accessToken,
    global: { fetch: privateFetch },
  }).storage,
});
