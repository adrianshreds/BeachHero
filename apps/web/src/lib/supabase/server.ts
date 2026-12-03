import "server-only";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { currentAccount } from "@/lib/better-auth/viewer";
import { photographerGatewayToken } from "@/lib/better-auth/tokens";
import { pinnedFetch } from "../loopback-policy";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";

export const createClient = cache(async () => {
  const account = await currentAccount();
  const token = account ? await photographerGatewayToken(account.id) : null;
  const origin = getPublicSupabaseUrl();
  return createSupabaseClient(origin, getPublicSupabaseKey(), {
    accessToken: async () => token,
    global: { fetch: pinnedFetch(origin) },
  });
});
