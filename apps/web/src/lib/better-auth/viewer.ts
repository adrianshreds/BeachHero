import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { betterAuthRuntime, identityOrigin } from "./config";

export const authSession = cache(async () => {
  const { auth } = betterAuthRuntime();
  return auth.api.getSession({ headers: await headers(), query: { disableCookieCache: true } });
});

export const currentAccount = cache(async () => {
  const session = await authSession();
  if (!session?.user.emailVerified) return null;

  const { pool } = betterAuthRuntime();
  const { rows: [{ id }] } = await pool.query<{ id: string }>(
    "select beachhero_private.resolve_better_auth_account($1, $2) as id", [identityOrigin(), session.user.id],
  );
  return { id };
});
