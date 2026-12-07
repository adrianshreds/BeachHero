// The rules for a NEW password: twelve characters, no composition rules, not a common one, not the email's name.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SIGN_UP_PASSWORD_MIN_LENGTH } from "../src/lib/auth-password.ts";
import { COMMON_PASSWORDS } from "../src/lib/common-passwords.ts";
import { isCommonPassword, signUpPasswordError } from "../src/lib/password-strength.ts";

test("length is the rule: twelve characters, with no demand for capitals, digits or symbols", () => {
  assert.equal(SIGN_UP_PASSWORD_MIN_LENGTH, 12);
  assert.equal(signUpPasswordError("short1A!"), "passwordTooShort");
  assert.equal(signUpPasswordError("elevenchars"), "passwordTooShort");
  for (const fine of ["onlylowercaseletters", "correct horse battery", "123987456039", "ñandú-playa-surf-sol", "a".repeat(8) + "bcde"]) {
    assert.equal(signUpPasswordError(fine), undefined, fine);
  }
  assert.equal(signUpPasswordError("x".repeat(129)), "passwordTooLong");
  assert.equal(signUpPasswordError("x7".repeat(64)), undefined, "128 is allowed");
});

test("the most common long passwords and repeats are refused, however they are capitalised or spaced", () => {
  for (const common of ["password1234", "Password 1234", "QWERTYUIOP12", "123456789012", "iloveyou12345", "beachhero1234", "aaaaaaaaaaaa", "1111-1111-1111", "!!!!!!!!!!!!"]) {
    assert.equal(signUpPasswordError(common), "passwordCommon", common);
  }
});

test("a password made from the first part of the person's own email is refused", () => {
  assert.equal(signUpPasswordError("maria.lopez-surf-2026", "maria.lopez@example.test"), "passwordEmail");
  assert.equal(signUpPasswordError("MariaLopez is great!", "maria.lopez@example.test"), "passwordEmail");
  assert.equal(signUpPasswordError("blue-wave-in-the-morning", "maria.lopez@example.test"), undefined);
  // A very short name is not a reason to refuse (it would match too much).
  assert.equal(signUpPasswordError("zoe-likes-the-ocean-1", "zoe@example.test"), undefined);
});

test("the bundled list has thousands of entries, a source note, and is matched without regard to case or simple swaps", () => {
  const entries = COMMON_PASSWORDS.split("\n").filter(Boolean);
  assert.ok(entries.length >= 1_000, `${entries.length} entries`);
  assert.deepEqual(entries.filter((entry) => entry !== entry.toLowerCase()), [], "stored lowercased");
  const source = readFileSync(new URL("../src/lib/common-passwords.ts", import.meta.url), "utf8");
  assert.match(source, /SecLists/);
  assert.match(source, /MIT License/);
  for (const listed of ["superman", "baseball", "football", "michelle", "trustno1", "starwars"]) assert.ok(entries.includes(listed), listed);
  // Case, leet swaps, spaces and a year or symbols around a listed word.
  for (const variant of ["SUPERMAN1234", "Sup3rm4n-1234", "B@s3b@ll12345", "f00tb4ll 2026!", "2026!!michelle", "TrustNo1TrustNo1", "starwarsstarwars"]) {
    assert.equal(isCommonPassword(variant), true, variant);
    assert.equal(signUpPasswordError(variant), "passwordCommon", variant);
  }
  // A long phrase that merely contains a listed word is fine.
  for (const fine of ["superman-flies-over-uvita", "my football is orange and blue", "quiet green heron at dawn"]) {
    assert.equal(signUpPasswordError(fine), undefined, fine);
  }
});
