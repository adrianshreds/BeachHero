import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { toNanoseconds } from "../src/lib/media/clip-container.ts";
import { measureClip } from "../src/lib/media/clip-duration.ts";
import { clipFixture, fixtureMediaTools, hasFixtureMediaTools } from "./lib/clip-duration-media.mts";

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

test("stored AAC in MP4 honors the exact clip limit", { skip: !fixtureMediaTools }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-aac-cutoff-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const exact = await readFile(clipFixture(directory, { name: "exact", ext: "mp4", seconds: 20, audioSeconds: 20 }));
  assert.deepEqual(await measureClip(exact, "video/mp4"), { ok: true, nanoseconds: 20_000_000_000 });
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
