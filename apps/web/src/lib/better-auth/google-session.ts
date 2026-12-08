import { AsyncLocalStorage } from "node:async_hooks";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";

// Called only after BeachHero has accepted a Google identity and resolved its active account.
export const googleSessionSubject = new AsyncLocalStorage<string>();

export const googleSessionPlugin = {
  id: "beachhero-google-session",
  endpoints: {
    googleSession: createAuthEndpoint({ method: "POST", metadata: { SERVER_ONLY: true } }, async (ctx) => {
      const subject = googleSessionSubject.getStore();
      if (!subject) return ctx.json(null, { status: 403 });
      const adapter = ctx.context.internalAdapter;
      const user = await adapter.findUserById(subject);
      if (!user?.emailVerified) return ctx.json(null, { status: 403 });
      const session = await adapter.createSession(user.id, false);
      if (!session) return ctx.json(null, { status: 503 });
      try {
        await setSessionCookie(ctx, { session, user }, false);
      } catch (error) {
        await adapter.deleteSession(session.token).catch(() => undefined);
        throw error;
      }
      return ctx.json({ ok: true });
    }),
  },
};
