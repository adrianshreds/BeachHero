import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import {
  generateReferralToken,
  hashReferralToken,
  isPlausibleReferralToken,
} from "../src/lib/referrals/token.ts";

describe("HERO-24 referral token helpers", () => {
  it("generates opaque base64url secrets and hashes with SHA-256", () => {
    const a = generateReferralToken();
    const b = generateReferralToken();
    assert.notEqual(a, b);
    assert.equal(isPlausibleReferralToken(a), true);
    assert.equal(isPlausibleReferralToken("short"), false);
    assert.equal(isPlausibleReferralToken("../etc/passwd"), false);

    const hash = hashReferralToken(a);
    assert.equal(hash.length, 64);
    assert.equal(
      hash,
      createHash("sha256").update(a, "utf8").digest("hex"),
    );
    assert.notEqual(hash, a);
  });
});
