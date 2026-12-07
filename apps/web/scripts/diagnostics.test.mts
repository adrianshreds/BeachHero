import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { boundedDiagnostics, logTail, maskSecrets, sanitizeLine } from "./lib/diagnostics.mts";

const sentinel = "harmless sentinel/value+123";

function collect(chunks: string[], limits?: { head: number; tail: number }) {
  const lines: string[] = [];
  const diagnostics = boundedDiagnostics((line) => lines.push(line), limits);
  for (const chunk of chunks) diagnostics.push(Buffer.from(chunk));
  diagnostics.end();
  return lines;
}

test("registered values are masked for Actions and removed from diagnostics", (t) => {
  const printed = t.mock.method(console, "log", () => undefined);
  const actions = process.env.GITHUB_ACTIONS;
  t.after(() => {
    if (actions === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = actions;
  });
  process.env.GITHUB_ACTIONS = "true";
  maskSecrets(sentinel, undefined, "");
  assert.deepEqual(printed.mock.calls.map((call) => call.arguments[0]), [`::add-mask::${sentinel}`]);
  assert.equal(sanitizeLine(`a ${sentinel} b ${encodeURIComponent(sentinel)}`), "a [redacted] b [redacted]");
  // Split across two chunks, the value is still seen whole.
  assert.deepEqual(collect([`x ${sentinel.slice(0, 9)}`, `${sentinel.slice(9)} y\n`]), ["x [redacted] y"]);
  process.env.GITHUB_ACTIONS = "false";
  maskSecrets("second harmless sentinel");
  assert.equal(printed.mock.callCount(), 1);
});

test("unregistered credential shapes are removed", () => {
  const fake = "harmlesssentinel";
  for (const line of [
    `eyJ${fake}.${fake}.${fake}`, `sb_secret_${fake}`, `postgresql://role:${fake}@127.0.0.1:65102/postgres`,
    `http://127.0.0.1/auth/callback?token=${fake}&next=%2F`, `cookie: session=${fake}`, `Authorization: Bearer ${fake}`,
    `bh-lifecycle.session_token=${fake}; Path=/`, "Reader1-ba000000-0000-4000-8000-000000000001",
    `  password: '${fake}'`, `"hashed_token":"${fake}"`,
  ]) {
    const safe = sanitizeLine(line);
    assert.ok(safe.includes("[redacted]") && !safe.includes(fake) && !safe.includes("ba000000"), safe);
  }
  assert.equal(sanitizeLine("ok 3 - Settings-only passwords: published"), "ok 3 - Settings-only passwords: published");
});

test("diagnostics cannot issue workflow commands and stay bounded", () => {
  assert.equal(sanitizeLine("  ::stop-commands::x"), "|   ::stop-commands::x");
  assert.equal(sanitizeLine("::add-mask::x"), "| ::add-mask::x");
  assert.equal(sanitizeLine("::error::test: 1 skipped"), "::error::test: 1 skipped");
  assert.equal(sanitizeLine("a ##[group]b \x1b[31mred\x1b[0m\r"), "a ## [group]b red");
  assert.ok(sanitizeLine("y".repeat(5_000)).length < 2_100);

  const numbers = Array.from({ length: 10 }, (_, index) => `${index}\n`);
  assert.deepEqual(collect(numbers, { head: 2, tail: 3 }), ["0", "1", "[5 lines omitted]", "7", "8", "9"]);
  assert.deepEqual(collect(numbers.slice(0, 4), { head: 2, tail: 3 }), ["0", "1", "2", "3"]);
  assert.deepEqual(collect(["z".repeat(70_000), "z\nnext\n"]), ["[oversized line omitted]", "next"]);
});

test("a log tail is prefixed, bounded and never starts inside a line", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "beachhero-log-tail-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "app.log");
  maskSecrets("third-harmless-sentinel");
  await writeFile(file, "::warning::early\nthird-harmless-sentinel\nlast\n");
  assert.equal(await logTail(file), "| | ::warning::early\n| [redacted]\n| last");
  // The window begins in the middle of the value, so that line is dropped.
  assert.equal(await logTail(file, { bytes: 12, lines: 200 }), "| [earlier output omitted]\n| last");
  assert.equal(await logTail(file, { bytes: 1_000, lines: 1 }), "| [earlier output omitted]\n| last");
  assert.equal(await logTail(join(directory, "missing")), "| (unavailable)");
});
