/**
 * HERO-43 offline tests for the server-side stored-bytes video duration check.
 * Real synthetic MP4/MOV fixtures (ffmpeg, measured with ffprobe) plus
 * hand-built ISO BMFF boxes for the fail-closed edge cases. No network, no DB.
 * Built movies carry real sample tables (stsd/stsz/stsc/stco) whose samples
 * point into the file's mdat, unless a test removes or corrupts them.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  MAX_VIDEO_DURATION_SECONDS,
  checkVideoDurationBytes,
  verifyStoredVideoDuration,
} from "../src/lib/media/video-duration.ts";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/video-duration/${name}`, import.meta.url)));

test("limit is exactly 20 seconds", () => {
  assert.equal(MAX_VIDEO_DURATION_SECONDS, 20);
});

for (const [name, seconds] of [
  ["synthetic-20s.mp4", 20],
  ["synthetic-20s-25fps.mp4", 20],
  ["synthetic-20s.mov", 20],
  ["synthetic-20s-aac.mp4", 20],
  ["synthetic-20s-hevc-aac-timecode.mov", 20],
] as const) {
  test(`real fixture ${name} (ffprobe 20.000000) is accepted at exactly 20 s`, () => {
    const result = checkVideoDurationBytes(fixture(name));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.seconds, seconds);
    // HERO-80: the exact rational sent to the database equals the limit at most.
    assert.ok(Number.isSafeInteger(result.units) && Number.isSafeInteger(result.timescale));
    assert.equal(result.units, seconds * result.timescale);
  });
}

for (const name of ["synthetic-21s.mp4", "synthetic-20_04s.mp4", "synthetic-20s-video-21s-audio.mp4"]) {
  test(`real fixture ${name} is rejected as too long`, () => {
    const result = checkVideoDurationBytes(fixture(name));
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, "too_long");
    assert.match(!result.ok ? result.message : "", /20 seconds or less/);
  });
}

test("fragmented MP4 fails closed (duration not verifiable without walking fragments)", () => {
  const result = checkVideoDurationBytes(fixture("synthetic-10s-fragmented.mp4"));
  assert.equal(!result.ok && result.reason, "fragmented");
});

test("truncated real file fails closed", () => {
  const whole = fixture("synthetic-20s.mp4");
  for (const cut of [0, 7, 100, Math.floor(whole.length / 2), whole.length - 1]) {
    const result = checkVideoDurationBytes(whole.subarray(0, cut));
    assert.equal(result.ok, false, `cut at ${cut}`);
    assert.notEqual(!result.ok && result.reason, "too_long");
  }
});

test("non-video bytes labelled as video fail closed", () => {
  const jpegish = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
  assert.equal(checkVideoDurationBytes(jpegish).ok, false);
  assert.equal(checkVideoDurationBytes(new Uint8Array(4096)).ok, false);
});

// ---------------------------------------------------------------------------
// Hand-built ISO BMFF
// ---------------------------------------------------------------------------

const enc = new TextEncoder();
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = concat(...parts);
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(enc.encode(type), 4);
  out.set(body, 8);
  return out;
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
function u32(...values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  values.forEach((v, i) => new DataView(out.buffer).setUint32(i * 4, v >>> 0));
  return out;
}
function u64(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value);
  return out;
}

type Track = {
  handler?: string;
  tkhd?: number;
  mdhdScale?: number;
  mdhd?: number;
  stts?: Array<[number, number]>;
  elst?: number[];
  elstFlags?: number;
  v1?: boolean;
  /** Sample tables to write: "full" (default), "timing-only" (stts alone), or a corruption. */
  samples?:
    | "full"
    | "timing-only"
    | "count-mismatch"
    | "offset-outside"
    | "offset-in-moov"
    | "empty-video-sample"
    | "no-stsd"
    | "stsd-count-overstated"
    | "chunk-description-missing"
    | "chunk-description-zero";
};

function mvhd(scale: number, duration: number | bigint, v1 = false) {
  return v1
    ? box("mvhd", u32(0x0100_0000), u64(0n), u64(0n), u32(scale), u64(BigInt(duration)), new Uint8Array(80))
    : box("mvhd", u32(0), u32(0, 0, scale, Number(duration)), new Uint8Array(80));
}
function sampleCountOf(t: Track) {
  return (t.stts ?? [[20, t.mdhdScale ?? 1000]]).reduce((n, [count]) => n + count, 0);
}
/** `dataAt`: absolute file offset of this track's samples (1 byte each) in mdat. */
function sampleTables(t: Track, dataAt: number): Uint8Array[] {
  const mode = t.samples ?? "full";
  if (mode === "timing-only") return [];
  const count = sampleCountOf(t);
  const stsd = box(
    "stsd",
    u32(0, mode === "stsd-count-overstated" ? 2 : 1),
    box(t.handler === "soun" ? "mp4a" : "avc1", new Uint8Array(8)),
  );
  const sizes =
    mode === "empty-video-sample"
      ? box("stsz", u32(0, 0, count), u32(...Array.from({ length: count }, (_, i) => (i === 0 ? 0 : 1))))
      : box("stsz", u32(0, 1, mode === "count-mismatch" ? count + 1 : count));
  const descriptionIndex = mode === "chunk-description-missing" ? 2 : mode === "chunk-description-zero" ? 0 : 1;
  const stsc = box("stsc", u32(0, 1, 1, count, descriptionIndex));
  const offset = mode === "offset-outside" ? dataAt + 1_000_000 : mode === "offset-in-moov" ? 0 : dataAt;
  const stco = box("stco", u32(0, 1, offset));
  return mode === "no-stsd" ? [sizes, stsc, stco] : [stsd, sizes, stsc, stco];
}
function trak(t: Track, dataAt = 0): Uint8Array {
  const scale = t.mdhdScale ?? 1000;
  const tk = t.v1
    ? box("tkhd", u32(0x0100_0003), u64(0n), u64(0n), u32(1, 0), u64(BigInt(t.tkhd ?? 20000)), new Uint8Array(60))
    : box("tkhd", u32(3), u32(0, 0, 1, 0, t.tkhd ?? 20000), new Uint8Array(60));
  const md = t.v1
    ? box("mdhd", u32(0x0100_0000), u64(0n), u64(0n), u32(scale), u64(BigInt(t.mdhd ?? 20 * scale)), u32(0))
    : box("mdhd", u32(0), u32(0, 0, scale, t.mdhd ?? 20 * scale), u32(0));
  const hd = box("hdlr", u32(0, 0), enc.encode(t.handler ?? "vide"), u32(0, 0, 0), new Uint8Array(1));
  const entries = t.stts ?? [[20, scale]];
  const st = box("stts", u32(0, entries.length), ...entries.map(([n, d]) => u32(n, d)));
  const parts = [tk];
  if (t.elst) {
    parts.push(
      box("edts", box("elst", u32(t.elstFlags ?? 0, t.elst.length), ...t.elst.map((d) => u32(d, 0, 0x0001_0000)))),
    );
  }
  parts.push(box("mdia", md, hd, box("minf", box("stbl", st, ...sampleTables(t, dataAt)))));
  return box("trak", ...parts);
}
function movie(opts: { mvhd?: Uint8Array; tracks?: Track[]; extra?: Uint8Array[]; moovExtra?: Uint8Array[] } = {}) {
  const tracks = opts.tracks ?? [{}];
  const ftyp = box("ftyp", enc.encode("isom"), u32(512), enc.encode("isommp41"));
  const moovWith = (offsets: number[]) =>
    box("moov", opts.mvhd ?? mvhd(1000, 20000), ...tracks.map((t, i) => trak(t, offsets[i])), ...(opts.moovExtra ?? []));
  // Offsets are fixed-width, so the moov length does not depend on their values.
  const mdatPayload = ftyp.length + moovWith(tracks.map(() => 0)).length + 8;
  const offsets: number[] = [];
  let at = mdatPayload;
  for (const t of tracks) {
    offsets.push(at);
    at += sampleCountOf(t);
  }
  return concat(
    ftyp,
    moovWith(offsets),
    box("mdat", new Uint8Array(at - mdatPayload).fill(0x5a)),
    ...(opts.extra ?? []),
  );
}
const reason = (bytes: Uint8Array) => {
  const r = checkVideoDurationBytes(bytes);
  return r.ok ? `ok:${r.seconds}` : r.reason;
};

test("built: exactly 20 s in several timescales is accepted", () => {
  assert.equal(reason(movie()), "ok:20");
  assert.equal(
    reason(movie({ mvhd: mvhd(600, 12000), tracks: [{ tkhd: 12000, mdhdScale: 90000, stts: [[600, 3000]] }] })),
    "ok:20",
  );
  assert.equal(reason(movie({ mvhd: mvhd(1000, 20000, true), tracks: [{ v1: true }] })), "ok:20");
});

test("built: one tick over 20 s is rejected in any declared duration", () => {
  assert.equal(reason(movie({ mvhd: mvhd(600, 12001), tracks: [{ tkhd: 12000 }] })), "too_long");
  assert.equal(reason(movie({ tracks: [{ tkhd: 20001 }] })), "too_long");
  assert.equal(reason(movie({ tracks: [{ mdhdScale: 90000, mdhd: 1_800_001, stts: [[1, 1_800_000]] }] })), "too_long");
  assert.equal(reason(movie({ tracks: [{ stts: [[20, 1000], [1, 1]] }] })), "too_long");
  assert.equal(reason(movie({ tracks: [{}, { handler: "soun", stts: [[21, 1000]], mdhd: 21000 }] })), "too_long");
});

test("built: edit lists count every segment, including leading empty edits and dwells", () => {
  assert.equal(reason(movie({ tracks: [{ elst: [1000, 19000] }] })), "ok:20");
  assert.equal(reason(movie({ tracks: [{ elst: [1000, 19001] }] })), "too_long");
  // An edit list may trim audio padding (e.g. AAC priming) below the audio media length...
  assert.equal(
    reason(movie({ tracks: [{}, { handler: "soun", elst: [20000], mdhd: 20100, stts: [[201, 100]] }] })),
    "ok:20",
  );
  // ...but a video track's own frames always count: an edit list cannot hide video past 20 s.
  assert.equal(reason(movie({ tracks: [{ elst: [20000], mdhd: 20100, stts: [[201, 100]] }] })), "too_long");
  assert.equal(reason(movie({ tracks: [{ elst: [20000], mdhd: 20000, stts: [[201, 100]] }] })), "too_long");
  // ...but never below the movie or track header, which still bound the clip.
  assert.equal(reason(movie({ mvhd: mvhd(1000, 25000), tracks: [{ elst: [20000] }] })), "too_long");
  assert.equal(reason(movie({ tracks: [{ tkhd: 25000, elst: [20000] }] })), "too_long");
});

test("built: repeating, empty or sentinel durations fail closed", () => {
  assert.equal(reason(movie({ tracks: [{ elst: [20000], elstFlags: 1 }] })), "unreadable");
  assert.equal(reason(movie({ tracks: [{ elst: [0] }] })), "no_duration");
  assert.equal(reason(movie({ mvhd: mvhd(1000, 0) })), "no_duration");
  assert.equal(reason(movie({ mvhd: mvhd(1000, 0xffff_ffff) })), "no_duration");
  assert.equal(reason(movie({ mvhd: mvhd(1000, 0xffff_ffff_ffff_ffffn, true) })), "no_duration");
  assert.equal(reason(movie({ mvhd: mvhd(0, 20000) })), "no_duration");
  assert.equal(reason(movie({ tracks: [{ mdhdScale: 0, mdhd: 0, stts: [[1, 1]] }] })), "no_duration");
  assert.equal(reason(movie({ tracks: [{ tkhd: 0xffff_ffff }] })), "no_duration");
  assert.equal(reason(movie({ tracks: [{ mdhd: 0xffff_ffff }] })), "no_duration");
  assert.equal(reason(movie({ tracks: [{ elst: [0xffff_ffff] }] })), "no_duration");
});

test("built: structure that cannot be measured fails closed", () => {
  // No video track.
  assert.equal(reason(movie({ tracks: [{ handler: "soun" }] })), "unreadable");
  // No tracks, no moov, two moovs.
  assert.equal(reason(movie({ tracks: [] })), "unreadable");
  assert.equal(reason(concat(box("ftyp", enc.encode("isom")), box("mdat"))), "unreadable");
  assert.equal(reason(movie({ extra: [box("moov", mvhd(1000, 1000), trak({ tkhd: 1000, mdhd: 1000, stts: [[1, 1000]] }))] })), "unreadable");
  // Fragments, movie extends, compressed header.
  assert.equal(reason(movie({ extra: [box("moof")] })), "fragmented");
  assert.equal(reason(movie({ moovExtra: [box("mvex")] })), "fragmented");
  assert.equal(reason(movie({ moovExtra: [box("cmov")] })), "unreadable");
  // Box sizes that overrun their parent, and a sample table that overstates its entries.
  const overrun = movie();
  new DataView(overrun.buffer).setUint32(0, overrun.length + 1);
  assert.equal(reason(overrun), "unreadable");
  const lying = movie({ tracks: [{ stts: [[20, 1000]] }] });
  const at = Buffer.from(lying).indexOf("stts") + 8;
  new DataView(lying.buffer).setUint32(at, 1_000_000);
  assert.equal(reason(lying), "unreadable");
  // Unsupported full-box version.
  const v2 = movie();
  v2[Buffer.from(v2).indexOf("mvhd") + 4] = 2;
  assert.equal(reason(v2), "unreadable");
});

test("built: the verdict needs stored sample data, not timing alone", () => {
  // Header timing with no sample size or chunk tables (no media in the file).
  assert.equal(reason(movie({ tracks: [{ samples: "timing-only" }] })), "unreadable");
  // An audio track without sample data also fails, even beside a valid video track.
  assert.equal(reason(movie({ tracks: [{}, { handler: "soun", samples: "timing-only" }] })), "unreadable");
  // Timing and size tables that disagree on how many samples exist.
  assert.equal(reason(movie({ tracks: [{ samples: "count-mismatch" }] })), "unreadable");
  // Samples that point outside the file, or into the movie header instead of mdat.
  assert.equal(reason(movie({ tracks: [{ samples: "offset-outside" }] })), "unreadable");
  assert.equal(reason(movie({ tracks: [{ samples: "offset-in-moov" }] })), "unreadable");
  // A zero-byte video frame, and a track with no sample description.
  assert.equal(reason(movie({ tracks: [{ samples: "empty-video-sample" }] })), "unreadable");
  assert.equal(reason(movie({ tracks: [{ samples: "no-stsd" }] })), "unreadable");
  // A sample description count with no matching entry, and chunks that reference
  // a description that does not exist (index 2 of 1, or the invalid index 0).
  assert.equal(reason(movie({ tracks: [{ samples: "stsd-count-overstated" }] })), "unreadable");
  assert.equal(reason(movie({ tracks: [{ samples: "chunk-description-missing" }] })), "unreadable");
  assert.equal(reason(movie({ tracks: [{ samples: "chunk-description-zero" }] })), "unreadable");
  // The mdat itself removed from a real file: offsets no longer land in stored media.
  const real = fixture("synthetic-20s.mp4");
  const at = Buffer.from(real).indexOf("mdat");
  const renamed = real.slice();
  renamed.set(enc.encode("free"), at);
  assert.equal(reason(renamed), "unreadable");
});

// ---------------------------------------------------------------------------
// Stored-object read-back
// ---------------------------------------------------------------------------

function storageReturning(result: { data: Blob | null; error: { message?: string } | null } | Error) {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    storage: {
      from(bucket: string) {
        return {
          async download(path: string) {
            calls.push([bucket, path]);
            if (result instanceof Error) throw result;
            return result;
          },
        };
      },
    },
  };
}
const object = (declaredByteSize: number | null, maxBytes = 52_428_800) => ({
  bucket: "media-private",
  path: "owner/2026/clip.mp4",
  declaredByteSize,
  maxBytes,
});

test("stored check reads the named object and accepts a 20 s file", async () => {
  const bytes = fixture("synthetic-20s.mp4");
  const s = storageReturning({ data: new Blob([bytes]), error: null });
  assert.deepEqual(await verifyStoredVideoDuration(s.storage, object(bytes.length)), { ok: true, seconds: 20, units: 20000, timescale: 1000 });
  assert.deepEqual(s.calls, [["media-private", "owner/2026/clip.mp4"]]);
});

test("stored check rejects a 21 s file as a definite refusal", async () => {
  const bytes = fixture("synthetic-21s.mp4");
  const s = storageReturning({ data: new Blob([bytes]), error: null });
  const result = await verifyStoredVideoDuration(s.storage, object(bytes.length));
  assert.equal(!result.ok && result.verdict, "rejected");
  assert.equal(!result.ok && result.verdict === "rejected" && result.reason, "too_long");
});

test("stored bytes must match the declared size and the separate 50 MiB ceiling", async () => {
  const bytes = fixture("synthetic-20s.mp4");
  for (const [declared, max] of [[bytes.length + 1, 52_428_800], [null, 52_428_800], [bytes.length, bytes.length - 1]] as const) {
    const s = storageReturning({ data: new Blob([bytes]), error: null });
    const result = await verifyStoredVideoDuration(s.storage, object(declared, max));
    assert.equal(!result.ok && result.verdict, "rejected", `declared ${declared} max ${max}`);
    assert.equal(!result.ok && result.verdict === "rejected" && result.reason, "size_mismatch");
  }
});

test("a failed or thrown read is 'unavailable', never accepted and never a definite refusal", async () => {
  for (const r of [{ data: null, error: { message: "Object not found" } }, { data: null, error: null }, new Error("network")]) {
    const s = storageReturning(r);
    const result = await verifyStoredVideoDuration(s.storage, object(10));
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.verdict, "unavailable");
  }
});

test("HERO-80: one movie-timescale tick over 20 s (20000 -> 20001 of 1000) is refused", () => {
  const result = checkVideoDurationBytes(fixture("synthetic-20s-mvhd-plus-1-tick.mp4"));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, "too_long");
  assert.equal(result.seconds, 20.001);
});
