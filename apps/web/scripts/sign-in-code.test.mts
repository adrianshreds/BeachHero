// The sign-in code's pure parts: alphabet, typing rules, keys, sealing and the code cookie.
import assert from "node:assert/strict";
import { test } from "node:test";
import { authReturnPath, loginPath, MAX_RETURN_PATH_LENGTH } from "../src/lib/auth-links.ts";
import {
  CODE_ALPHABET, CODE_LENGTH, codeHash, generateCode, intentHash, issueCodeCookie, linkHash, magicLinkIdentifier,
  normalizeCode, open, readCodeCookie, seal, withinResendPause,
} from "../src/lib/better-auth/sign-in-code-core.ts";

const SECRET = "synthetic-secret-for-the-code-tests-0123456789abcdef";
const bind = { id: "11111111-1111-4111-8111-111111111111", purpose: "sign-in", expiresMs: 1_900_000_000_000 };

test("codes are 8 characters from 31 symbols with no look-alikes, and spread evenly", () => {
  assert.equal(CODE_ALPHABET.length, 31);
  for (const banned of "O0I1L") assert.equal(CODE_ALPHABET.includes(banned), false, banned);
  assert.equal(new Set(CODE_ALPHABET).size, 31);
  const seen = new Map<string, number>();
  for (let n = 0; n < 4_000; n++) {
    const code = generateCode();
    assert.equal(code.length, CODE_LENGTH);
    assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/);
    for (const char of code) seen.set(char, (seen.get(char) ?? 0) + 1);
  }
  assert.equal(seen.size, 31, "every symbol appears");
  const counts = [...seen.values()];
  assert.ok(Math.max(...counts) / Math.min(...counts) < 1.5, "no symbol is favoured");
  assert.notEqual(generateCode(), generateCode());
});

test("typed or pasted codes are tidied; things that cannot be a code are not counted as tries", () => {
  for (const typed of ["abcd2345", " ABCD 2345 ", "abcd-2345", "ABCD.2345", "AB CD-23 45\n", "abcd 2345", "ａｂｃｄ2345".normalize("NFKC")]) {
    assert.equal(normalizeCode(typed), "ABCD2345", JSON.stringify(typed));
  }
  for (const bad of ["", "ABCD234", "ABCD23456", "ABCD234O", "ABCD2341", "ABCD234I", "ABCD234L", "ABCD 234!", null, undefined, 12345678, "A".repeat(65)]) {
    assert.equal(normalizeCode(bad), null, String(bad));
  }
});

test("a code's stored form fits one secret, one row and one purpose", () => {
  const stored = codeHash(SECRET, bind.id, "sign-in", "ABCD2345");
  assert.equal(codeHash(SECRET, bind.id, "sign-in", "ABCD2345"), stored);
  assert.notEqual(codeHash(SECRET, bind.id, "settings-subject", "ABCD2345"), stored, "a sign-in code is not a settings code");
  assert.notEqual(codeHash(SECRET, "22222222-2222-4222-8222-222222222222", "sign-in", "ABCD2345"), stored);
  assert.notEqual(codeHash(`${SECRET}x`, bind.id, "sign-in", "ABCD2345"), stored);
  assert.notEqual(codeHash(SECRET, bind.id, "sign-in", "ABCD2346"), stored);
  assert.equal(stored.includes("ABCD2345"), false);
  // Different jobs use different keys even for the same text.
  assert.notEqual(intentHash(SECRET, "same"), linkHash(SECRET, "same"));
});

test("the sealed token opens only for its own row, purpose, lifetime and secret, and shows nothing in the clear", () => {
  const value = { token: "magic-link-token-value", email: "person@example.test" };
  const sealed = seal(SECRET, bind, value);
  assert.deepEqual(open(SECRET, bind, sealed), value);
  assert.equal(sealed.includes(value.token) || Buffer.from(sealed, "base64url").toString("latin1").includes("person"), false);
  assert.notEqual(seal(SECRET, bind, value), sealed, "a fresh nonce every time");
  assert.equal(open(SECRET, { ...bind, id: "22222222-2222-4222-8222-222222222222" }, sealed), null, "another row");
  assert.equal(open(SECRET, { ...bind, purpose: "settings-subject" }, sealed), null, "another purpose");
  assert.equal(open(SECRET, { ...bind, expiresMs: bind.expiresMs + 1 }, sealed), null, "another lifetime");
  assert.equal(open(`${SECRET}x`, bind, sealed), null, "another secret");
  const bytes = Buffer.from(sealed, "base64url");
  bytes[bytes.length - 1] ^= 1;
  assert.equal(open(SECRET, bind, bytes.toString("base64url")), null, "tampered");
  const other = Buffer.from(sealed, "base64url");
  other[0] = 2;
  assert.equal(open(SECRET, bind, other.toString("base64url")), null, "unknown version");
  assert.equal(open(SECRET, bind, "not a sealed value"), null);
});

test("the sealed value carries its request's destination, hidden and bound like the token; older values have none", () => {
  const value = { token: "magic-link-token-value", email: "person@example.test", next: "/me?tab=uploads" };
  const sealed = seal(SECRET, bind, value);
  assert.deepEqual(open(SECRET, bind, sealed), value);
  assert.equal(Buffer.from(sealed, "base64url").toString("latin1").includes("/me"), false, "the destination is not in the clear");
  assert.equal(open(SECRET, { ...bind, id: "22222222-2222-4222-8222-222222222222" }, sealed), null, "another row");
  // A value sealed before destinations were added opens with no `next` (the callback then uses the return cookie).
  const before = open(SECRET, bind, seal(SECRET, bind, { token: value.token, email: value.email }));
  assert.deepEqual(before, { token: value.token, email: value.email });
  assert.equal(Object.hasOwn(before!, "next"), false);
  // Something that is not a string is never handed on as a destination.
  const odd = open(SECRET, bind, seal(SECRET, bind, { ...value, next: 42 } as unknown as typeof value));
  assert.deepEqual(odd, { token: value.token, email: value.email });
});

test("one destination rule for every step of a sign-in: long accepted paths are kept whole, over the limit or unsafe ones are the default", () => {
  const accepted = `/gallery?beach=uvita&q=${"x".repeat(2068)}`;
  assert.equal(authReturnPath(accepted), accepted, "2,091 characters, accepted and kept");
  const limit = `/me?${"y".repeat(MAX_RETURN_PATH_LENGTH - 4)}`;
  assert.equal(limit.length, MAX_RETURN_PATH_LENGTH);
  assert.equal(authReturnPath(limit), limit);
  assert.equal(authReturnPath(`${limit}y`), "/upload");
  for (const unsafe of ["https://example.test/me", "//example.test/me", "/a\\b", "me", "/login", "/auth/callback", "/", undefined, 7]) {
    assert.equal(authReturnPath(unsafe), "/upload", String(unsafe));
  }
  // Applying the rule again changes nothing, so the form, the sealed value and the redemption agree.
  for (const value of [accepted, limit, `${limit}y`, "/settings", "//x"]) assert.equal(authReturnPath(authReturnPath(value)), authReturnPath(value));
  assert.equal(new URLSearchParams(loginPath(accepted, "busy").split("?")[1]).get("next"), accepted);
});

test("the magic-link identifier matches how Better Auth files a hashed token", () => {
  assert.match(magicLinkIdentifier("token"), /^magic-link:[A-Za-z0-9_-]{43}$/);
  assert.notEqual(magicLinkIdentifier("token"), magicLinkIdentifier("token2"));
});

test("the code cookie carries no address, is signed, and answers the resend pause by itself", () => {
  const issued = issueCodeCookie(SECRET, 1_000_000);
  assert.match(issued.value, /^[A-Za-z0-9_-]{43}\.1000000\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(readCodeCookie(SECRET, issued.value), { cookieKey: issued.cookieKey, issuedSec: 1_000_000 });
  assert.equal(readCodeCookie(`${SECRET}x`, issued.value), null, "another secret");
  const [key, , sig] = issued.value.split(".");
  assert.equal(readCodeCookie(SECRET, `${key}.1000001.${sig}`), null, "the time cannot be changed to dodge the pause");
  assert.equal(readCodeCookie(SECRET, `${"A".repeat(43)}.1000000.${sig}`), null);
  assert.equal(readCodeCookie(SECRET, undefined), null);
  assert.equal(readCodeCookie(SECRET, "garbage"), null);
  // Asking again keeps the same browser key (so the new code replaces the old) with a new time.
  assert.equal(issueCodeCookie(SECRET, 1_000_040, issued.cookieKey).cookieKey, issued.cookieKey);
  assert.equal(withinResendPause(1_000_000, 1_000_029), true);
  assert.equal(withinResendPause(1_000_000, 1_000_030), false);
});
