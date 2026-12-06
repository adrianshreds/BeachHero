import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  name: string; ext: "mp4" | "mov" | "webm"; seconds: number; audioSeconds?: number; audioCodec?: "aac" | "alac"; recorder?: boolean;
}) {
  const { name, ext, seconds, audioSeconds, audioCodec = "aac", recorder } = options;
  const file = join(directory, `${name}.${ext}`);
  const webm = ext === "webm";
  const result = spawnSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", `color=c=blue:s=64x48:r=25:d=${seconds}`,
    ...(audioSeconds ? ["-f", "lavfi", "-i", `anullsrc=r=48000:cl=mono:d=${audioSeconds}`,
      "-c:a", webm ? "libopus" : audioCodec] : []),
    "-c:v", webm ? "libvpx" : "libx264", "-threads", "1",
    ...(webm ? (recorder ? ["-live", "1"] : []) : ["-bf", "0", "-movflags",
      recorder ? "empty_moov+frag_keyframe+default_base_moof" : "faststart"]),
    file,
  ], { encoding: "utf8", timeout: 15_000, env: toolEnv() });
  assert.equal(result.status, 0, "Could not create the synthetic media fixture");
  return file;
}
