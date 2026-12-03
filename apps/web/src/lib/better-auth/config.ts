import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, timingSafeEqual } from "node:crypto";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { jwt, magicLink } from "better-auth/plugins";
import { createTransport } from "nodemailer";
import { Pool } from "pg";

export const DATA_SCOPE = "beachhero:data";
export const READER_SCOPE = "beachhero:published";
export const READER_ROLE = "beachhero_media_reader";
const LINK_SECONDS = 600;
export const settingsGrantSeconds = 300;

export function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export function identityOrigin() {
  const url = new URL(requiredEnv("APP_ORIGIN"));
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.href !== `${url.origin}/`) {
    throw new Error("This Better Auth prototype requires an explicit IPv4 loopback origin");
  }
  return url.origin;
}

export function dataAudience() {
  return "https://beachhero-preview.invalid/supabase";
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

export function buildConfig(provisionReader = false) {
  const origin = identityOrigin();
  const dbUrl = new URL(requiredEnv("BEACHHERO_AUTH_DB_URL"));
  if (dbUrl.protocol !== "postgresql:" || dbUrl.hostname !== "127.0.0.1" ||
      dbUrl.username !== "bh_better_auth_app" || !dbUrl.port || dbUrl.search || dbUrl.hash) {
    throw new Error("Use the isolated Better Auth database role on the loopback preview");
  }
  const pool = new Pool({ connectionString: dbUrl.href, options: "-c search_path=better_auth", max: 6 });
  const smtpPort = Number(requiredEnv("BEACHHERO_TEST_SMTP_PORT"));
  if (!Number.isInteger(smtpPort) || smtpPort < 1024 || smtpPort > 65535) throw new Error("Invalid SMTP port");
  const mail = createTransport({ host: "127.0.0.1", port: smtpPort, secure: false, ignoreTLS: true });

  const auth = betterAuth({
    appName: "BeachHero",
    baseURL: origin,
    secret: requiredEnv("BETTER_AUTH_SECRET"),
    database: pool,
    disabledPaths: ["/token", "/sign-up/email", "/change-password", "/request-password-reset",
      "/reset-password", "/reset-password/:token"],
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
        expiresIn: LINK_SECONDS,
        storeToken: "hashed",
        async sendMagicLink({ email, token, metadata }) {
          if (!/^[a-z0-9._+-]+@example\.test$/i.test(email)) throw new Error("Synthetic addresses only");

          const link = new URL("/auth/callback", origin);
          if (typeof metadata?.browser !== "string") throw new Error("Missing browser intent");
          link.searchParams.set("token", token);
          link.searchParams.set("browser", proofSignature("browser-link", metadata.browser, token));
          if (typeof metadata?.settingsSubject === "string") {
            const subject = metadata.settingsSubject;
            link.searchParams.set("settings", subject);
            link.searchParams.set("proof", proofSignature("settings-link", subject, token));
          }
          await mail.sendMail({ from: "BeachHero preview <signin@example.test>", to: email,
            subject: "Your BeachHero sign-in link",
            text: `Open this link to continue to BeachHero:\n\n${link.href}\n`,
            html: `<p><a href="${link.href.replaceAll("&", "&amp;")}">Continue to BeachHero</a></p>`,
          });
        },
      }),
      jwt({
        jwks: { keyPairConfig: { alg: "RS256" } },
        jwt: { issuer: origin, audience: dataAudience(), expirationTime: "2m" },
        disableSettingJwtHeader: true,
      }),
      oauthProvider({
        loginPage: "/login",
        consentPage: "/login",
        allowDynamicClientRegistration: false,
        scopes: ["openid", READER_SCOPE],
        resources: [{ identifier: dataAudience(), allowedScopes: [READER_SCOPE] }],
        clientPrivileges: () => provisionReader,
        resourcePrivileges: () => provisionReader,
        accessTokenExpiresIn: 120,
        m2mAccessTokenExpiresIn: 120,
        async customAccessTokenClaims({ user, scopes, metadata }) {
          if (!user && scopes.length === 1 && scopes[0] === READER_SCOPE && metadata?.publishedReader === true) {
            return { role: READER_ROLE };
          }
          return { role: "anon" };
        },
      }),
      nextCookies(),
    ],
  });
  return { auth, pool };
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
