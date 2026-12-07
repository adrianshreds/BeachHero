import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { alternativeLibraryArgs, clipSandboxArgs } from "../src/lib/media/clip-duration.ts";
import { createClipVerificationGate } from "../src/lib/media/clip-verification-gate.ts";
import { fixtureMediaTools } from "./lib/clip-duration-media.mts";

const MiB = 1024 * 1024;

function deferred() {
  let finish: (result: string) => void = () => assert.fail();
  const done = new Promise<string>((resolve) => { finish = resolve; });
  return { finish, done };
}

test("admission coalesces one revision and refuses saturated jobs before work starts", async () => {
  const gate = createClipVerificationGate(2, 64 * MiB, "busy");
  const first = deferred();
  const second = deferred();
  const a = gate("a:one", 50 * MiB, () => first.done);
  assert.strictEqual(gate("a:one", 50 * MiB, async () => assert.fail("Duplicate must share work")), a);
  assert.equal(await gate("b:one", 15 * MiB, async () => assert.fail("Byte limit must precede work")), "busy");
  const b = gate("a:two", 14 * MiB, () => second.done);
  assert.notStrictEqual(a, b);
  assert.equal(await gate("c:one", 1, async () => assert.fail("Job limit must precede work")), "busy");
  first.finish("measured");
  second.finish("measured");
  assert.deepEqual(await Promise.all([a, b]), ["measured", "measured"]);
  await assert.rejects(gate("d:one", 50 * MiB, async () => { throw new Error("Fixture failure"); }));
  assert.equal(await gate("d:one", 50 * MiB, async () => "retried"), "retried");
});

test("only alternative library links that stay inside the mounted libraries are recreated", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "beachhero-library-links-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [mounted, alternatives, outside] = ["lib", "alternatives", "outside"].map((name) => join(root, name));
  const directory = join(mounted, "arch");
  for (const path of [directory, alternatives, outside]) await mkdir(path, { recursive: true });
  const blas = join(directory, "reference-blas");
  const foreign = join(outside, "vendor-lapack");
  await writeFile(blas, "synthetic library");
  await writeFile(foreign, "synthetic library");
  await symlink(blas, join(alternatives, "blas"));
  await symlink(foreign, join(alternatives, "lapack"));
  const links = () => alternativeLibraryArgs(directory, alternatives, `${mounted}/`);

  assert.deepEqual(await links(), [], "a host without these libraries changes nothing");
  await symlink(join(alternatives, "blas"), join(directory, "libblas.so.3"));
  await symlink(join(alternatives, "lapack"), join(directory, "liblapack.so.3"));
  assert.deepEqual(await links(), ["--symlink", blas, join(alternatives, "blas")]);

  await rm(join(directory, "libblas.so.3"));
  await writeFile(join(directory, "libblas.so.3"), "an ordinary library file needs no link");
  assert.deepEqual(await links(), []);
});

test("the launched worker has resource limits, private files and a separate network", { skip: !fixtureMediaTools }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "beachhero-worker-policy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "clip");
  const outside = join(dir, "outside");
  await writeFile(input, "synthetic clip placeholder");
  await writeFile(outside, "harmless outside sentinel");
  const hostNetwork = await readlink("/proc/self/ns/net");
  const result = spawnSync("bwrap", [
    ...await clipSandboxArgs(input), "-e", `
      const fs = require('node:fs');
      const os = require('node:os');
      let rootWritable = false;
      try { fs.writeFileSync('/created-by-test', 'synthetic'); rootWritable = true; } catch {}
      console.log(JSON.stringify({
        input: fs.readFileSync('/input', 'utf8'),
        outside: fs.existsSync(process.argv[1]),
        sentinel: Object.hasOwn(process.env, 'CLIP_TEST_SENTINEL'),
        etc: fs.existsSync('/etc') ? fs.readdirSync('/etc') : [],
        network: fs.readlinkSync('/proc/self/ns/net'),
        interfaces: Object.keys(os.networkInterfaces()),
        limits: fs.readFileSync('/proc/self/limits', 'utf8'),
        rootWritable,
      }));
    `, outside,
  ], { encoding: "utf8", env: { PATH: process.env.PATH, CLIP_TEST_SENTINEL: "harmless-inherited-value" }, timeout: 4_000 });
  assert.equal(result.status, 0);
  const observed = JSON.parse(result.stdout);
  assert.equal(observed.input, "synthetic clip placeholder");
  assert.equal(observed.outside, false);
  assert.equal(observed.sentinel, false);
  assert.ok(observed.etc.every((name: string) => name === "alternatives"), "no host configuration is visible");
  assert.equal(observed.rootWritable, false);
  assert.notEqual(observed.network, hostNetwork);
  assert.ok(observed.interfaces.every((name: string) => name === "lo"));
  assert.match(observed.limits, /Max address space\s+2147483648\s+2147483648/);
  assert.match(observed.limits, /Max cpu time\s+8\s+8/);
});
