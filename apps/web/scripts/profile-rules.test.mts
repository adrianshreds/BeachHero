import assert from "node:assert/strict";
import { test } from "node:test";
import { renderAvatar } from "../src/lib/profile/avatar.ts";
import { countBioCharacters, MAX_AVATAR_INPUT_BYTES, parseUsername, validateBio } from "../src/lib/profile/rules.ts";
import sharp from "sharp";
import { readProfileBody } from "../src/lib/profile/body.ts";

test("usernames opt in with explicit ASCII text and bios count Unicode characters", () => {
  assert.deepEqual(parseUsername("  New_Surfer  "), { username: "new_surfer" });
  assert.deepEqual(parseUsername("x".repeat(30)), { username: "x".repeat(30) });
  assert.deepEqual(parseUsername(" Admin "), { error: "profileUsernameReserved" });
  for (const value of [null, "a", "_surf", "sörf", "a@b.test", "abc\nfoo", "a".repeat(31)]) {
    assert.deepEqual(parseUsername(value), { error: "profileUsernameInvalid" });
  }
  assert.deepEqual(validateBio(" \n "), { bio: null });
  assert.deepEqual(validateBio(" A\r\nB\rC "), { bio: "A\nB\nC" });
  assert.equal(countBioCharacters(" 🏄\r\n🌊 "), 3);
  assert.equal(countBioCharacters("🏄".repeat(281)), 281);
  assert.deepEqual(validateBio("🏄".repeat(281)), { error: "profileBioInvalid" });
  assert.deepEqual(validateBio(" " + "🏄".repeat(280) + "\r\n"), { bio: "🏄".repeat(280) });
  assert.deepEqual(validateBio("🏄".repeat(280)), { bio: "🏄".repeat(280) });
  assert.deepEqual(validateBio("x".repeat(281)), { error: "profileBioInvalid" });
  assert.deepEqual(validateBio("nul\0"), { error: "profileBioInvalid" });
});

test("avatar ingest caps streamed input even without a declared length", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_AVATAR_INPUT_BYTES));
      controller.enqueue(Uint8Array.of(1));
      controller.close();
    },
  });
  assert.deepEqual(await readProfileBody(stream, MAX_AVATAR_INPUT_BYTES), { error: "too_large" });
});

test("avatar re-encoding produces only a bounded square with metadata removed", async () => {
  const input = await sharp({ create: { width: 45, height: 30, channels: 3, background: "blue" } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const result = await renderAvatar(input, "image/jpeg");
  const metadata = await sharp(result).metadata();
  assert.deepEqual([metadata.format, metadata.width, metadata.height, metadata.exif], ["webp", 512, 512, undefined]);
  assert.ok(result.byteLength <= 100_000);
  await assert.rejects(renderAvatar(input, "image/png"));
  await assert.rejects(renderAvatar(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/jpeg"));
  await assert.rejects(renderAvatar(input.subarray(0, 25), "image/jpeg"));
});
