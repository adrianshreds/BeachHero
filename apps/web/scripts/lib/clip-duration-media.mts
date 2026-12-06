import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFile, stat, truncate } from "node:fs/promises";
import { join } from "node:path";

// Media tools get PATH alone: test processes hold local credentials.
const toolEnv = () => ({ PATH: process.env.PATH });

export function hasFixtureMediaTools() {
  const runs = (bin: string, flag: string) => spawnSync(bin, [flag], { stdio: "ignore", env: toolEnv() }).status === 0;
  return ["ffmpeg", "ffprobe"].every((bin) => runs(bin, "-version"))
    && ["bwrap", "prlimit"].every((bin) => runs(bin, "--version"));
}

export const fixtureMediaTools = hasFixtureMediaTools();

export function clipFixture(directory: string, options: {
  name: string; ext: "mp4" | "mov" | "webm"; seconds: number; audioSeconds?: number; recorder?: boolean;
  audioCodec?: "aac" | "alac"; // alac: exact, unpadded terminal packet (default aac)
  // Realistic audio: a tone instead of silence, at a phone-like rate and channel count.
  audio?: { rate: number; channels: 1 | 2; tone: boolean };
  editList?: boolean; // false: no edit list, so priming and padding stay inside the declared duration
}) {
  const { name, ext, seconds, audioSeconds, recorder, audio, editList, audioCodec = "aac" } = options;
  const file = join(directory, `${name}.${ext}`);
  const webm = ext === "webm";
  const result = spawnSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", `color=c=blue:s=64x48:r=25:d=${seconds}`,
    ...(audioSeconds ? ["-f", "lavfi", "-i", audio?.tone
      ? `sine=f=440:r=${audio.rate}:d=${audioSeconds}`
      : `anullsrc=r=${audio?.rate ?? 48000}:cl=${audio?.channels === 2 ? "stereo" : "mono"}:d=${audioSeconds}`,
      ...(audio ? ["-ac", String(audio.channels)] : []),
      "-c:a", webm ? "libopus" : audioCodec] : []),
    "-c:v", webm ? "libvpx" : "libx264", "-threads", "1", ...(editList === false ? ["-use_editlist", "0"] : []),
    ...(webm ? (recorder ? ["-live", "1"] : []) : ["-bf", "0", "-movflags",
      recorder ? "empty_moov+frag_keyframe+default_base_moof" : "faststart"]),
    file,
  ], { encoding: "utf8", timeout: 15_000, env: toolEnv() });
  assert.equal(result.status, 0, "Could not create the synthetic media fixture");
  return file;
}

// Extend the file with an ISO BMFF free box without changing media samples.
export async function padMp4Fixture(path: string, bytes: number) {
  const available = bytes - (await stat(path)).size;
  assert.ok(available >= 8 && available <= 0xffffffff);
  const free = Buffer.alloc(8);
  free.writeUInt32BE(available);
  free.write("free", 4, "ascii");
  await appendFile(path, free);
  await truncate(path, bytes);
}

// Rewrites the durations that a movie file declares (movie header, track headers, media
// headers and edit lists) without touching its samples, to build a file that understates itself.
export function declareMovieSeconds(bytes: Buffer, seconds: number) {
  const out = Buffer.from(bytes);
  const write = (value: number, at: number, wide: boolean) => {
    if (wide) out.writeBigUInt64BE(BigInt(value), at);
    else out.writeUInt32BE(value, at);
  };
  let scale = 0;
  const containers = new Set(["moov", "trak", "edts", "mdia"]);
  const patch = (start: number, end: number) => {
    for (let at = start; at + 8 <= end;) {
      const size = out.readUInt32BE(at);
      const type = out.toString("ascii", at + 4, at + 8);
      assert.ok(size >= 8 && at + size <= end, "Unexpected movie box");
      const body = at + 8;
      const wide = out[body] === 1;
      if (containers.has(type)) patch(body, at + size);
      else if (type === "mvhd") {
        scale = out.readUInt32BE(body + 12 + (wide ? 8 : 0));
        write(Math.round(seconds * scale), body + (wide ? 24 : 16), wide);
      } else if (type === "mdhd") {
        const own = out.readUInt32BE(body + 12 + (wide ? 8 : 0));
        write(Math.round(seconds * own), body + (wide ? 24 : 16), wide);
      } else if (type === "tkhd") write(Math.round(seconds * scale), body + (wide ? 28 : 20), wide);
      else if (type === "elst") {
        for (let entry = 0; entry < out.readUInt32BE(body + 4); entry++) {
          write(Math.round(seconds * scale), body + 8 + entry * (wide ? 20 : 12), wide);
        }
      }
      at += size;
    }
  };
  patch(0, out.length);
  return out;
}
