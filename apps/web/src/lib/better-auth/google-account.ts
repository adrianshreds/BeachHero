import "server-only";
import type { PoolClient } from "pg";
import { betterAccount, prepareEmailSignIn, withActiveMailbox } from "./account";
import { betterAuthRuntime } from "./config";
import type { GoogleIdentity } from "./google-intent";
import { googleSessionSubject } from "./google-session";

const PROVIDER = "google";

function accountKey(identity: GoogleIdentity) {
  return { providerId: PROVIDER, accountId: identity.subject };
}

// Take this after the mailbox lock (also used by account deletion). A subject can only
// gain one binding even if simultaneous attempts arrive with different email addresses.
async function lockGoogleSubject(db: PoolClient, subject: string) {
  await db.query("select pg_advisory_xact_lock(hashtextextended('beachhero/google/' || $1, 0))", [subject]);
}

/** The caller has just proved the mailbox by email and still holds its active-mailbox lock. */
export async function linkGoogleAfterEmail(db: PoolClient, identity: GoogleIdentity, userId: string) {
  const adapter = (await betterAuthRuntime().auth.$context).internalAdapter;
  await lockGoogleSubject(db, identity.subject);
  const existing = await adapter.findAccountOwnerByKey(accountKey(identity));
  if (existing) return existing.kind === "owned" && existing.user.id === userId;
  if ((await adapter.findAccounts(userId)).some((account) => account.providerId === PROVIDER)) return false;
  return Boolean(await adapter.linkAccount({ ...accountKey(identity), userId }));
}

export async function signInWithGoogle(identity: GoogleIdentity, authoritative: boolean, headers: Headers) {
  const { auth } = betterAuthRuntime();
  const adapter = (await auth.$context).internalAdapter;
  return withActiveMailbox(identity.email, async (db) => {
    await lockGoogleSubject(db, identity.subject);
    const existing = await adapter.findAccountOwnerByKey(accountKey(identity));
    if (existing?.kind === "orphaned") return null;
    let user = existing?.user;
    if (user) {
      if (!user.emailVerified || user.email !== identity.email || !await betterAccount(user.id)) return null;
    } else {
      if (!authoritative) return "verify-email";
      const mailbox = await adapter.findUserByEmail(identity.email, { includeAccounts: true });
      if (mailbox?.accounts.some((account) => account.providerId === PROVIDER)) return null;
      if (mailbox && !mailbox.user.emailVerified) return "verify-email";

      user = mailbox?.user ?? await adapter.createUser({
        email: identity.email, emailVerified: true, name: identity.email.split("@")[0],
      }, { method: "oauth", oauth: { providerId: PROVIDER } });
      if (await prepareEmailSignIn(user.id) !== "ready") return null;
      if (!await adapter.linkAccount({ ...accountKey(identity), userId: user.id })) return null;
    }
    // Use the existing session format and expiry without minting an email-only Settings grant.
    const session = await googleSessionSubject.run(user.id, () => auth.api.googleSession({ headers, asResponse: true }));
    return session.ok ? session.headers.getSetCookie() : null;
  });
}
