import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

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
