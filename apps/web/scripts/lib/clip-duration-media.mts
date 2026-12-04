import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export const fixtureMediaTools = ["ffmpeg", "ffprobe"].every((bin) =>
  spawnSync(bin, ["-version"], { stdio: "ignore" }).status === 0,
) && ["bwrap", "prlimit"].every((bin) =>
  spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0,
);

export function clipFixture(directory: string, options: {
  name: string; ext: "mp4" | "mov" | "webm"; seconds: number; audioSeconds?: number; recorder?: boolean;
}) {
  const { name, ext, seconds, audioSeconds, recorder } = options;
  const file = join(directory, `${name}.${ext}`);
  const webm = ext === "webm";
  const result = spawnSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", `color=c=blue:s=64x48:r=25:d=${seconds}`,
    ...(audioSeconds ? ["-f", "lavfi", "-i", `anullsrc=r=48000:cl=mono:d=${audioSeconds}`,
      "-c:a", webm ? "libopus" : "aac"] : []),
    "-c:v", webm ? "libvpx" : "libx264", "-threads", "1",
    ...(webm ? (recorder ? ["-live", "1"] : []) : ["-bf", "0", "-movflags",
      recorder ? "empty_moov+frag_keyframe+default_base_moof" : "faststart"]),
    file,
  ], { encoding: "utf8", timeout: 15_000, env: { PATH: process.env.PATH } });
  assert.equal(result.status, 0, "Could not create the synthetic media fixture");
  return file;
}
