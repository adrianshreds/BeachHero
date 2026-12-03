import assert from "node:assert/strict";
import { test } from "node:test";
import { PreviewLaunchError } from "./lib/preview-launch-policy.mts";
import {
  cleanupPreview, PreviewLaunchInterrupted, previewNetworkLabel, runWithPreviewCleanup, type PreviewResources, type PreviewRuntime,
} from "./lib/preview-launch-cleanup.mts";

const scope = {
  project: "bhpreview001122334455",
  network: "bhpreview001122334455-loopback",
  privateDir: "/tmp/fake-beachhero-preview",
};
const networkId = "a".repeat(64);
const networkRow = `${networkId}|${scope.network}\n`;
const ownedFilter = `label=${previewNetworkLabel(scope.project)}`;
const projectFilter = `label=com.supabase.cli.project=${scope.project}`;
const resources: PreviewResources = { runtimes: [], stack: "complete", network: "complete" };

test("startup error remains first when scoped stop and network removal fail", async () => {
  const report: string[] = [];
  const actions: string[] = [];
  const exit = await runWithPreviewCleanup(scope, async () => {
    throw new PreviewLaunchError("Synthetic setup failed");
  }, () => cleanupPreview(scope, resources, {
    async cli(args, _label, timeout) {
      assert.deepEqual(args, ["stop", "--project-id", scope.project, "--no-backup"]);
      assert.equal(timeout, 15_000);
      actions.push("stop");
      throw new Error("Simulated command failure");
    },
    async docker(args, _label, timeout) {
      assert.equal(timeout, 5_000);
      const action = args.slice(0, 2).join(" ");
      actions.push(action);
      switch (action) {
        case "network ls":
          assert.ok(args.includes(ownedFilter));
          return networkRow;
        case "network rm":
          assert.deepEqual(args, ["network", "rm", networkId]);
          throw new Error("Simulated network removal failure");
        case "container ls":
          assert.ok(args.includes(projectFilter));
          return `supabase_db_${scope.project}\n`;
        case "volume ls":
          assert.ok(args.includes(projectFilter));
          throw new Error("Simulated inventory timeout");
        default:
          assert.fail("An unscoped command was called");
      }
    },
    async remove(path, recursive) {
      assert.equal(path, `${scope.privateDir}/app.env`);
      assert.equal(recursive, false);
      actions.push("remove app environment");
    },
  }), (line) => report.push(line));

  assert.equal(exit, 1);
  assert.deepEqual(actions, ["stop", "network ls", "network rm", "container ls", "volume ls", "network ls", "remove app environment"]);
  assert.deepEqual(report, [
    "Synthetic setup failed",
    `Cleanup incomplete for project ${scope.project} on network ${scope.network}`,
    "Supabase project stop failed or timed out",
    "Docker network removal failed or timed out",
    `Remaining Docker containers supabase_db_${scope.project}`,
    "Docker volumes unknown",
    `Remaining Docker network ${scope.network}`,
    `Private recovery directory ${scope.privateDir}`,
  ]);
});

test("partial network creation never removes a network whose ownership is uncertain", async () => {
  const lookups: string[][] = [];
  const notes = await cleanupPreview(scope, { ...resources, stack: "idle", network: "pending" }, {
    async cli() {
      assert.fail("No project startup took place");
    },
    async docker(args) {
      assert.deepEqual(args.slice(0, 2), ["network", "ls"]);
      assert.ok(args.includes(ownedFilter));
      lookups.push(args);
      return `${networkId}|some-other-network`;
    },
    async remove(path, recursive) {
      assert.equal(path, `${scope.privateDir}/app.env`);
      assert.equal(recursive, false);
    },
  });
  assert.equal(lookups.length, 2);
  assert.deepEqual(notes, [
    "Could not verify network ownership for removal",
    "Docker network state unknown",
    "Creation was interrupted or failed. Later Docker resource state is unknown.",
  ]);
});

test("interrupted preview escalates a stalled runtime and removes only its verified resources", async () => {
  const report: string[] = [];
  const signals: string[] = [];
  const files: string[] = [];
  let exited = false;
  let settleRuntime: () => void = () => assert.fail("Missing exit waiter");
  const runtime: PreviewRuntime = {
    name: "app",
    child: {
      pid: 1234,
      kill(signal) {
        signals.push(String(signal));
        if (signal === "SIGKILL") {
          exited = true;
          settleRuntime();
        }
        return true;
      },
      unref() {
        assert.fail("The runtime's exit is known");
      },
    },
    exited: new Promise<void>((resolve) => { settleRuntime = resolve; }),
    hasExited: () => exited,
  };
  let networkPresent = true;
  const exit = await runWithPreviewCleanup(scope, async () => {
    throw new PreviewLaunchInterrupted();
  }, () => cleanupPreview(scope, { ...resources, runtimes: [runtime] }, {
    async cli(args) {
      assert.deepEqual(args, ["stop", "--project-id", scope.project, "--no-backup"]);
      return "";
    },
    async docker(args) {
      if (args[0] === "network" && args[1] === "ls") {
        assert.ok(args.includes(ownedFilter));
        return networkPresent ? networkRow : "";
      }
      if (args[0] === "network" && args[1] === "rm") {
        assert.deepEqual(args, ["network", "rm", networkId]);
        networkPresent = false;
      } else {
        assert.ok(args.includes(projectFilter));
      }
      return "";
    },
    async remove(path, recursive) {
      files.push(path);
      assert.equal(recursive, path === scope.privateDir);
    },
  }), (line) => report.push(line));

  assert.equal(exit, 0);
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(report, []);
  assert.deepEqual(files, [`${scope.privateDir}/app.env`, scope.privateDir]);
});

test("unexpected cleanup failure reports unknown state and retains the startup error", async () => {
  const report: string[] = [];
  const exit = await runWithPreviewCleanup(scope, async () => {
    throw new PreviewLaunchError("Synthetic startup failed");
  }, async () => {
    throw new Error("Simulated cleanup handler failure");
  }, (line) => report.push(line));
  assert.equal(exit, 1);
  assert.deepEqual(report, [
    "Synthetic startup failed",
    `Cleanup incomplete for project ${scope.project} on network ${scope.network}`,
    "Unexpected cleanup failure. Resource state unknown.",
    `Private recovery directory ${scope.privateDir}`,
  ]);
});

test("interrupted creation retains recovery config even when the first inventory is empty", async () => {
  const files: string[] = [];
  const notes = await cleanupPreview(scope, { ...resources, stack: "pending" }, {
    async cli() { return ""; },
    async docker() { return ""; },
    async remove(path) { files.push(path); },
  });
  assert.deepEqual(notes, ["Creation was interrupted or failed. Later Docker resource state is unknown."]);
  assert.deepEqual(files, [`${scope.privateDir}/app.env`]);
});
