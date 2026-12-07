import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { toNanoseconds } from "../src/lib/media/clip-container.ts";
import { measureClip } from "../src/lib/media/clip-duration.ts";
import { MAX_CLIP_BYTES } from "../src/lib/media/rules.ts";
import { clipFixture, declareMovieSeconds, fixtureMediaTools, hasFixtureMediaTools, padMp4Fixture } from "./lib/clip-duration-media.mts";

test("a duration recorded a tick beyond 20 seconds cannot round down", () => {
  assert.equal(toNanoseconds(20_000_000_000n, 1_000_000_000n), 20_000_000_000n);
  assert.equal(toNanoseconds(40_000_000_001n, 2_000_000_000n), 20_000_000_001n);
});

test("media tool subprocesses inherit PATH and nothing else", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-tool-env-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const seen = join(directory, "seen");
  // Stand-in tools record only the names of the variables they were given.
  const recorder = `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(seen)},
  require("node:path").basename(process.argv[1]) + " " + Object.keys(process.env).sort().join(",") + "\\n");
`;
  for (const bin of ["ffmpeg", "ffprobe", "bwrap", "prlimit"]) {
    await writeFile(join(directory, bin), recorder, { mode: 0o700 });
  }
  const changes = { PATH: directory, SUPABASE_SERVICE_ROLE_KEY: "harmless-sentinel", BETTER_AUTH_SECRET: "harmless-sentinel" };
  for (const [name, value] of Object.entries(changes)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }

  assert.equal(hasFixtureMediaTools(), true);
  clipFixture(directory, { name: "sentinel", ext: "mp4", seconds: 1 });
  assert.deepEqual((await readFile(seen, "utf8")).trim().split("\n"),
    ["ffmpeg PATH", "ffprobe PATH", "bwrap PATH", "prlimit PATH", "ffmpeg PATH"]);
});

test("stored MP4, MOV and WebM honor the exact clip limit and reject overlong tracks", { skip: !fixtureMediaTools }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-fixtures-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [ext, contentType] of [["mp4", "video/mp4"], ["mov", "video/quicktime"], ["webm", "video/webm"]] as const) {
    // ALAC supplements the AAC case with an exact, unpadded terminal packet.
    const exact = await readFile(clipFixture(directory, { name: "exact", ext, seconds: 20,
      audioSeconds: ext === "webm" ? undefined : 20, audioCodec: "alac" }));
    assert.deepEqual(await measureClip(exact, contentType), { ok: true, nanoseconds: 20_000_000_000 }, ext);
    const over = await readFile(clipFixture(directory, { name: "over", ext, seconds: 20.04 }));
    assert.deepEqual(await measureClip(over, contentType), { ok: false, reason: "too_long" }, ext);
  }
  const audioOver = await readFile(clipFixture(directory, { name: "audio-over", ext: "mov", seconds: 19.96, audioSeconds: 20.04 }));
  assert.deepEqual(await measureClip(audioOver, "video/quicktime"), { ok: false, reason: "too_long" });
});

// AAC is coded in whole 1024-sample frames and starts with a priming frame, so the
// encoder's last frame ends a little after the audio. The container's edit list and
// track duration say 20.000 s (ffprobe agrees), and that is what is presented. Silence
// at 48 kHz and a 32 kHz clip that fills its frames exactly are not enough to show it.
const PHONE_AUDIO = [
  { rate: 48_000, channels: 1, tone: false }, { rate: 48_000, channels: 2, tone: true },
  { rate: 44_100, channels: 2, tone: true }, { rate: 44_100, channels: 1, tone: true },
  { rate: 32_000, channels: 2, tone: true }, { rate: 22_050, channels: 1, tone: true },
  { rate: 16_000, channels: 1, tone: true },
] as const;

test("a valid 20-second MP4 or MOV with realistic AAC audio is accepted", { skip: !fixtureMediaTools }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-aac-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [ext, contentType] of [["mp4", "video/mp4"], ["mov", "video/quicktime"]] as const) {
    for (const audio of PHONE_AUDIO) {
      const label = `${ext} ${audio.rate} Hz x${audio.channels} ${audio.tone ? "tone" : "silence"}`;
      const bytes = await readFile(clipFixture(directory, { name: "aac", ext, seconds: 20, audioSeconds: 20, audio }));
      assert.deepEqual(await measureClip(bytes, contentType), { ok: true, nanoseconds: 20_000_000_000 }, label);
    }
  }
  const shorter = await readFile(clipFixture(directory, { name: "shorter", ext: "mp4", seconds: 20, audioSeconds: 19.9, audio: PHONE_AUDIO[2] }));
  assert.deepEqual(await measureClip(shorter, "video/mp4"), { ok: true, nanoseconds: 20_000_000_000 });
});

test("the isolated verifier accepts a twenty-second AAC clip at the exact upload byte limit",
  { skip: !fixtureMediaTools }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-byte-cap-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const path = clipFixture(directory, {
      name: "exact-byte-cap", ext: "mp4", seconds: 20, audioSeconds: 20, audio: PHONE_AUDIO[1],
    });
    await padMp4Fixture(path, MAX_CLIP_BYTES);
    const bytes = await readFile(path);
    assert.equal(bytes.length, 150_000_000);
    assert.deepEqual(await measureClip(bytes, "video/mp4"), { ok: true, nanoseconds: 20_000_000_000 });
  });

test("MP4 and MOV with AAC audio or video beyond 20 seconds are still rejected", { skip: !fixtureMediaTools }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-aac-over-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const audio = PHONE_AUDIO[2];
  const cases = [
    { name: "audio-20.04", seconds: 19.96, audioSeconds: 20.04 },
    { name: "audio-20.1", seconds: 20, audioSeconds: 20.1 },
    { name: "audio-21", seconds: 20, audioSeconds: 21 },
    { name: "video-20.04", seconds: 20.04, audioSeconds: 20 },
    { name: "both-20.5", seconds: 20.5, audioSeconds: 20.5 },
  ];
  for (const [ext, contentType] of [["mp4", "video/mp4"], ["mov", "video/quicktime"]] as const) {
    for (const item of cases) {
      const bytes = await readFile(clipFixture(directory, { ext, audio, ...item }));
      assert.deepEqual(await measureClip(bytes, contentType), { ok: false, reason: "too_long" }, `${ext} ${item.name}`);
    }
  }
});

test("a file that declares 20 seconds but holds more audio is rejected", { skip: !fixtureMediaTools }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-understated-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const audio = PHONE_AUDIO[2];
  // No edit list cuts the samples, so the audio runs a priming frame or more past the
  // 20.000 s that every header, track and media duration claims. A frame of padding
  // after an edit list ends is excused (the test above); this is not that.
  for (const audioSeconds of [20, 20.1, 20.5, 21, 30]) {
    const real = await readFile(clipFixture(directory, { name: "understated", ext: "mp4", seconds: 20, audioSeconds, audio, editList: false }));
    assert.deepEqual(await measureClip(declareMovieSeconds(real, 20), "video/mp4"), { ok: false, reason: "too_long" }, `audio ${audioSeconds}`);
  }
});

test("an AAC recording whose own container reports more than 20 seconds is rejected", { skip: !fixtureMediaTools }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-fragmented-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // No edit list: priming and padding are inside the presented 20.023 s.
  const bytes = await readFile(clipFixture(directory, { name: "recording", ext: "mp4", seconds: 20, audioSeconds: 20, recorder: true, audio: PHONE_AUDIO[2] }));
  assert.deepEqual(await measureClip(bytes, "video/mp4"), { ok: false, reason: "too_long" });
});

test("recorder-style MP4 and WebM qualify from their packet timelines", { skip: !fixtureMediaTools }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-recordings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [ext, contentType] of [["mp4", "video/mp4"], ["webm", "video/webm"]] as const) {
    const bytes = await readFile(clipFixture(directory, { name: "recording", ext, seconds: 20, recorder: true }));
    assert.deepEqual(await measureClip(bytes, contentType), { ok: true, nanoseconds: 20_000_000_000 }, ext);
  }
});

test("unreadable bytes are distinct from an unavailable verifier", { skip: !fixtureMediaTools }, async (t) => {
  assert.deepEqual(await measureClip(Buffer.from("Synthetic non-video data"), "video/mp4"), { ok: false, reason: "unreadable" });
  if (!fixtureMediaTools) return;
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-tool-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bytes = await readFile(clipFixture(directory, { name: "short", ext: "mp4", seconds: 1 }));
  const path = process.env.PATH;
  try {
    process.env.PATH = directory;
    assert.deepEqual(await measureClip(bytes, "video/mp4"), { ok: false, reason: "temporary" });
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});
