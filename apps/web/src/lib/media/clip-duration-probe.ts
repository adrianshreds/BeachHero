import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { MAX_CLIP_SECONDS, MAX_CLIP_BYTES } from "./rules.ts";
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
type TrackTiming = {
  track: Track; scale: bigint; numerator: bigint; start: bigint; end: bigint; packets: number; frame: bigint;
};

// AAC and other frame-based audio is coded in whole frames. An encoder rounds the
// last frame up, so its packets can run past the end of the audio that the
// container presents (the edit list and track duration stop at the real end,
// and the first packet is priming that starts before time zero). That unpresented
// tail is always shorter than one frame. It is excused only when the track's own
// declared duration is within the limit, only for audio, only when it is shorter
// than the longest frame the track holds, and never when it exceeds this bound,
// the longest AAC frame at the lowest rate that AAC-LC allows (1024 samples at 8 kHz).
const MAX_AUDIO_FRAME_TAIL = BigInt(128_000_000);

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
    tracks.set(track.index, { track, numerator, scale, start: zero, end: zero, packets: 0, frame: zero });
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
    if (duration && duration > timing.frame) timing.frame = duration;
    timing.packets++;
  }

  for (const { track, numerator, scale, start, end, packets, frame } of tracks.values()) {
    if (!packets || end <= start) throw new Error("Missing playable samples");
    const declared = integer(track.duration_ts);
    const offset = integer(track.start_pts) ?? zero;
    const declaredEnd = declared === null ? null : declared + (offset > zero ? offset : zero);
    let presentedEnd = end;
    if (track.codec_type === "audio" && declaredEnd !== null && declaredEnd > zero && end > declaredEnd) {
      const tail = end - declaredEnd;
      if (tail < frame && toNanoseconds(tail * numerator, scale) <= MAX_AUDIO_FRAME_TAIL) presentedEnd = declaredEnd;
    }
    const packetEnd = toNanoseconds((presentedEnd - start) * numerator, scale);
    if (packetEnd > longest) longest = packetEnd;
    if (declaredEnd !== null) {
      const trackEnd = toNanoseconds(declaredEnd * numerator, scale);
      if (trackEnd > longest) longest = trackEnd;
    }
  }
  return longest;
}

export async function probeClip(contentType: string, legacy = false): Promise<ClipDuration> {
  const mov = contentType === "video/mp4" || contentType === "video/quicktime";
  if (!mov && contentType !== "video/webm") return { ok: false, reason: "unreadable" };
  try {
    const bytes = await readFile("/input");
    if (!bytes.length || bytes.length > MAX_CLIP_BYTES) return { ok: false, reason: "unreadable" };
    const declared = declaredClipDuration(bytes, mov);
    const { stdout, stderr } = await execute("/tools/prlimit", [
      "--as=536870912:536870912", "--cpu=6:6", "--nofile=64:64", "--core=0:0", "--", "/tools/ffprobe",
      "-v", "error", "-protocol_whitelist", "file", "-threads", "1",
      ...(mov ? ["-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0"] : ["-f", "matroska,webm"]),
      "-show_entries", "format=duration:stream=index,codec_type,time_base,start_pts,duration_ts:stream_disposition=attached_pic:packet=stream_index,pts,duration,size",
      "-of", "json", "-i", "/input",
    ], { timeout: 9_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 });
    if (stderr.trim()) return { ok: false, reason: "unreadable" };
    const actual = timeline(JSON.parse(stdout), mov ? zero : declared);
    const duration = actual > declared ? actual : declared;
    if (!legacy && duration > limit) return { ok: false, reason: "too_long" };
    if (actual <= zero || duration > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, reason: "unreadable" };
    return { ok: true, nanoseconds: Number(duration) };
  } catch (error) {
    const code = (error as { code?: string | number }).code;
    return { ok: false, reason: code === undefined || code === 1 ? "unreadable" : "temporary" };
  }
}
