import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ClipDuration } from "./clip-duration-probe.ts";
import { MAX_CLIP_SECONDS, MAX_UPLOAD_BYTES } from "./rules.ts";

const execute = promisify(execFile);
const workerFiles = [
  "scripts/measure-clip-worker.mts",
  "src/lib/media/clip-duration-probe.ts",
  "src/lib/media/clip-container.ts",
  "src/lib/media/rules.ts",
];

// Bubblewrap rejects a missing namespace or mount. There is no unsandboxed
// fallback. Only the approved executable files, read-only libraries, worker
// modules, and the one already-verified input are visible to the process.
export async function clipSandboxArgs(input: string) {
  return [
    "--unshare-all", "--unshare-user", "--unshare-net", "--disable-userns",
    "--die-with-parent", "--new-session", "--clearenv", "--setenv", "LANG", "C", "--cap-drop", "ALL",
    "--ro-bind", "/usr/lib", "/usr/lib", "--ro-bind-try", "/usr/lib64", "/usr/lib64",
    "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64",
    "--ro-bind", await realpath(process.execPath), "/tools/node",
    "--ro-bind", "/usr/bin/ffprobe", "/tools/ffprobe",
    "--ro-bind", "/usr/bin/prlimit", "/tools/prlimit",
    ...workerFiles.flatMap((file) => ["--ro-bind", join(process.cwd(), file), `/worker/${file}`]),
    "--ro-bind", input, "/input", "--proc", "/proc", "--dev", "/dev", "--remount-ro", "/proc", "--remount-ro", "/", "--chdir", "/",
    "/tools/prlimit", "--as=1610612736:1610612736", "--cpu=8:8", "--nofile=64:64", "--core=0:0",
    "--", "/tools/node", "--disable-wasm-trap-handler", "--max-old-space-size=96", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
  ];
}

export async function measureClip(bytes: Buffer, contentType: string, signal?: AbortSignal): Promise<ClipDuration> {
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) return { ok: false, reason: "unreadable" };
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "beachhero-clip-"));
    const input = join(dir, "clip");
    await writeFile(input, bytes, { mode: 0o600, signal });
    const { stdout } = await execute("bwrap", [
      ...await clipSandboxArgs(input), "--experimental-strip-types", "/worker/scripts/measure-clip-worker.mts", contentType,
    ], {
      signal, timeout: 12_000, killSignal: "SIGKILL", maxBuffer: 8_192,
      env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
    });
    const result = JSON.parse(stdout);
    if (result?.ok === true && Number.isSafeInteger(result.nanoseconds) &&
        result.nanoseconds > 0 && result.nanoseconds <= MAX_CLIP_SECONDS * 1e9) {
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
