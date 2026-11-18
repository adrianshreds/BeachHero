/**
 * HERO-43: authoritative server-side video duration check on the actual stored
 * bytes. Pure TypeScript ISO BMFF (MP4 / QuickTime MOV) container reader: no
 * ffmpeg/ffprobe, native binary, worker or new hosting capability is needed, so
 * it runs inside the existing Next.js server runtime.
 *
 * Fail closed: anything this reader cannot measure with certainty (fragmented
 * MP4, compressed movie headers, unknown/zero/sentinel durations, truncated or
 * malformed boxes, missing video track) is rejected, never accepted.
 *
 * The measured duration is the LONGEST duration the container declares or
 * implies: the movie header, every track header, every edit list total (every
 * segment, including leading empty edits and dwells) and, for every video
 * track and every track without an edit list, its media header and summed
 * sample durations (`stts`). So a video track can never carry more than 20 s
 * of frames, even hidden behind an edit list. Only non-video (audio) tracks
 * may have their raw media trimmed by an edit list, because encoders use it to
 * hide AAC priming and padding, which is how an exactly 20-second clip with
 * audio still presents as 20 seconds. Repeating edit lists are rejected.
 * Exactly 20 seconds is allowed; anything longer is rejected. Comparisons are
 * exact rationals (BigInt), never floating point.
 *
 * The verdict is tied to the stored media data: every track's timing table
 * must agree with its sample size table, and every sample of every track must
 * map (through `stsc` and `stco`/`co64`) to bytes inside an `mdat` box of the
 * stored file, every declared sample description must be present, and every
 * chunk must reference one of them. Video samples must be non-empty. A header that only declares
 * timing, with no matching sample data, fails closed. This is a container
 * check, not a decode: whether the codec payload itself plays is not proven
 * without a decoder, which the current host does not provide.
 *
 * This module has no runtime imports so the integration suite can load it
 * directly with `node --experimental-strip-types`.
 */

export const MAX_VIDEO_DURATION_SECONDS = 20;

// BigInt() calls instead of literals: the app's tsconfig targets ES2017.
const ZERO = BigInt(0);
const ONE = BigInt(1);
const EIGHT = BigInt(8);

export type VideoDurationRejection =
  | "too_long"
  | "unreadable"
  | "fragmented"
  | "no_duration"
  | "size_mismatch";

export type VideoDurationResult =
  /** units / timescale is the exact longest measured duration (both safe integers when ok). */
  | { ok: true; seconds: number; units: number; timescale: number }
  | { ok: false; reason: VideoDurationRejection; message: string; seconds?: number };

/** One measured duration as an exact fraction of seconds. */
type Rational = { units: bigint; timescale: bigint };

class Unverifiable extends Error {
  readonly reason: Exclude<VideoDurationRejection, "too_long" | "size_mismatch">;
  constructor(reason: Exclude<VideoDurationRejection, "too_long" | "size_mismatch">, detail: string) {
    super(detail);
    this.reason = reason;
  }
}

const TOO_LONG_MESSAGE =
  "Videos must be 20 seconds or less. The stored file is longer, so it was not made ready or published. Trim the clip and upload it again; BeachHero does not trim videos automatically.";
const UNREADABLE_MESSAGE =
  "BeachHero could not confirm this video is 20 seconds or less from the stored file, so it was not made ready or published. Export a new MP4 or MOV of 20 seconds or less and upload it again.";

type Box = { type: string; start: number; payload: number; end: number };

const U32_MAX = BigInt("0xffffffff");
const U64_MAX = BigInt("0xffffffffffffffff");
const MAX_BOXES_PER_LEVEL = 10_000;

function fourcc(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

/** Children of [from, to). Every child must fit exactly; trailing bytes are malformed. */
function readBoxes(bytes: Uint8Array, view: DataView, from: number, to: number): Box[] {
  const boxes: Box[] = [];
  let at = from;
  while (at < to) {
    if (boxes.length >= MAX_BOXES_PER_LEVEL) throw new Unverifiable("unreadable", "too many boxes");
    if (to - at < 8) throw new Unverifiable("unreadable", "truncated box header");
    let size = BigInt(view.getUint32(at));
    const type = fourcc(bytes, at + 4);
    let header = 8;
    if (size === ONE) {
      if (to - at < 16) throw new Unverifiable("unreadable", "truncated large box header");
      size = view.getBigUint64(at + 8);
      header = 16;
    } else if (size === ZERO) {
      size = BigInt(to - at); // extends to the end of the enclosing container
    }
    if (type === "uuid") header += 16;
    if (size < BigInt(header) || size > BigInt(to - at)) {
      throw new Unverifiable("unreadable", `box ${JSON.stringify(type)} size out of range`);
    }
    const end = at + Number(size);
    boxes.push({ type, start: at, payload: at + header, end });
    at = end;
  }
  return boxes;
}

function only(boxes: Box[], type: string, required: true): Box;
function only(boxes: Box[], type: string, required: false): Box | undefined;
function only(boxes: Box[], type: string, required: boolean): Box | undefined {
  const hits = boxes.filter((b) => b.type === type);
  if (hits.length > 1) throw new Unverifiable("unreadable", `duplicate ${type}`);
  if (required && hits.length === 0) throw new Unverifiable("unreadable", `missing ${type}`);
  return hits[0];
}

function need(box: Box, bytes: number) {
  if (box.end - box.payload < bytes) throw new Unverifiable("unreadable", `truncated ${box.type}`);
}

/** Full-box header: version byte + 24-bit flags. Only versions 0 and 1 are defined. */
function version(view: DataView, box: Box): 0 | 1 {
  need(box, 4);
  const v = view.getUint8(box.payload);
  if (v !== 0 && v !== 1) throw new Unverifiable("unreadable", `unsupported ${box.type} version`);
  return v;
}

function positiveDuration(value: bigint, v: 0 | 1, what: string): bigint {
  if (value === ZERO || value === (v === 0 ? U32_MAX : U64_MAX)) {
    throw new Unverifiable("no_duration", `${what} duration is zero or unknown`);
  }
  return value;
}

function positiveTimescale(value: number, what: string): bigint {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Unverifiable("no_duration", `${what} timescale is zero`);
  }
  return BigInt(value);
}

/** mvhd / mdhd share layout up to duration: creation, modification, timescale, duration. */
function headerTimescaleDuration(view: DataView, box: Box): { timescale: number; duration: bigint; v: 0 | 1 } {
  const v = version(view, box);
  const p = box.payload + 4;
  if (v === 1) {
    need(box, 4 + 8 + 8 + 4 + 8);
    return { v, timescale: view.getUint32(p + 16), duration: view.getBigUint64(p + 20) };
  }
  need(box, 4 + 4 + 4 + 4 + 4);
  return { v, timescale: view.getUint32(p + 8), duration: BigInt(view.getUint32(p + 12)) };
}

function readIsoBmffDurations(bytes: Uint8Array): Rational[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const top = readBoxes(bytes, view, 0, bytes.byteLength);
  if (top.some((b) => b.type === "moof" || b.type === "mfra" || b.type === "sidx")) {
    throw new Unverifiable("fragmented", "fragmented MP4");
  }
  const moov = only(top, "moov", true);
  const mdats = top.filter((b) => b.type === "mdat");
  const moovChildren = readBoxes(bytes, view, moov.payload, moov.end);
  if (moovChildren.some((b) => b.type === "mvex")) throw new Unverifiable("fragmented", "movie extends box");
  if (moovChildren.some((b) => b.type === "cmov")) throw new Unverifiable("unreadable", "compressed movie header");

  const mvhd = headerTimescaleDuration(view, only(moovChildren, "mvhd", true));
  const movieScale = positiveTimescale(mvhd.timescale, "movie");
  const out: Rational[] = [
    { units: positiveDuration(mvhd.duration, mvhd.v, "movie"), timescale: movieScale },
  ];

  const traks = moovChildren.filter((b) => b.type === "trak");
  if (traks.length === 0) throw new Unverifiable("unreadable", "no tracks");
  let videoTracks = 0;

  for (const trak of traks) {
    const trakChildren = readBoxes(bytes, view, trak.payload, trak.end);

    const tkhd = only(trakChildren, "tkhd", true);
    const tv = version(view, tkhd);
    need(tkhd, tv === 1 ? 4 + 8 + 8 + 4 + 4 + 8 : 4 + 4 + 4 + 4 + 4 + 4);
    const tkhdDuration =
      tv === 1 ? view.getBigUint64(tkhd.payload + 4 + 24) : BigInt(view.getUint32(tkhd.payload + 4 + 16));
    // A zero track-header duration is common for non-presented tracks; the
    // sentinel "unknown" value is not allowed.
    if (tkhdDuration === (tv === 0 ? U32_MAX : U64_MAX)) {
      throw new Unverifiable("no_duration", "track header duration unknown");
    }
    if (tkhdDuration > ZERO) out.push({ units: tkhdDuration, timescale: movieScale });

    let edited = false;
    const edts = only(trakChildren, "edts", false);
    if (edts) {
      const elst = only(readBoxes(bytes, view, edts.payload, edts.end), "elst", false);
      if (elst) {
        const ev = version(view, elst);
        need(elst, 8);
        // ISO/IEC 14496-12 flag 1: the edit list repeats for the track duration.
        if ((view.getUint32(elst.payload) & 0x00ff_ffff & 1) !== 0) {
          throw new Unverifiable("unreadable", "repeating edit list");
        }
        const count = view.getUint32(elst.payload + 4);
        const entry = ev === 1 ? 20 : 12;
        if (BigInt(count) * BigInt(entry) > BigInt(elst.end - elst.payload - 8)) {
          throw new Unverifiable("unreadable", "edit list truncated");
        }
        let total = ZERO;
        for (let i = 0; i < count; i += 1) {
          const at = elst.payload + 8 + i * entry;
          const seg = ev === 1 ? view.getBigUint64(at) : BigInt(view.getUint32(at));
          if (seg === (ev === 0 ? U32_MAX : U64_MAX)) {
            throw new Unverifiable("no_duration", "edit duration unknown");
          }
          total += seg; // empty edits (media_time -1) and dwells still take screen time
        }
        if (count > 0) {
          if (total === ZERO) throw new Unverifiable("no_duration", "edit list has no duration");
          out.push({ units: total, timescale: movieScale });
          edited = true;
        }
      }
    }

    const mdia = only(trakChildren, "mdia", true);
    const mdiaChildren = readBoxes(bytes, view, mdia.payload, mdia.end);
    const mdhd = headerTimescaleDuration(view, only(mdiaChildren, "mdhd", true));
    const mediaScale = positiveTimescale(mdhd.timescale, "track media");
    if (mdhd.duration === (mdhd.v === 0 ? U32_MAX : U64_MAX)) {
      throw new Unverifiable("no_duration", "media header duration unknown");
    }
    const hdlr = only(mdiaChildren, "hdlr", true);
    need(hdlr, 12);
    const isVideo = fourcc(bytes, hdlr.payload + 8) === "vide";
    if (isVideo) videoTracks += 1;
    // Raw media length counts for video even when an edit list is present.
    const rawCounts = !edited || isVideo;
    if (rawCounts && mdhd.duration > ZERO) out.push({ units: mdhd.duration, timescale: mediaScale });

    const minf = only(mdiaChildren, "minf", true);
    const stbl = only(readBoxes(bytes, view, minf.payload, minf.end), "stbl", true);
    const stblChildren = readBoxes(bytes, view, stbl.payload, stbl.end);
    const stts = only(stblChildren, "stts", true);
    version(view, stts);
    need(stts, 8);
    const entries = view.getUint32(stts.payload + 4);
    if (BigInt(entries) * EIGHT > BigInt(stts.end - stts.payload - 8)) {
      throw new Unverifiable("unreadable", "sample timing table truncated");
    }
    let samples = ZERO;
    let sampleCount = ZERO;
    for (let i = 0; i < entries; i += 1) {
      const at = stts.payload + 8 + i * 8;
      const n = BigInt(view.getUint32(at));
      sampleCount += n;
      samples += n * BigInt(view.getUint32(at + 4));
    }
    if (samples === ZERO && !edited && tkhdDuration === ZERO && mdhd.duration === ZERO) {
      throw new Unverifiable("no_duration", "track has no measurable duration");
    }
    if (rawCounts && samples > ZERO) out.push({ units: samples, timescale: mediaScale });

    checkSampleData(bytes, view, stblChildren, mdats, sampleCount, isVideo);
  }

  if (videoTracks === 0) throw new Unverifiable("unreadable", "no video track");
  return out;
}

/**
 * Every sample the timing table declares must exist as stored bytes: the size
 * table must list the same number of samples, and the chunk map must place
 * each of them inside an `mdat` box of this file. Video samples must be
 * non-empty and a video track must have at least one sample.
 */
function checkSampleData(
  bytes: Uint8Array,
  view: DataView,
  stbl: Box[],
  mdats: Box[],
  timedSamples: bigint,
  isVideo: boolean,
) {
  const bad = (detail: string) => new Unverifiable("unreadable", detail);
  const fileLength = bytes.byteLength;

  // The declared sample descriptions must actually be present, one box each.
  const stsd = only(stbl, "stsd", true);
  version(view, stsd);
  need(stsd, 8);
  const descriptions = view.getUint32(stsd.payload + 4);
  if (descriptions === 0) throw bad("no sample description");
  if (readBoxes(bytes, view, stsd.payload + 8, stsd.end).length !== descriptions) {
    throw bad("sample description count does not match its entries");
  }

  if (stbl.some((b) => b.type === "stz2")) throw bad("compact sample size table not supported");
  const stsz = only(stbl, "stsz", true);
  version(view, stsz);
  need(stsz, 12);
  const constantSize = view.getUint32(stsz.payload + 4);
  const count = view.getUint32(stsz.payload + 8);
  if (BigInt(count) !== timedSamples) throw bad("timing and size tables disagree on sample count");
  if (isVideo && count === 0) throw bad("video track has no samples");
  if (constantSize === 0 && count * 4 > stsz.end - stsz.payload - 12) throw bad("sample size table truncated");
  const sizeAt = (i: number) => view.getUint32(stsz.payload + 12 + i * 4);

  const stco = only(stbl, "stco", false);
  const co64 = only(stbl, "co64", false);
  if (Boolean(stco) === Boolean(co64)) throw bad("chunk offsets missing or duplicated");
  const co = (stco ?? co64) as Box;
  const wide = co === co64;
  version(view, co);
  need(co, 8);
  const chunks = view.getUint32(co.payload + 4);
  if (chunks * (wide ? 8 : 4) > co.end - co.payload - 8) throw bad("chunk offset table truncated");

  const stsc = only(stbl, "stsc", true);
  version(view, stsc);
  need(stsc, 8);
  const runs = view.getUint32(stsc.payload + 4);
  if (runs * 12 > stsc.end - stsc.payload - 8) throw bad("sample-to-chunk table truncated");
  if (count > 0 && (runs === 0 || chunks === 0)) throw bad("samples are not mapped to chunks");
  const runFirst = (r: number) => view.getUint32(stsc.payload + 8 + r * 12);
  const runPerChunk = (r: number) => view.getUint32(stsc.payload + 12 + r * 12);
  if (runs > 0 && runFirst(0) !== 1) throw bad("sample-to-chunk table does not start at chunk 1");
  // Every run must point at a sample description that exists (1-based).
  for (let r = 0; r < runs; r += 1) {
    const index = view.getUint32(stsc.payload + 16 + r * 12);
    if (index < 1 || index > descriptions) throw bad("chunk references a missing sample description");
  }

  const inMdat = (from: number, length: number) =>
    mdats.some((m) => from >= m.payload && length <= m.end - from);

  let sample = 0;
  let run = 0;
  for (let chunk = 1; chunk <= chunks; chunk += 1) {
    while (run + 1 < runs && runFirst(run + 1) <= chunk) {
      if (runFirst(run + 1) <= runFirst(run)) throw bad("sample-to-chunk table out of order");
      run += 1;
    }
    const perChunk = runPerChunk(run);
    if (perChunk === 0 || perChunk > count - sample) throw bad("chunk map does not match the sample count");
    const rawOffset = wide
      ? view.getBigUint64(co.payload + 8 + (chunk - 1) * 8)
      : BigInt(view.getUint32(co.payload + 8 + (chunk - 1) * 4));
    if (rawOffset > BigInt(fileLength)) throw bad("chunk offset outside the file");
    const offset = Number(rawOffset);
    let length = 0;
    if (constantSize !== 0) {
      if (BigInt(perChunk) * BigInt(constantSize) > BigInt(fileLength)) throw bad("chunk outside the file");
      length = perChunk * constantSize;
    } else {
      for (let j = 0; j < perChunk; j += 1) {
        const size = sizeAt(sample + j);
        if (isVideo && size === 0) throw bad("empty video sample");
        length += size;
        if (length > fileLength) throw bad("chunk outside the file");
      }
    }
    if (!inMdat(offset, length)) throw bad("sample data is not stored in the file");
    sample += perChunk;
  }
  if (sample !== count) throw bad("chunk map does not cover every sample");
}

/** a/b > c/d without floating point. */
function greater(a: Rational, b: Rational): boolean {
  return a.units * b.timescale > b.units * a.timescale;
}

/**
 * Measure the stored bytes of an MP4/MOV and enforce the 20-second limit.
 * Pass the exact bytes read back from Storage, never client-reported metadata.
 */
export function checkVideoDurationBytes(bytes: Uint8Array): VideoDurationResult {
  let durations: Rational[];
  try {
    durations = readIsoBmffDurations(bytes);
  } catch (error) {
    const reason = error instanceof Unverifiable ? error.reason : "unreadable";
    return { ok: false, reason, message: UNREADABLE_MESSAGE };
  }
  let longest = durations[0];
  for (const d of durations) if (greater(d, longest)) longest = d;
  const seconds = Number(longest.units) / Number(longest.timescale);
  const limit: Rational = { units: BigInt(MAX_VIDEO_DURATION_SECONDS), timescale: ONE };
  if (greater(longest, limit)) {
    return { ok: false, reason: "too_long", message: TOO_LONG_MESSAGE, seconds };
  }
  return { ok: true, seconds, units: Number(longest.units), timescale: Number(longest.timescale) };
}

/** Minimal shape of the Supabase Storage client this check reads through. */
export type StorageDownloader = {
  from(bucket: string): {
    download(path: string): Promise<{ data: Blob | null; error: { message?: string } | null }>;
  };
};

export type StoredVideoCheck =
  | { ok: true; seconds: number; units: number; timescale: number }
  /** The stored bytes were read and are definitely not acceptable. */
  | { ok: false; verdict: "rejected"; reason: VideoDurationRejection; message: string }
  /** The bytes could not be read right now; nothing was decided, retry is safe. */
  | { ok: false; verdict: "unavailable"; message: string };

/**
 * Read the actual stored object back from Storage and check it. The byte count
 * must equal the reservation's declared size and stay within the separate
 * 50 MiB ceiling before any parsing happens.
 */
export async function verifyStoredVideoDuration(
  storage: StorageDownloader,
  object: { bucket: string; path: string; declaredByteSize: number | null; maxBytes: number },
): Promise<StoredVideoCheck> {
  const unavailable: StoredVideoCheck = {
    ok: false,
    verdict: "unavailable",
    message:
      "BeachHero could not read the stored video back to check its length, so nothing changed. Try again in a moment; the file will not be uploaded again.",
  };
  let bytes: Uint8Array;
  try {
    const { data, error } = await storage.from(object.bucket).download(object.path);
    if (error || !data) return unavailable;
    bytes = new Uint8Array(await data.arrayBuffer());
  } catch {
    return unavailable;
  }
  if (
    object.declaredByteSize === null ||
    !Number.isSafeInteger(object.declaredByteSize) ||
    bytes.byteLength !== object.declaredByteSize ||
    bytes.byteLength > object.maxBytes
  ) {
    return {
      ok: false,
      verdict: "rejected",
      reason: "size_mismatch",
      message: UNREADABLE_MESSAGE,
    };
  }
  const result = checkVideoDurationBytes(bytes);
  if (result.ok) return result;
  return { ok: false, verdict: "rejected", reason: result.reason, message: result.message };
}
