import "server-only";
import { createClient } from "@supabase/supabase-js";
import { pinnedFetch } from "../loopback-policy";
import { readerGatewaySession } from "@/lib/better-auth/tokens";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";
import { createMediaReaderSession } from "./media-reader-session";

export const getPublishedMediaReader = createMediaReaderSession({
  issueVerifiedSession: readerGatewaySession,
  bindReader: (accessToken) => {
    const origin = getPublicSupabaseUrl();
    return createClient(origin, getPublicSupabaseKey(), {
      accessToken, global: { fetch: pinnedFetch(origin) },
    }).storage;
  },
});
