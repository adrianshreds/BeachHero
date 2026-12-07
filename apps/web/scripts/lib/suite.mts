// Per-test setup for the app-level suites: a disposable stack, the real app, and synthetic accounts
// that carry both a database actor and a real Better Auth session cookie.
import type { TestContext } from "node:test";
import { startApp, startStack } from "./stack.mts";

export async function openSuite(t?: TestContext) {
  const stack = await startStack();
  const app = await startApp(stack);
  const accounts = new Map<string, { id: string; email: string; cookie: string }>();
  const closers: (() => Promise<unknown> | unknown)[] = [];
  const close = async () => {
    for (const closer of closers.reverse()) await Promise.resolve(closer()).catch(() => undefined);
    await app.stop();
    await stack.stop();
  };
  t?.after(close);
  return {
    close, stack, app: app.origin, beforeStop: (close: () => Promise<unknown> | unknown) => { closers.push(close); }, appLog: app.logTail,
    fixtureSql: stack.sql,
    guest: stack.client.anon(),
    admin: stack.client.admin(),
    /** Sessions keyed by account id, so older call sites can say sessions.cookie(id, email). */
    sessions: {
      cookie: async (id: string, _email?: string) => accounts.get(id)!.cookie,
    },
    async account(label: string, options?: { moderator?: boolean }) {
      const made = await stack.signIn(label, options);
      accounts.set(made.id, made);
      return { id: made.id, email: made.email, subject: made.subject, cookie: made.cookie, client: stack.client.account(made.id) };
    },
  };
}
