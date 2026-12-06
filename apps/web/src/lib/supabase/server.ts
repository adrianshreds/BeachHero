import "server-only";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { currentAccount } from "@/lib/better-auth/viewer";
import { photographerGatewayToken } from "@/lib/better-auth/tokens";
import { pinnedFetch } from "../loopback-policy";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";

/** The signed-in visitor's own gateway token; null for guests. */
export const getViewerAccessToken = cache(async () => {
  const account = await currentAccount();
  return account ? await photographerGatewayToken(account.id) : null;
});

export const createClient = cache(async () => {
  const token = await getViewerAccessToken();
  const origin = getPublicSupabaseUrl();
  return createSupabaseClient(origin, getPublicSupabaseKey(), {
    accessToken: async () => token,
    global: { fetch: pinnedFetch(origin) },
  });
});
