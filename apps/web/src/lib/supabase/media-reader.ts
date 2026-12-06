import "server-only";
import { createClient } from "@supabase/supabase-js";
import { pinnedFetch } from "../loopback-policy";
import { readerGatewaySession } from "@/lib/better-auth/tokens";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";
import { createMediaReaderSession } from "./media-reader-session";

/** The server-only reader: a database client and the token it reads Storage with. */
export const getPublishedMediaReader = createMediaReaderSession({
  issueVerifiedSession: readerGatewaySession,
  bindReader: (token) => {
    const origin = getPublicSupabaseUrl();
    const apiKey = getPublicSupabaseKey();
    return {
      origin, apiKey, token,
      client: createClient(origin, apiKey, { accessToken: token, global: { fetch: pinnedFetch(origin) } }),
    };
  },
});
