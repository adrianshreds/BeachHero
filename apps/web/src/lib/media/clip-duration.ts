import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ClipDuration } from "./clip-duration-probe.ts";
import { MAX_CLIP_SECONDS, MAX_CLIP_BYTES } from "./rules.ts";

const execute = promisify(execFile);
const workerFiles = [
  "scripts/measure-clip-worker.mts",
  "src/lib/media/clip-duration-probe.ts",
  "src/lib/media/clip-container.ts",
  "src/lib/media/rules.ts",
];

const multiarch: Partial<Record<NodeJS.Architecture, string>> = {
  x64: "x86_64-linux-gnu", arm64: "aarch64-linux-gnu",
};

// Debian and Ubuntu reach these two ffprobe libraries through links in
// /etc/alternatives. Recreate only those links inside the sandbox, and only
// when they lead back into its read-only /usr/lib. No host path is added.
export async function alternativeLibraryArgs(directory: string, alternatives = "/etc/alternatives", mounted = "/usr/lib/") {
  const args: string[] = [];
  for (const name of ["libblas.so.3", "liblapack.so.3"]) {
    try {
      const library = join(/*turbopackIgnore: true*/ directory, name);
      const link = await readlink(library);
      if (dirname(link) !== alternatives) continue;
      const target = await realpath(/*turbopackIgnore: true*/ library);
      if (target.startsWith(mounted)) args.push("--symlink", target, link);
    } catch {
      // Not present or not a link. If ffprobe needs it, verification still fails.
    }
  }
  return args;
}

// Bubblewrap rejects a missing namespace or mount. There is no unsandboxed
// fallback. Only the approved executable files, read-only libraries, worker
// modules, and the one already-verified input are visible to the process.
async function sandboxFiles(input: string) {
  const triplet = multiarch[process.arch];
  return [
    "--unshare-all", "--unshare-user", "--unshare-net", "--disable-userns",
    "--die-with-parent", "--new-session", "--clearenv", "--setenv", "LANG", "C", "--cap-drop", "ALL",
    "--ro-bind", "/usr/lib", "/usr/lib", "--ro-bind-try", "/usr/lib64", "/usr/lib64",
    "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64",
    ...(triplet ? await alternativeLibraryArgs(join("/usr/lib", triplet)) : []),
    "--ro-bind", "/usr/bin/prlimit", "/tools/prlimit",
    "--ro-bind", input, "/input",
  ];
}

const sandboxRoot = ["--proc", "/proc", "--dev", "/dev", "--remount-ro", "/proc", "--remount-ro", "/", "--chdir", "/"];

export async function clipSandboxArgs(input: string) {
  return [
    ...await sandboxFiles(input),
    ...workerFiles.flatMap((file) => ["--ro-bind", join(/*turbopackIgnore: true*/ process.cwd(), file), `/worker/${file}`]),
    "--ro-bind", await realpath(process.execPath), "/tools/node",
    "--ro-bind", "/usr/bin/ffprobe", "/tools/ffprobe",
    ...sandboxRoot,
    "/tools/prlimit", "--as=2147483648:2147483648", "--cpu=8:8", "--nofile=64:64", "--core=0:0",
    // Node 22 needs address space for both its V8 pool and the WASM TypeScript
    // loader. Use one V8 worker thread so both fit inside the sandbox limit.
    "--", "/tools/node", "--v8-pool-size=1", "--disable-wasm-trap-handler",
    "--max-old-space-size=96", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
  ];
}

export async function measureClip(
  bytes: Buffer, contentType: string, signal?: AbortSignal, legacy = false,
): Promise<ClipDuration> {
  if (!bytes.length || bytes.length > MAX_CLIP_BYTES) return { ok: false, reason: "unreadable" };
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "beachhero-clip-"));
    const input = join(dir, "clip");
    await writeFile(input, bytes, { mode: 0o600, signal });
    const { stdout } = await execute("bwrap", [
      ...await clipSandboxArgs(input), "--experimental-strip-types", "/worker/scripts/measure-clip-worker.mts",
      contentType, ...(legacy ? ["legacy"] : []),
    ], {
      signal, timeout: 12_000, killSignal: "SIGKILL", maxBuffer: 8_192,
      env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
    });
    const result = JSON.parse(stdout);
    if (result?.ok === true && Number.isSafeInteger(result.nanoseconds) &&
        result.nanoseconds > 0 && (legacy || result.nanoseconds <= MAX_CLIP_SECONDS * 1e9)) {
      return { ok: true, nanoseconds: result.nanoseconds };
    }
    if (result?.ok === false && (result.reason === "too_long" || result.reason === "unreadable")) {
      return { ok: false, reason: result.reason };
    }
    return { ok: false, reason: "temporary" };
  } catch {
    return { ok: false, reason: "temporary" };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}


// Re-encode only the main video and first audio stream in a sealed namespace.
// The input cannot reference other files or the network and only the output
// subdirectory is writable. FFmpeg applies camera rotation to the pixels.
export async function encodePublicClip(
  bytes: Buffer, contentType: string, durationNs: number, signal?: AbortSignal,
) {
  const webm = contentType === "video/webm";
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), "beachhero-public-clip-"));
    const input = join(directory, "source");
    const output = join(directory, "output");
    const clip = join(output, "public.mp4");
    await mkdir(output, { mode: 0o700 });
    await writeFile(input, bytes, { mode: 0o600, signal });
    await execute("bwrap", [
      ...await sandboxFiles(input),
      "--ro-bind", "/usr/bin/ffmpeg", "/tools/ffmpeg",
      "--bind", output, "/output",
      ...sandboxRoot,
      "/tools/prlimit", "--as=1610612736:1610612736", "--cpu=45:45", "--nofile=64:64", "--core=0:0",
      `--fsize=${MAX_CLIP_BYTES}:${MAX_CLIP_BYTES}`,
      "--", "/tools/ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-xerror",
      "-protocol_whitelist", "file", "-threads", "1", "-max_pixels", "64000000",
      ...(webm ? ["-f", "matroska,webm"] : ["-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0"]),
      "-i", "/input",
      "-map", "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_metadata:s", "-1",
      "-map_chapters", "-1",
      "-filter_threads", "1", "-vf",
      "scale='min(iw,1920)':'min(ih,1920)':force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,sidedata=mode=delete",
      "-c:v", "libx264", "-threads", "1", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
      "-bsf:v", "filter_units=remove_types=6",
      "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "160k",
      "-t", (durationNs / 1e9).toFixed(9), "-movflags", "+faststart",
      "-f", "mp4", "/output/public.mp4",
    ], { signal, timeout: 75_000, killSignal: "SIGKILL", maxBuffer: 8192, env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV } });
    const outputSize = (await stat(clip)).size;
    if (outputSize < 1 || outputSize > MAX_CLIP_BYTES) return null;
    return await readFile(clip, { signal });
  } catch {
    return null;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
