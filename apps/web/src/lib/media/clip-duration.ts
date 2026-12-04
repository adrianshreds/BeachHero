import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { MAX_CLIP_SECONDS, MAX_UPLOAD_BYTES } from "./rules.ts";
import { declaredClipDuration, toNanoseconds } from "./clip-container.ts";

const execute = promisify(execFile);
const zero = BigInt(0);
const nanos = BigInt(1_000_000_000);
const limit = BigInt(MAX_CLIP_SECONDS) * nanos;

export type ClipDuration =
  | { ok: true; nanoseconds: number }
  | { ok: false; reason: "too_long" | "unreadable" | "temporary" };

function integer(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d{1,19}$/.test(value)) return BigInt(value);
  return null;
}

type Track = {
  index: number;
  codec_type: string;
  time_base: string;
  start_pts?: string | number;
  duration_ts?: string | number;
  disposition?: { attached_pic?: number };
};
type Packet = { stream_index: number; pts?: string | number; duration?: string | number; size?: string };
type TrackTiming = { track: Track; scale: bigint; numerator: bigint; start: bigint; end: bigint; packets: number };

function timeline(
  data: { format?: { duration?: string }; streams?: Track[]; packets?: Packet[] },
  webmEnd: bigint,
) {
  let longest = zero;
  const container = data.format?.duration;
  if (container !== undefined && container !== "N/A") {
    if (!/^\d{1,10}(\.\d{1,9})?$/.test(container)) throw new Error("Invalid container duration");
    const [seconds, fraction = ""] = container.split(".");
    longest = BigInt(seconds) * nanos + BigInt(fraction.padEnd(9, "0"));
  }

  const tracks = new Map<number, TrackTiming>();
  for (const track of data.streams ?? []) {
    if (track.disposition?.attached_pic || !["video", "audio"].includes(track.codec_type)) continue;
    const [numerator, scale] = track.time_base.split("/").map(integer);
    if (!numerator || !scale || numerator < zero || scale < zero) throw new Error("Invalid media clock");
    tracks.set(track.index, { track, numerator, scale, start: zero, end: zero, packets: 0 });
  }
  if (![...tracks.values()].some(({ track }) => track.codec_type === "video")) throw new Error("Missing video");

  for (const packet of data.packets ?? []) {
    const timing = tracks.get(packet.stream_index);
    if (!timing) continue;
    const pts = integer(packet.pts);
    if (pts === null || (integer(packet.size) ?? zero) <= zero) throw new Error("Invalid media sample");
    const duration = integer(packet.duration);
    // WebM recorder frames can omit BlockDuration. In that case consecutive
    // timestamps and an explicit Segment Duration bound the presentation.
    if (duration === null || duration <= zero) {
      if (timing.track.codec_type !== "video" || webmEnd <= zero ||
          toNanoseconds(pts * timing.numerator, timing.scale) > webmEnd) {
        throw new Error("Missing media sample timing");
      }
    }
    if (timing.track.codec_type === "video" && pts < timing.start) timing.start = pts;
    const end = pts + (duration && duration > zero ? duration : zero);
    if (end > timing.end) timing.end = end;
    timing.packets++;
  }

  for (const { track, numerator, scale, start, end, packets } of tracks.values()) {
    if (!packets || end <= start) throw new Error("Missing playable samples");
    const packetEnd = toNanoseconds((end - start) * numerator, scale);
    if (packetEnd > longest) longest = packetEnd;
    const declared = integer(track.duration_ts);
    const offset = integer(track.start_pts) ?? zero;
    if (declared !== null) {
      const trackEnd = toNanoseconds((declared + (offset > zero ? offset : zero)) * numerator, scale);
      if (trackEnd > longest) longest = trackEnd;
    }
  }
  return longest;
}

export async function measureClip(bytes: Buffer, contentType: string): Promise<ClipDuration> {
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) return { ok: false, reason: "unreadable" };
  const mov = contentType === "video/mp4" || contentType === "video/quicktime";
  if (!mov && contentType !== "video/webm") return { ok: false, reason: "unreadable" };

  let dir: string | undefined;
  try {
    const declared = declaredClipDuration(bytes, mov);
    dir = await mkdtemp(join(tmpdir(), "beachhero-clip-"));
    const input = join(dir, "clip");
    await writeFile(input, bytes, { mode: 0o600 });
    const { stdout, stderr } = await execute("ffprobe", [
      "-v", "error", "-protocol_whitelist", "file",
      ...(mov ? ["-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0"] : ["-f", "matroska,webm"]),
      "-show_entries", "format=duration:stream=index,codec_type,time_base,start_pts,duration_ts:stream_disposition=attached_pic:packet=stream_index,pts,duration,size",
      "-of", "json", "-i", input,
    ], {
      timeout: 12_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024,
      env: { PATH: process.env.PATH, LANG: "C", NODE_ENV: process.env.NODE_ENV },
    });
    if (stderr.trim()) return { ok: false, reason: "unreadable" };
    const actual = timeline(JSON.parse(stdout), mov ? zero : declared);
    if (actual > limit || declared > limit) return { ok: false, reason: "too_long" };
    if (actual <= zero) return { ok: false, reason: "unreadable" };
    return { ok: true, nanoseconds: Number(actual > declared ? actual : declared) };
  } catch (error) {
    // Exit status 1 is ffprobe's ordinary invalid-input outcome. Missing
    // binaries, I/O failures and interrupted probes can be retried.
    const code = (error as { code?: string | number }).code;
    return { ok: false, reason: code === undefined || code === 1 ? "unreadable" : "temporary" };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
