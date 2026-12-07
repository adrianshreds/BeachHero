import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DRAFT_RETENTION_DAYS } from "../src/lib/media/rules.ts";

const web = fileURLToPath(new URL("..", import.meta.url));
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(?:ts|tsx|mts)$/.test(entry.name) ? [path] : [];
  });
}
const files = sources(join(web, "src")).map((path) => ({ name: relative(web, path), text: readFileSync(path, "utf8") }));

test("no application code can act as the database owner", () => {
  // The owner handle lives in client.ts for tests and operator tools; the app never names it, and no
  // source asks for the service role or any other privileged database role.
  for (const { name, text } of files) {
    if (name === "src/lib/db/client.ts") continue;
    assert.ok(!/createOwnerDb|service_role|role:\s*["']operator["']|["']postgres["']/.test(text), `${name} reaches for a privileged role`);
  }
  const client = files.find((file) => file.name === "src/lib/db/client.ts")!.text;
  assert.match(client, /NODE_ENV === "production"\) throw/, "the owner handle must refuse to run in the server process");
  const types = files.find((file) => file.name === "src/lib/db/types.ts")!.text;
  assert.doesNotMatch(types, /operator/, "the Actor type must not offer an operator");
});

test("application SQL is constant text: no value is ever spliced into a statement", () => {
  const sql = /`[^`]*\b(?:select|insert\s+into|update|delete\s+from)\b[^`]*\$\{[^`]*`/i;
  // settings-proof.ts picks between two fixed statements built from a fixed condition. client.ts
  // names a function and its arguments, each checked against a strict identifier pattern.
  const allowed = new Set(["src/lib/better-auth/settings-proof.ts", "src/lib/db/client.ts"]);
  for (const { name, text } of files) {
    if (allowed.has(name)) continue;
    assert.ok(!sql.test(text), `${name} builds SQL from a template with substitutions`);
  }
});

test("the dead Supabase-era auth route is gone and nothing serves tokens", () => {
  assert.equal(files.some((file) => file.name === "src/app/api/auth/[...path]/route.ts"), false);
  const config = files.find((file) => file.name === "src/lib/better-auth/config.ts")!.text;
  for (const path of ["/token", "/jwks", "/.well-known/openid-configuration"]) assert.ok(config.includes(`"${path}"`), `${path} must stay disabled`);
});

test("deployment units run the same node the runbook installs, and match the app's retention", () => {
  const units = join(web, "../../deploy/media");
  for (const name of readdirSync(units).filter((file) => file.endsWith(".service"))) {
    const text = readFileSync(join(units, name), "utf8");
    assert.match(text, /^ExecStart=\/usr\/local\/bin\/node /m, `${name} must use /usr/local/bin/node`);
    assert.doesNotMatch(text, /\/usr\/bin\/node/, name);
  }
  for (const name of readdirSync(units).filter((file) => file.endsWith(".service"))) {
    const text = readFileSync(join(units, name), "utf8");
    assert.doesNotMatch(text, /root:beachhero|0640/, `${name}: media-sweep.env stays root:root 0600`);
  }
  const expiry = readFileSync(join(units, "beachhero-draft-expiry.service"), "utf8");
  assert.match(expiry, /^TimeoutStartSec=30min$/m, "a stuck draft run ends and alerts instead of blocking later runs");
  assert.ok(expiry.includes(`--older-than-hours ${DRAFT_RETENTION_DAYS * 24}`), "the timer's window is the 7 days the privacy text states");
  const published = readFileSync(join(units, "beachhero-media-expiry.service"), "utf8");
  assert.match(published, /^ExecStart=\/usr\/local\/bin\/node --experimental-strip-types scripts\/media-expiry\.mts --apply --limit 50 --max-items 500$/m, "the tripwire size comes from the env file (default 10)");
  assert.doesNotMatch(published, /^ExecStart=.*--accept-due/m, "the tripwire override is for hand runs only");
  assert.match(published, /^TimeoutStartSec=30min$/m, "a stuck run ends and alerts instead of blocking later runs");
  assert.doesNotMatch(published, /^Environment=.*BEACHHERO_MEDIA_EXPIRY/m, "the kill switch lives only in the env file, so the unit can never force deletion");
  assert.match(published, /^EnvironmentFile=\/etc\/beachhero\/media-sweep\.env$/m);
  const timers = ["beachhero-draft-expiry.timer", "beachhero-media-expiry.timer"].map((name) => readFileSync(join(units, name), "utf8").match(/^OnCalendar=(.+)$/m)?.[1]);
  assert.notEqual(timers[0], timers[1], "the two expiry jobs do not start together");
});

test("the migration tool never takes the database URL from the command line", async () => {
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/db-migrate.mts", "postgresql://postgres:secret@127.0.0.1:1/x"], {
    cwd: web, encoding: "utf8", env: { PATH: process.env.PATH },
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /never taken from the command line/);
});
