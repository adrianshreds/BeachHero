// Operator alert email for failed jobs: what it says, what it never says, the six-hour quiet period, and
// that the systemd units are wired to it. A local inbox stands in for the mail server.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ALERT_QUIET_MS, sendAlert } from "./lib/alert.mts";
import { startPlainInbox, type Inbox } from "./lib/plain-inbox.mts";

let inbox: Inbox;
let dir: string;
before(async () => { inbox = await startPlainInbox(); dir = mkdtempSync(join(tmpdir(), "bh-alert-")); });
after(async () => { await inbox.close(); rmSync(dir, { recursive: true, force: true }); });

const env = (extra: Record<string, string> = {}) => ({
  BEACHHERO_TEST_SMTP_PORT: String(inbox.port), BEACHHERO_ALERT_EMAIL: "hello@beachhero.app",
  // Things an alert must never repeat.
  BEACHHERO_DB_URL: "postgresql://bh_app:secret-sentinel@127.0.0.1:5432/beachhero", BETTER_AUTH_SECRET: "secret-sentinel", ...extra,
});

test("the alert names the job and the time, and nothing from the environment", async () => {
  const at = new Date("2031-01-01T10:00:00Z");
  assert.equal(await sendAlert("beachhero-media-space.service", { env: env(), now: at, stateDir: dir }), "sent");
  const [message] = inbox.to("hello@beachhero.app");
  assert.equal(message.subject, "BeachHero alert: beachhero-media-space.service failed");
  assert.match(message.text, /beachhero-media-space\.service failed on \S+ at 2031-01-01T10:00:00\.000Z/);
  assert.match(message.text, /journalctl -u beachhero-media-space\.service/);
  assert.equal(message.raw.includes("secret-sentinel"), false);
});

test("one job alerts once per six hours; other jobs and later times alert again", async () => {
  const at = new Date("2031-02-01T00:00:00Z");
  const count = () => inbox.to("hello@beachhero.app").length;
  const start = count();
  assert.equal(await sendAlert("beachhero-draft-expiry.service", { env: env(), now: at, stateDir: dir }), "sent");
  assert.equal(await sendAlert("beachhero-draft-expiry.service", { env: env(), now: new Date(at.getTime() + 60_000), stateDir: dir }), "quiet");
  assert.equal(await sendAlert("beachhero-media-sweep.service", { env: env(), now: new Date(at.getTime() + 60_000), stateDir: dir }), "sent", "another job is not silenced");
  assert.equal(await sendAlert("beachhero-draft-expiry.service", { env: env(), now: new Date(at.getTime() + ALERT_QUIET_MS + 1), stateDir: dir }), "sent");
  assert.equal(count() - start, 3);
});

test("a bad unit name, a missing or bad address, and an unreachable mail server are refused", async () => {
  await assert.rejects(sendAlert("../etc/passwd", { env: env(), stateDir: dir }), /not valid/);
  await assert.rejects(sendAlert("x; rm -rf", { env: env(), stateDir: dir }), /not valid/);
  await assert.rejects(sendAlert("beachhero-x.service", { env: env({ BEACHHERO_ALERT_EMAIL: "" }), stateDir: dir }), /BEACHHERO_ALERT_EMAIL/);
  await assert.rejects(sendAlert("beachhero-x.service", { env: env({ BEACHHERO_ALERT_EMAIL: "a@b.c, d@e.f" }), stateDir: dir }), /BEACHHERO_ALERT_EMAIL/);
  // A failed delivery is an error (the alert unit fails and shows up in systemctl --failed), and leaves no quiet marker.
  const closed = env({ BEACHHERO_TEST_SMTP_PORT: "1999" });
  await assert.rejects(sendAlert("beachhero-closed.service", { env: closed, stateDir: dir }));
  const later = await sendAlert("beachhero-closed.service", { env: env(), stateDir: dir });
  assert.equal(later, "sent", "a mail that failed does not silence the next try");
});

test("the command line exits 1 without leaking settings when it cannot send", () => {
  const web = fileURLToPath(new URL("../", import.meta.url));
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/alert-mail.mts", "beachhero-cli.service"], {
    cwd: web, encoding: "utf8",
    env: { PATH: process.env.PATH, BEACHHERO_ALERT_STATE_DIR: dir, ...env({ BEACHHERO_TEST_SMTP_PORT: "1999" }) },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Alert not sent/);
  assert.equal((run.stdout + run.stderr).includes("secret-sentinel"), false);
});

test("the failing jobs start the alert, and the alert unit is hardened and never alerts itself", () => {
  const unit = (name: string) => readFileSync(fileURLToPath(new URL(`../../../deploy/media/${name}`, import.meta.url)), "utf8");
  for (const job of ["beachhero-media-space.service", "beachhero-media-sweep.service", "beachhero-draft-expiry.service", "beachhero-media-expiry.service"]) {
    assert.match(unit(job), /^OnFailure=beachhero-alert@%n\.service$/m, `${job} alerts on failure`);
  }
  const alert = unit("beachhero-alert@.service");
  assert.match(alert, /^Environment=BEACHHERO_ALERT_EMAIL=hello@beachhero\.app$/m);
  assert.match(alert, /^ExecStart=\/usr\/local\/bin\/node --experimental-strip-types scripts\/alert-mail\.mts %i$/m);
  // %i is the instance name as written; %I would unescape every "-" to "/" and the name would be refused.
  assert.doesNotMatch(alert, /%I/, "the instance must be passed as %i, not unescaped");
  assert.match(alert, /^User=beachhero$/m);
  assert.match(alert, /^NoNewPrivileges=yes$/m);
  assert.doesNotMatch(alert, /^OnFailure=/m, "a failing alert must not start itself again");
});

test("the name systemd passes (%n of the failed job, as the instance) is accepted, and its unescaped form is not", async () => {
  const jobs = ["beachhero-media-space.service", "beachhero-media-sweep.service", "beachhero-draft-expiry.service", "beachhero-media-expiry.service", "deploy", "test-alert"];
  for (const job of jobs) {
    // OnFailure=beachhero-alert@%n.service starts beachhero-alert@<job>.service; %i is <job>.
    assert.equal(await sendAlert(`${job}-unit`, { env: env(), stateDir: dir, now: new Date("2032-01-01T00:00:00Z") }), "sent");
    assert.equal(await sendAlert(job, { env: env(), stateDir: dir, now: new Date("2032-01-02T00:00:00Z") }), "sent", `${job} is a valid instance name`);
    // What %I would have produced: "-" turned into "/".
    const unescaped = spawnSync("systemd-escape", ["--unescape", job], { encoding: "utf8" });
    if (unescaped.status === 0 && unescaped.stdout.trim().includes("/")) {
      await assert.rejects(sendAlert(unescaped.stdout.trim(), { env: env(), stateDir: dir }), /not valid/);
    }
  }
});
