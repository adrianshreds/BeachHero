import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PreviewLaunchError } from "./preview-launch-policy.mts";

export class PreviewLaunchInterrupted extends Error {}

const networkLabel = "com.beachhero.preview.project";
const queryTimeout = 5_000;
const stopTimeout = 15_000;

export type PreviewScope = { project: string; network: string; privateDir: string };
export type PreviewRuntime = {
  name: "app" | "bridge";
  child: Pick<ChildProcess, "kill" | "unref" | "pid">;
  exited: Promise<void>;
  hasExited: () => boolean;
};

type CreationState = "idle" | "pending" | "complete";
export type PreviewResources = {
  runtimes: PreviewRuntime[];
  network: CreationState;
  stack: CreationState;
};

type CleanupCommands = {
  docker: (args: string[], label: string, timeout: number) => Promise<string>;
  cli: (args: string[], label: string, timeout: number) => Promise<string>;
  remove: (path: string, recursive: boolean) => Promise<void>;
};

export const previewNetworkLabel = (project: string) => `${networkLabel}=${project}`;

async function waitForExit(runtime: PreviewRuntime, timeout: number) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      runtime.exited.then(() => true),
      delay(timeout, false, { signal: timer.signal }),
    ]);
  } finally {
    timer.abort();
  }
}

async function stopRuntime(runtime: PreviewRuntime) {
  if (runtime.hasExited()) return;
  runtime.child.kill("SIGTERM");
  if (await waitForExit(runtime, 2_000)) return;
  if (!runtime.hasExited()) runtime.child.kill("SIGKILL");
  if (!await waitForExit(runtime, 1_000)) throw new Error("Runtime exit was not confirmed");
}

function ownedNetwork(output: string, network: string) {
  if (!output.trim()) return null;
  const [id, name, ...rest] = output.trim().split("|");
  if (!/^[0-9a-f]{64}$/.test(id) || name !== network || rest.length) {
    throw new Error("Unexpected network metadata");
  }
  return id;
}

function resourceNames(output: string, project: string) {
  const names = output.trim().split("\n").filter(Boolean);
  if (names.some((name) => !/^supabase_[a-zA-Z0-9_-]+$/.test(name) || !name.endsWith(`_${project}`))) {
    throw new Error("Unexpected project resource metadata");
  }
  return names;
}

export async function cleanupPreview(scope: PreviewScope, resources: PreviewResources, commands: CleanupCommands) {
  const { project, network, privateDir } = scope;
  const problems: string[] = [];
  const survivors: string[] = [];
  const attempt = async <T,>(work: () => Promise<T>, problem: string) => {
    try {
      return await work();
    } catch {
      problems.push(problem);
      return undefined;
    }
  };

  await Promise.all(resources.runtimes.map(async (runtime) => {
    await stopRuntime(runtime).catch(() => undefined);
    if (!runtime.hasExited()) {
      runtime.child.unref();
      survivors.push(`${runtime.name} process state unknown${runtime.child.pid ? ` (PID ${runtime.child.pid})` : ""}`);
    }
  }));

  if (resources.stack !== "idle") {
    await attempt(() => commands.cli(["stop", "--project-id", project, "--no-backup"], "Disposable project cleanup", stopTimeout),
      "Supabase project stop failed or timed out");
  }

  const findNetwork = async () => ownedNetwork(await commands.docker([
    "network", "ls", "--no-trunc", "--filter", `label=${previewNetworkLabel(project)}`,
    "--format", "{{.ID}}|{{.Name}}",
  ], "Owned network lookup", queryTimeout), network);
  if (resources.network !== "idle") {
    const id = await attempt(findNetwork, "Could not verify network ownership for removal");
    if (id) {
      await attempt(() => commands.docker(["network", "rm", id], "Dedicated network cleanup", queryTimeout),
        "Docker network removal failed or timed out");
    }
  }

  const label = `label=com.supabase.cli.project=${project}`;
  const inspect = async (kind: "container" | "volume") => {
    try {
      const names = resourceNames(await commands.docker([
        kind, "ls", ...(kind === "container" ? ["--all"] : []),
        "--filter", label, "--format", kind === "volume" ? "{{.Name}}" : "{{.Names}}",
      ], `Project ${kind} lookup`, queryTimeout), project);
      return names.length ? `Remaining Docker ${kind}s ${names.join(", ")}` : null;
    } catch {
      return `Docker ${kind}s unknown`;
    }
  };
  const inventory = await Promise.all([
    resources.stack !== "idle" ? inspect("container") : null,
    resources.stack !== "idle" ? inspect("volume") : null,
    resources.network !== "idle"
      ? findNetwork().then((id) => id ? `Remaining Docker network ${network}` : null, () => "Docker network state unknown")
      : null,
  ]);
  survivors.push(...inventory.filter((state): state is string => state !== null));
  // Docker can finish an in-flight creation after its CLI was interrupted.
  if (resources.network === "pending" || resources.stack === "pending") {
    survivors.push("Creation was interrupted or failed. Later Docker resource state is unknown.");
  }

  // Keep the project config for recovery if a resource survived or could not
  // be checked. Remove the transient app credentials in either case.
  await attempt(() => commands.remove(join(privateDir, "app.env"), false), "Could not remove the private app environment file");
  if (!problems.length && !survivors.length) {
    await attempt(() => commands.remove(privateDir, true), "Could not remove the private work directory");
  }
  if (problems.length && !survivors.length && resources.network !== "idle") {
    survivors.push("Docker inventory confirmed removal of the scoped resources");
  }
  return [...problems, ...survivors];
}

export function previewErrorMessage(error: unknown) {
  return error instanceof PreviewLaunchError ? error.message : "Local preview startup failed";
}

export async function runWithPreviewCleanup(
  scope: PreviewScope, start: () => Promise<void>, cleanup: () => Promise<string[]>, report: (line: string) => void,
) {
  let failed = false;
  try {
    await start();
  } catch (error) {
    if (!(error instanceof PreviewLaunchInterrupted)) {
      failed = true;
      report(previewErrorMessage(error));
    }
  }
  const problems = await cleanup().catch(() => ["Unexpected cleanup failure. Resource state unknown."]);
  if (problems.length) {
    failed = true;
    report(`Cleanup incomplete for project ${scope.project} on network ${scope.network}`);
    for (const problem of problems) report(problem);
    report(`Private recovery directory ${scope.privateDir}`);
  }
  return failed ? 1 : 0;
}
