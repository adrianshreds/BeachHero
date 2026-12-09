import assert from "node:assert/strict";
import { test } from "node:test";
import { renderAvatar } from "../src/lib/profile/avatar.ts";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { instagramProfileUrl, parseInstagramHandle } from "../src/lib/profile/instagram.ts";
import { countBioCharacters, MAX_AVATAR_INPUT_BYTES, parseUsername, validateBio } from "../src/lib/profile/rules.ts";
import sharp from "sharp";
import { readProfileBody } from "../src/lib/profile/body.ts";
import { ownAvatarPath } from "../src/lib/profile/own-avatar.ts";
import {
  announceOwnAvatar, onOwnAvatar, ownAvatarUpdate, showingRender, startOwnAvatarWrite, takesAnswer,
} from "../src/lib/profile/own-avatar-signal.ts";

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

test("Instagram handles are bare, lowercase and safe to link", () => {
  const accepted: [string, string | null][] = [
    ["surf_cr", "surf_cr"], ["a", "a"], ["a.b_c", "a.b_c"], ["_x", "_x"], ["Surf.CR", "surf.cr"], ["@surf_cr", "surf_cr"],
    ["  @Surf_CR \n", "surf_cr"], ["x".repeat(30), "x".repeat(30)], ["", null], ["   ", null], [null, null], [undefined, null],
  ];
  for (const [input, handle] of accepted) assert.deepEqual(parseInstagramHandle(input), { handle }, String(input));
  for (const input of ["@", "@@x", ".x", "x.", "a..b", "x".repeat(31), "a b", "a/b", "a:b", "a?b", "a#b", "https://instagram.com/x",
    "www.instagram.com/x", "ñandú", "x\ty", "x\u200b", "explore", "p", "reels", 5, {}, ["x"]]) {
    assert.deepEqual(parseInstagramHandle(input), { error: "profileInstagramInvalid" }, String(input));
  }
  assert.equal(instagramProfileUrl("surf.cr"), "https://www.instagram.com/surf.cr/");
  for (const unsafe of ["Surf", "a b", "a/b", "javascript:alert(1)", "x".repeat(31), "", null, undefined, 5, "https://x.test/"]) {
    assert.equal(instagramProfileUrl(unsafe), null, String(unsafe));
  }
});

test("reads and credits keep resolving older usernames: the naming policy is a write rule only", () => {
  // parseUsername serves public pages, avatars and capture credits. It must not judge names.
  for (const name of ["fuck_legacy", "adm1n", "n4z1"]) assert.deepEqual(parseUsername(name), { username: name });
  assert.deepEqual(parseUsername("Fuck_Legacy"), { username: "fuck_legacy" });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.(ts|tsx|css)$/.test(name) ? [path] : [];
  });
}

test("no refused-name term ships in application source, so none can reach a browser", () => {
  const migration = readFileSync(new URL("../../../db/migrations/20261206100000_profile_instagram_and_name_policy.sql", import.meta.url), "utf8");
  const terms = [...migration.matchAll(/\('([a-z]+)', '(contains|whole)'(?:, true)?\)/g)].map((match) => match[1]);
  assert.ok(terms.length > 60, "The policy terms were not found in the migration");
  const files = sourceFiles(new URL("../src", import.meta.url).pathname);
  for (const file of files) {
    const text = readFileSync(file, "utf8").toLowerCase();
    for (const term of terms) assert.ok(!new RegExp(`\\b${term}\\b`).test(text), `${term} appears in ${file}`);
  }
});

test("the Account button shows the viewer's own public photo, or the person icon", () => {
  const version = "0b9f7c1e-4a0d-4c47-9d0a-5e7b8f9a1c2d";
  assert.equal(ownAvatarPath({ username: "wave_rider", avatar_version: version, hidden: false }),
    `/api/profile/avatar/wave_rider?v=${version}`);
  // No profile, no username yet, no photo, a hidden profile, or anything malformed: the icon.
  for (const profile of [null, undefined,
    { username: null, avatar_version: version, hidden: false },
    { username: "wave_rider", avatar_version: null, hidden: false },
    { username: "wave_rider", avatar_version: version, hidden: true },
    { username: "Wave_Rider", avatar_version: version, hidden: false },
    { username: "../wave", avatar_version: version, hidden: false },
    { username: "wave_rider", avatar_version: "1&x=2", hidden: false }]) {
    assert.equal(ownAvatarPath(profile), null, JSON.stringify(profile));
  }
});

test("a write response tells the Account button the viewer's photo address only with both headers", () => {
  const path = "/api/profile/avatar/wave_rider?v=0b9f7c1e-4a0d-4c47-9d0a-5e7b8f9a1c2d";
  const read = (values: Record<string, string>) => ownAvatarUpdate(new Headers(values));
  assert.deepEqual(read({ "BeachHero-Viewer": "tag", "BeachHero-Own-Avatar": path }), { viewer: "tag", avatar: path });
  assert.deepEqual(read({ "BeachHero-Viewer": "tag", "BeachHero-Own-Avatar": "none" }), { viewer: "tag", avatar: null });
  // A read-back that failed sends nothing; a missing viewer or any other address is ignored.
  for (const values of [{}, { "BeachHero-Own-Avatar": path }, { "BeachHero-Viewer": "tag" },
    { "BeachHero-Viewer": "tag", "BeachHero-Own-Avatar": "https://example.invalid/a.jpg" },
    { "BeachHero-Viewer": "tag", "BeachHero-Own-Avatar": "/api/profile/avatar/a/b?v=0b9f7c1e-4a0d-4c47-9d0a-5e7b8f9a1c2d" },
    { "BeachHero-Viewer": "tag", "BeachHero-Own-Avatar": "/api/profile/avatar/wave_rider?v=1" }]) {
    assert.equal(read(values), null, JSON.stringify(values));
  }
});

test("a write answer counts only for the viewer and server render it started under, newest write first", () => {
  const answers: Parameters<typeof takesAnswer>[1][] = [];
  const stop = onOwnAvatar((answer) => answers.push(answer));
  const reply = new Response(null, { headers: { "BeachHero-Viewer": "alice", "BeachHero-Own-Avatar": "none" } });

  // Renders are told apart by object identity only: two renders with equal data are still two renders.
  const render1 = { avatar: null, viewer: "alice" };
  const render2 = { avatar: null, viewer: "alice" };
  showingRender("alice", render1);
  const hide = startOwnAvatarWrite();
  const show = startOwnAvatarWrite();
  showingRender("alice", render2);
  const later = startOwnAvatarWrite();
  for (const write of [hide, show, later]) announceOwnAvatar(reply, write);
  stop();
  assert.deepEqual(answers.map((answer) => answer.write.render), [render1, render1, render2]);
  assert.ok(answers[0].write.render === render1 && answers[2].write.render === render2);
  assert.ok(answers.every((answer) => answer.viewer === "alice" && answer.avatar === null));

  const [early, second, fresh] = answers;
  const showing = (render: object, taken = 0, viewer: string | null = "alice") => ({ viewer, render, taken });
  // A newer render wins over any answer to a write that started before it, even for the same viewer.
  assert.equal(takesAnswer(showing(render2), early), false);
  assert.equal(takesAnswer(showing(render2), fresh), true);
  // Within one render, a write that started earlier never overrides one that started later and already answered.
  assert.equal(takesAnswer(showing(render1), early), true);
  assert.equal(takesAnswer(showing(render1, second.write.order), early), false);
  assert.equal(takesAnswer(showing(render1, early.write.order), second), true);
  // Another viewer, a signed-out header, or a response for another viewer: never.
  assert.equal(takesAnswer(showing(render2, 0, "bob"), fresh), false);
  assert.equal(takesAnswer(showing(render2, 0, null), fresh), false);
  assert.equal(takesAnswer(showing(render2), { ...fresh, viewer: "bob" }), false);
  assert.equal(takesAnswer(showing(render2), { ...fresh, write: { ...fresh.write, viewer: "bob" } }), false);
  showingRender(null, null);
});
