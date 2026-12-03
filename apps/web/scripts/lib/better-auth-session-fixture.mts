import assert from "node:assert/strict";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import type { createFixtureSql } from "./lifecycle-fixture-sql.mts";

// The lifecycle suite exercises native Supabase actors directly for existing
// RLS coverage. Only its app HTTP checks need a separate Better Auth session.
export async function createBetterAuthSessionFixture(
  appUrl: string,
  fixtureSql: ReturnType<typeof createFixtureSql>,
) {
  const { buildConfig, identityOrigin, IDENTITY_REALM } = await import("../../src/lib/better-auth/config.ts");
  assert.equal(appUrl, identityOrigin());
  const { auth, pool } = buildConfig();
  const fixture = betterAuth({ ...auth.options, plugins: [...auth.options.plugins, testUtils()] });
  const { test } = await fixture.$context;
  const sessions = new Map<string, { subject: string; cookie: string }>();

  return {
    async cookie(accountId: string, email: string) {
      assert.match(email, /@example\.test$/);
      const prior = sessions.get(accountId);
      if (prior) return prior.cookie;
      const user = await test.saveUser(test.createUser({ email, emailVerified: true }));
      fixtureSql(`insert into beachhero_private.better_auth_identities (issuer, subject, account_id)
        values (:'issuer', :'subject', :'id');`, { issuer: IDENTITY_REALM, subject: user.id, id: accountId });
      const { headers } = await test.login({ userId: user.id });
      const cookie = headers.get("cookie");
      assert.ok(cookie, "Better Auth did not generate the fixture session cookie");
      sessions.set(accountId, { subject: user.id, cookie });
      return cookie;
    },
    async close() {
      try {
        for (const { subject } of sessions.values()) {
          fixtureSql("delete from beachhero_private.better_auth_identities where issuer = :'issuer' and subject = :'subject';",
            { issuer: IDENTITY_REALM, subject });
          await test.deleteUser(subject);
        }
      } finally {
        await pool.end();
      }
    },
  };
}
