import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { betterAuthRuntime } from "./config";
import { betterAccount } from "./account";

export const authSession = cache(async () => {
  const requestHeaders = await headers();
  const { auth } = betterAuthRuntime();
  return auth.api.getSession({ headers: requestHeaders, query: { disableCookieCache: true } });
});

export const currentAccount = cache(async () => {
  const session = await authSession();
  if (!session?.user.emailVerified) return null;

  const id = await betterAccount(session.user.id);
  return id ? { id } : null;
});
