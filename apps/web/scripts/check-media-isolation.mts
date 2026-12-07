// Fails loudly when this machine cannot run the isolated clip verifier. It uses
// the application's own sandbox arguments and never relaxes them. Run from
// apps/web.
import { spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clipSandboxArgs, encodePublicClip, measureClip } from "../src/lib/media/clip-duration.ts";
import { clipFixture, fixtureMediaTools } from "./lib/clip-duration-media.mts";
import { sanitizeLine } from "./lib/diagnostics.mts";

function fail(reason: string): never {
  console.error(`::error::Clip verification cannot run here. ${reason}`);
  process.exit(1);
}

if (!fixtureMediaTools) fail("Install ffmpeg, ffprobe, bubblewrap (bwrap) and prlimit.");
// The sandbox mounts these two fixed paths.
for (const tool of ["/usr/bin/ffmpeg", "/usr/bin/ffprobe", "/usr/bin/prlimit"]) {
  try {
    accessSync(tool, constants.X_OK);
  } catch {
    fail(`${tool} is required.`);
  }
}

const directory = await mkdtemp(join(tmpdir(), "beachhero-isolation-check-"));
try {
  for (const [ext, contentType] of [["mp4", "video/mp4"], ["webm", "video/webm"]] as const) {
    const bytes = await readFile(clipFixture(directory, { name: "check", ext, seconds: 1 }));
    const result = await measureClip(bytes, contentType);
    if (result.ok && result.nanoseconds === 1_000_000_000) {
      if (!await encodePublicClip(bytes, contentType, result.nanoseconds)) {
        fail(`The isolated ${ext} public rendition could not be encoded.`);
      }
      continue;
    }

    // Repeat the two stages directly to name the one the host refuses.
    const input = join(directory, "input");
    await writeFile(input, bytes);
    const probe = spawnSync("bwrap", [...await clipSandboxArgs(input), "-e",
      "require('node:child_process').execFileSync('/tools/ffprobe', ['-version'], { stdio: ['ignore', 'ignore', 'inherit'] })",
    ], { encoding: "utf8", timeout: 10_000, env: { PATH: process.env.PATH } });
    let restriction = "";
    try {
      restriction = ` kernel.apparmor_restrict_unprivileged_userns=${
        readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim()}.`;
    } catch {
      // Only AppArmor kernels expose this setting.
    }
    console.error((probe.stderr ?? "").slice(0, 2_000).split("\n").map(sanitizeLine).join("\n"));
    await rm(directory, { recursive: true, force: true });
    fail(`${ext} measurement returned ${JSON.stringify(result)}; sandbox exit ${probe.status}.${restriction}`);
  }
  console.log("The isolated worker verified and encoded synthetic MP4 and WebM clips");
} finally {
  await rm(directory, { recursive: true, force: true });
}
