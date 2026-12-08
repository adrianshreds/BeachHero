// The email sign-in code: what it looks like, how it is typed, and how it is protected at rest. Pure
// functions only (no database, no environment): the server secret comes in as an argument, so all of this is
// tested alone.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

// Upper-case letters and digits without the look-alikes O, I, L, 0 and 1: 31 symbols.
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;
/** 31^8 is about 8.5e11 (39.6 bits). A code allows MAX_CODE_ATTEMPTS tries, then it and its link are dead. */
export const MAX_CODE_ATTEMPTS = 5;
export const CODE_TTL_SECONDS = 300;
/**
 * How long the emailed button's browser binding (and the destination beside it) stays in the browser that asked:
 * a day, much longer than the code, so that a button pressed late in that browser is answered "this code expired"
 * rather than "wrong browser". The binding is an opaque value that opens nothing without a live code row.
 */
export const LINK_BINDING_SECONDS = 24 * 60 * 60;
/** A second request from the same browser inside this time is answered without sending another email. */
export const RESEND_COOLDOWN_SECONDS = 30;

/** Rejection sampling inside crypto.randomInt: every symbol is equally likely. */
export function generateCode(): string {
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/**
 * What a person typed or pasted, as the code it stands for: letters in any case, with spaces, hyphens or dots
 * around or between groups ignored. Anything that cannot be a code (wrong length, a symbol outside the
 * alphabet) is null, and such an attempt is never counted against a real code.
 */
export function normalizeCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const code = input.replace(/[\s\-. ‐-―]/g, "").toUpperCase();
  return code.length === CODE_LENGTH && [...code].every((char) => CODE_ALPHABET.includes(char)) ? code : null;
}

// Three independent keys from the one server secret, one per job, so a leak or a flaw in one use cannot touch
// another: the browser key (what identifies a requesting browser), the code key and the token-sealing key.
export type KeyLabel = "intent" | "link" | "code" | "seal";
const keys = new Map<string, Buffer>();
function key(secret: string, label: KeyLabel): Buffer {
  const cacheKey = `${label}:${createHash("sha256").update(secret).digest("hex")}`;
  let derived = keys.get(cacheKey);
  if (!derived) {
    derived = Buffer.from(hkdfSync("sha256", secret, "beachhero.sign-in-code.v1", `beachhero/sign-in/${label}`, 32));
    keys.set(cacheKey, derived);
  }
  return derived;
}

const mac = (secret: string, label: KeyLabel, ...parts: string[]) =>
  createHmac("sha256", key(secret, label)).update(JSON.stringify(parts)).digest("base64url");

/** Names a browser's code cookie in the database without storing the cookie. */
export const intentHash = (secret: string, cookieKey: string) => mac(secret, "intent", cookieKey);
/** Names a browser's link-intent cookie (the one the emailed button is bound to). */
export const linkHash = (secret: string, linkIntent: string) => mac(secret, "link", linkIntent);
/** The stored form of a code. It covers the row and the purpose, so it fits one row and one purpose only. */
export const codeHash = (secret: string, id: string, purpose: string, code: string) => mac(secret, "code", id, purpose, code);

export function sameHash(actual: string, expected: string) {
  const left = Buffer.from(actual), right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * `next` is the validated destination of the request this code was issued for. It travels with the code (and comes
 * back with it when a failed resend restores the earlier code), so the emailed button lands where its own request
 * said, whatever a later request in the same browser asked for. Codes stored before it existed have none.
 */
export type Sealed = { token: string; email: string; next?: string };
const VERSION = 1;

/**
 * The magic-link token and the address it is for, sealed (AES-256-GCM, a fresh 96-bit nonce, a version byte)
 * so that a database read alone gives nobody a token to redeem. The row id, the purpose and the expiry are
 * authenticated: a sealed value moved to another row, purpose or lifetime does not open.
 */
export function seal(secret: string, bind: { id: string; purpose: string; expiresMs: number }, value: Sealed): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret, "seal"), iv);
  cipher.setAAD(Buffer.from(JSON.stringify([bind.id, bind.purpose, bind.expiresMs])));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function open(secret: string, bind: { id: string; purpose: string; expiresMs: number }, sealed: string): Sealed | null {
  try {
    const bytes = Buffer.from(sealed, "base64url");
    if (bytes[0] !== VERSION) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(secret, "seal"), bytes.subarray(1, 13));
    decipher.setAAD(Buffer.from(JSON.stringify([bind.id, bind.purpose, bind.expiresMs])));
    decipher.setAuthTag(bytes.subarray(13, 29));
    const value = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(29)), decipher.final()]).toString("utf8"));
    if (typeof value?.token !== "string" || typeof value?.email !== "string") return null;
    return typeof value.next === "string" ? { token: value.token, email: value.email, next: value.next } : { token: value.token, email: value.email };
  } catch {
    return null;
  }
}

/** The identifier Better Auth files a hashed magic-link token under, so a dead code can kill its link. */
export const magicLinkIdentifier = (token: string) => `magic-link:${createHash("sha256").update(token).digest("base64url")}`;

// The code cookie: 32 random bytes, the second it was issued, and a signature. It holds no email address. The
// time lets the 30-second resend pause be answered from the cookie alone, so the pause is the same whether or
// not any code was sent (an unknown or blocked address looks exactly like a known one).
export type CodeCookie = { value: string; cookieKey: string };

const cookieSignature = (secret: string, cookieKey: string, issuedSec: number) => mac(secret, "intent", "cookie", cookieKey, String(issuedSec));

export function issueCodeCookie(secret: string, nowSec: number, reuse?: string): CodeCookie {
  const cookieKey = reuse ?? randomBytes(32).toString("base64url");
  return { value: `${cookieKey}.${nowSec}.${cookieSignature(secret, cookieKey, nowSec)}`, cookieKey };
}

export function readCodeCookie(secret: string, value: string | undefined): { cookieKey: string; issuedSec: number } | null {
  const parts = (value ?? "").split(".");
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]{43}$/.test(parts[0]) || !/^[0-9]{1,12}$/.test(parts[1])) return null;
  const issuedSec = Number(parts[1]);
  return sameHash(parts[2], cookieSignature(secret, parts[0], issuedSec)) ? { cookieKey: parts[0], issuedSec } : null;
}

export const withinResendPause = (issuedSec: number, nowSec: number) => nowSec - issuedSec < RESEND_COOLDOWN_SECONDS;
