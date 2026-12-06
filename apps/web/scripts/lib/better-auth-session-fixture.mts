import assert from "node:assert/strict";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import type { createFixtureSql } from "./lifecycle-fixture-sql.mts";

// Give synthetic actors a real Better Auth session for app tests whose focus
// is outside email delivery.
export async function createBetterAuthSessionFixture(
  appUrl: string,
  fixtureSql: ReturnType<typeof createFixtureSql>,
) {
  const { buildConfig, identityOrigin, IDENTITY_REALM } = await import("../../src/lib/better-auth/config.ts");
  assert.equal(appUrl, identityOrigin());
  const { auth, pool } = buildConfig();
  const fixture = betterAuth({ ...auth.options, plugins: [...auth.options.plugins, testUtils()] });
  const { test } = await fixture.$context;
  type Session = { subject: string; cookie: string; cookies: Awaited<ReturnType<typeof test.login>>["cookies"] };
  const sessions = new Map<string, Session>();

  async function sessionFor(accountId: string, email: string) {
    assert.match(email, /@example\.test$/);
    const prior = sessions.get(accountId);
    if (prior) return prior;
    const user = await test.saveUser(test.createUser({ email, emailVerified: true }));
    fixtureSql(`insert into beachhero_private.better_auth_identities (issuer, subject, account_id)
      values (:'issuer', :'subject', :'id');`, { issuer: IDENTITY_REALM, subject: user.id, id: accountId });
    const { headers, cookies } = await test.login({ userId: user.id });
    const cookie = headers.get("cookie");
    assert.ok(cookie && cookies.length, "Better Auth did not generate the fixture session cookie");
    const session = { subject: user.id, cookie, cookies };
    sessions.set(accountId, session);
    return session;
  }

  return {
    async cookie(accountId: string, email: string) {
      return (await sessionFor(accountId, email)).cookie;
    },
    async browserCookies(accountId: string, email: string) {
      return (await sessionFor(accountId, email)).cookies;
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
