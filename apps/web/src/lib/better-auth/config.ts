import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, timingSafeEqual } from "node:crypto";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins";
import { Pool } from "pg";
import { authReturnPath } from "../auth-links.ts";
import { parseLocale } from "../i18n/locale.ts";
import { environmentOrigin, identityDatabaseOptions, validateHostedConfig } from "../runtime-policy.ts";
import { renderLoginEmail } from "../email/login-email.ts";
import { classifyMailFailure, createMailer, logMailFailure, mayReceive, parseMailConfig, senderFor } from "./mail.ts";
import { CODE_TTL_SECONDS, generateCode } from "./sign-in-code-core.ts";
import { storeCode } from "./sign-in-code-store.ts";

export { isPreviewMailbox } from "./mail.ts";

export const IDENTITY_REALM = "urn:beachhero:identity:better-auth:primary";
export const settingsGrantSeconds = 300;

export function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export function identityOrigin() {
  return environmentOrigin(requiredEnv("APP_ORIGIN"), "APP_ORIGIN");
}

export function proofSignature(purpose: string, ...parts: string[]) {
  return createHmac("sha256", requiredEnv("BETTER_AUTH_SECRET"))
    .update(JSON.stringify([purpose, ...parts])).digest("base64url");
}

export function validSignature(actual: string, expected: string) {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

const resetDelivery = new AsyncLocalStorage<{ email: string; token?: string }>();

/**
 * `schemaOnly` is for the operator script that creates the sign-in tables (`npm run auth-schema`):
 * it needs the identity database, the origin and the secret, and nothing about mail, media or
 * the ingress key. The tables it creates come from this same configuration, so they cannot drift.
 */
export function buildConfig({ schemaOnly = false }: { schemaOnly?: boolean } = {}) {
  if (!schemaOnly) validateHostedConfig();
  const origin = identityOrigin();
  const database = identityDatabaseOptions(requiredEnv("BEACHHERO_AUTH_DB_URL"));
  const pool = new Pool({ ...database, options: "-c search_path=better_auth", max: schemaOnly ? 1 : 6, connectionTimeoutMillis: 5_000 });
  const mailConfig = schemaOnly ? { mode: "fixture" as const, port: 1025 } : parseMailConfig(process.env);
  const mail = createMailer(mailConfig);

  const auth = betterAuth({
    appName: "BeachHero",
    baseURL: origin,
    secret: requiredEnv("BETTER_AUTH_SECRET"),
    database: pool,
    disabledPaths: ["/token", "/jwks", "/.well-known/openid-configuration", "/sign-up/email", "/change-password", "/request-password-reset",
      "/reset-password", "/reset-password/:token", "/set-password"],
    // Sessions do not keep the visitor's IP address (rate limits use the proxy's client address and
    // keep only a keyed hash of it, with a counter, for one day: see throttle.ts and auth-budget.ts). The browser's
    // user-agent text is still stored with the session, and /privacy says so.
    advanced: { cookiePrefix: "bh-lifecycle", ipAddress: { disableIpTracking: true } },
    telemetry: { enabled: false },
    logger: { disabled: true },
    session: { freshAge: settingsGrantSeconds, cookieCache: { enabled: false } },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }) {
        const delivery = resetDelivery.getStore();
        if (!delivery || delivery.email !== user.email) throw new Error("Private password reset only");
        delivery.token = token;
      },
    },
    plugins: [
      magicLink({
        // The link and the code are one thing with one lifetime: the code is stored beside the link's own
        // token (sign-in-code-store.ts), so neither can outlive the other.
        expiresIn: CODE_TTL_SECONDS,
        storeToken: "hashed",
        async sendMagicLink({ email, token, metadata }) {
          if (!mayReceive(mailConfig, email)) {
            logMailFailure("not-allowed");
            throw new Error("Recipient is not approved");
          }
          if (typeof metadata?.browser !== "string" || typeof metadata.cookieKey !== "string") throw new Error("Missing browser intent");

          const purpose = typeof metadata.settingsSubject === "string" ? metadata.settingsSubject : "sign-in";
          const link = new URL("/auth/callback", origin);
          link.searchParams.set("token", token);
          link.searchParams.set("browser", proofSignature("browser-link", metadata.browser, token, purpose));
          if (typeof metadata.settingsSubject === "string") {
            link.searchParams.set("settings", metadata.settingsSubject);
            link.searchParams.set("proof", proofSignature("settings-link", metadata.settingsSubject, token));
          }

          // The code is stored BEFORE the email goes, so it can never be mailed without being checkable,
          // and it is taken back if the email fails (an earlier live code from this browser comes back).
          const store = { pool, secret: requiredEnv("BETTER_AUTH_SECRET") };
          const code = generateCode();
          // The destination validated for this request goes into the row with the token, so the button lands there
          // even if a later request from this browser (another tab) asks for somewhere else. It passes the same rule
          // as at every other step (authReturnPath), so whatever the request accepted is sealed whole.
          const next = typeof metadata.next === "string" ? authReturnPath(metadata.next) : undefined;
          const takeBack = await storeCode(store, {
            cookieKey: metadata.cookieKey, linkIntent: metadata.browser, purpose, code, token, email, ttlSeconds: CODE_TTL_SECONDS, next,
          });
          const message = renderLoginEmail({
            link: link.href, code, locale: parseLocale(metadata.locale), ttlMinutes: CODE_TTL_SECONDS / 60,
          });
          try {
            // The logo goes inside the message as an inline image (cid:), so no mail app has to fetch it.
            await mail.sendMail({
              from: senderFor(mailConfig), to: email, subject: message.subject, text: message.text, html: message.html,
              attachments: message.attachments,
            });
          } catch (error) {
            // The visitor sees the same notice either way. The operator sees a category.
            await takeBack().catch(() => undefined);
            logMailFailure(classifyMailFailure(error));
            throw new Error("Sign-in email was not sent");
          }
        },
      }),
      nextCookies(),
    ],
  });
  return { auth, pool, mailConfig };
}

let instance: ReturnType<typeof buildConfig> | undefined;

export function betterAuthRuntime() {
  return instance ??= buildConfig();
}

export async function replacePassword(email: string, newPassword: string) {
  const { auth } = betterAuthRuntime();
  const delivery: { email: string; token?: string } = { email };
  await resetDelivery.run(delivery, () => auth.api.requestPasswordReset({ body: { email } }));
  if (!delivery.token) throw new Error("No private reset grant was issued");
  await auth.api.resetPassword({ body: { token: delivery.token, newPassword } });
}
