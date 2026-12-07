// The email sign-in code: what it looks like, how it is typed, and how it is protected at rest. Pure
// functions only (no database, no environment), so they can be tested alone. The secret comes in as an argument.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

// Upper-case letters and digits without the look-alikes O, I, L, 0 and 1: 31 symbols.
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;
/** 31^8 is about 8.5e11 (39.6 bits). A code allows MAX_CODE_ATTEMPTS wrong tries, then it and its link are dead. */
export const MAX_CODE_ATTEMPTS = 5;
export const CODE_TTL_SECONDS = 300;
/** A second request from the same browser inside this time is answered without sending another email. */
export const RESEND_COOLDOWN_SECONDS = 30;

export function generateCode(): string {
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/**
 * What a person typed or pasted, as the code it stands for: letters in any case, with spaces, hyphens or dots
 * between groups ignored. Anything that cannot be a code (wrong length, a symbol outside the alphabet) is null,
 * and such an attempt is never counted against a real code.
 */
export function normalizeCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const code = input.replace(/[\s\-. ‐-―]/g, "").toUpperCase();
  return code.length === CODE_LENGTH && [...code].every((char) => CODE_ALPHABET.includes(char)) ? code : null;
}

const hmac = (secret: string, purpose: string, ...parts: string[]) =>
  createHmac("sha256", secret).update(JSON.stringify([purpose, ...parts])).digest();

/** Identifies the requesting browser's cookie in the database without storing the cookie. */
export const intentHash = (secret: string, intent: string) => hmac(secret, "sign-in-intent", intent).toString("base64url");
/** The stored form of a code: keyed, and tied to its row so the same code never hashes the same twice. */
export const codeHash = (secret: string, id: string, code: string) => hmac(secret, "sign-in-code", id, code).toString("base64url");

export function sameHash(actual: string, expected: string) {
  const left = Buffer.from(actual), right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

const tokenKey = (secret: string) => hmac(secret, "sign-in-code-token-key");

/** The magic-link token, sealed so that a database read alone gives nobody a token to redeem. */
export function sealToken(secret: string, id: string, token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", tokenKey(secret), iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function openToken(secret: string, id: string, sealed: string): string | null {
  try {
    const bytes = Buffer.from(sealed, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", tokenKey(secret), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
