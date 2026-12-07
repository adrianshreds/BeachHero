// Where sign-in emails go. Two modes, never a fallback from one to the other:
//   fixture (default): the preview's own plain loopback inbox, @example.test only.
//   smtp: a real provider over required TLS, with an allow-list in previews. Hosted mode can accept public sign-up.
// Nothing here logs, throws or returns an address, link, token or password.
import { createTransport, type Transporter } from "nodemailer";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";

export class MailConfigError extends Error {}

export const MAIL_MODE = "BEACHHERO_MAIL_MODE";
export const SMTP_KEYS = [
  "BEACHHERO_SMTP_HOST", "BEACHHERO_SMTP_PORT", "BEACHHERO_SMTP_USER", "BEACHHERO_SMTP_PASS",
  "BEACHHERO_MAIL_FROM", "BEACHHERO_MAIL_ALLOWED_RECIPIENTS",
] as const;
// Adds trust for one private CA to the SMTP connection only. Checks stay on.
export const SMTP_CA_FILE = "BEACHHERO_SMTP_CA_FILE";
export const MAIL_ENV_KEYS = [MAIL_MODE, ...SMTP_KEYS, SMTP_CA_FILE] as const;
export const MAX_ALLOWED_RECIPIENTS = 10;

type Env = Record<string, string | undefined>;
export type MailConfig =
  | { mode: "fixture"; port: number }
  | {
    mode: "smtp"; host: string; port: number; user: string; pass: string; from: string;
    allowed: ReadonlySet<string> | null; caFile?: string;
  };

const ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const isSynthetic = (address: string) => /@example\.test$/i.test(address);

export function isPreviewMailbox(email: string) {
  return /^[a-z0-9._+-]+@example\.test$/i.test(email);
}

// Exact addresses only: no wildcards, domains or display names.
export function parseAllowedRecipients(value: string): string[] {
  const entries = value.split(/[\s,;]+/).filter(Boolean).map((entry) => entry.toLowerCase());
  if (!entries.length) throw new MailConfigError("BEACHHERO_MAIL_ALLOWED_RECIPIENTS lists no address");
  if (entries.some((entry) => !ADDRESS.test(entry) || entry.length > 254)) {
    throw new MailConfigError("BEACHHERO_MAIL_ALLOWED_RECIPIENTS must list exact addresses only");
  }
  if (entries.some(isSynthetic)) throw new MailConfigError("BEACHHERO_MAIL_ALLOWED_RECIPIENTS cannot include example.test");
  const unique = [...new Set(entries)];
  if (unique.length > MAX_ALLOWED_RECIPIENTS) {
    throw new MailConfigError(`BEACHHERO_MAIL_ALLOWED_RECIPIENTS allows at most ${MAX_ALLOWED_RECIPIENTS} addresses`);
  }
  return unique;
}

export function parseMailConfig(env: Env): MailConfig {
  const publicSignup = env.BEACHHERO_DEPLOYMENT === "hosted";
  const mode = env[MAIL_MODE] || "fixture";
  if (mode !== "fixture" && mode !== "smtp") throw new MailConfigError(`${MAIL_MODE} must be fixture or smtp`);

  if (mode === "fixture") {
    const stray = [...SMTP_KEYS, SMTP_CA_FILE].filter((name) => env[name]);
    if (stray.length) throw new MailConfigError(`Fixture mail mode must not be given ${stray.join(", ")}`);
    const port = Number(env.BEACHHERO_TEST_SMTP_PORT);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new MailConfigError("Invalid test SMTP port");
    return { mode, port };
  }

  const missing = SMTP_KEYS.filter((name) => !env[name]?.trim()
    && !(publicSignup && name === "BEACHHERO_MAIL_ALLOWED_RECIPIENTS"));
  if (missing.length) throw new MailConfigError(`SMTP mail mode needs ${missing.join(", ")}`);
  const host = env.BEACHHERO_SMTP_HOST!.trim();
  if (!/^[a-z0-9.-]+$/i.test(host) && !/^\[?[0-9a-f:]+\]?$/i.test(host)) throw new MailConfigError("BEACHHERO_SMTP_HOST is not a host name");
  const port = Number(env.BEACHHERO_SMTP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new MailConfigError("BEACHHERO_SMTP_PORT is not a port");
  const from = env.BEACHHERO_MAIL_FROM!.trim().toLowerCase();
  if (!ADDRESS.test(from) || isSynthetic(from)) {
    throw new MailConfigError("BEACHHERO_MAIL_FROM must be one real address, without a display name");
  }
  const approved = env.BEACHHERO_MAIL_ALLOWED_RECIPIENTS;
  const allowed = approved ? new Set(parseAllowedRecipients(approved)) : null;
  return {
    mode, host, port, user: env.BEACHHERO_SMTP_USER!, pass: env.BEACHHERO_SMTP_PASS!, from,
    allowed, ...(env[SMTP_CA_FILE] ? { caFile: env[SMTP_CA_FILE] } : {}),
  };
}

export function mayReceive(config: MailConfig, email: string) {
  const address = email.trim().toLowerCase();
  if (config.mode === "fixture") return isPreviewMailbox(address);
  if (config.allowed) return config.allowed.has(address);
  return address.length <= 254 && ADDRESS.test(address) && !isSynthetic(address);
}

export type MailTimeouts = { connection: number; greeting: number; socket: number };
const TIMEOUTS: MailTimeouts = { connection: 10_000, greeting: 10_000, socket: 20_000 };

export function createMailer(config: MailConfig, overrides: { timeouts?: Partial<MailTimeouts>; ca?: string } = {}): Transporter {
  if (config.mode === "fixture") {
    return createTransport({ host: "127.0.0.1", port: config.port, secure: false, ignoreTLS: true });
  }
  const timeouts = { ...TIMEOUTS, ...overrides.timeouts };
  const ca = overrides.ca ?? (config.caFile ? readFileSync(config.caFile, "utf8") : undefined);
  return createTransport({
    host: config.host, port: config.port,
    // Implicit TLS on 465. Every other port must upgrade with STARTTLS or fail.
    secure: config.port === 465, requireTLS: config.port !== 465,
    auth: { user: config.user, pass: config.pass },
    tls: {
      rejectUnauthorized: true, minVersion: "TLSv1.2",
      ...(isIP(config.host.replace(/^\[|\]$/g, "")) ? {} : { servername: config.host }), ...(ca ? { ca } : {}),
    },
    connectionTimeout: timeouts.connection, greetingTimeout: timeouts.greeting, socketTimeout: timeouts.socket,
    dnsTimeout: timeouts.connection,
  });
}

export function senderFor(config: MailConfig) {
  return config.mode === "fixture" ? "BeachHero preview <signin@example.test>" : `BeachHero <${config.from}>`;
}

// The same words go in both versions, with the link in plain text and as the
// button. There are no images and no tracking.
export function signInMessage(parts: { from: string; to: string; link: string; subject: string; intro: string; button: string; hint: string }) {
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  return {
    from: parts.from, to: parts.to, subject: parts.subject,
    text: `${parts.intro}\n\n${parts.link}\n\n${parts.hint}\n`,
    html: `<p>${escape(parts.intro)}</p><p><a href="${escape(parts.link)}">${escape(parts.button)}</a></p><p>${escape(parts.hint)}</p>`,
  };
}

export type MailFailure = "connect" | "auth" | "rejected" | "timeout" | "tls" | "other";

const TLS_CODES = /^(?:ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_MISMATCH|EPROTOCOL|ETLS)/;
export function classifyMailFailure(error: unknown): MailFailure {
  const { code, responseCode, command, message } = (error ?? {}) as
    { code?: string; responseCode?: number; command?: string; message?: unknown };
  if (typeof code === "string" && TLS_CODES.test(code)) return "tls";
  // Node reports a refused certificate as a socket error whose text names it. Only the shape is read.
  if (typeof message === "string" && /certificate|self[- ]signed|unable to (?:verify|get)|altname|hostname\/ip|ssl|tls|handshake|wrong version/i.test(message) &&
      !/credential|password|auth/i.test(message)) return "tls";
  if (code === "EAUTH" || command === "AUTH PLAIN" || command === "AUTH LOGIN" || responseCode === 535 || responseCode === 534) return "auth";
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" || code === "ETIMEOUT") return "timeout";
  if (code === "EENVELOPE" || code === "EMESSAGE" || (typeof responseCode === "number" && responseCode >= 400)) return "rejected";
  if (code === "ECONNECTION" || code === "ECONNREFUSED" || code === "ECONNRESET" || code === "ENOTFOUND" ||
      code === "EDNS" || code === "EHOSTUNREACH" || code === "ENETUNREACH" || code === "ESOCKET" || code === "EPIPE") {
    return "connect";
  }
  return "other";
}

// A category and nothing else. The caller has no address, link or password to leak.
export function logMailFailure(category: MailFailure | "not-allowed", write: (line: string) => void = console.error) {
  write(`[mail] sign-in email not sent: ${category}`);
}
