import "server-only";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { currentAccount } from "@/lib/better-auth/viewer";
import { photographerGatewayToken } from "@/lib/better-auth/tokens";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";

export const createClient = cache(async () => {
  const account = await currentAccount();
  const token = account ? await photographerGatewayToken(account.id) : null;
  return createSupabaseClient(getPublicSupabaseUrl(), getPublicSupabaseKey(), {
    accessToken: async () => token,
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store", redirect: "error" }) },
  });
});
