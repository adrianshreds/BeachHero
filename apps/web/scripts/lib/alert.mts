// An email to the operator when one of the server's own jobs fails (systemd `OnFailure=` runs
// scripts/alert-mail.mts). It says which job failed and when, nothing else: no log lines, no settings,
// no secrets. At most one mail per job every six hours, so a disk that stays full does not fill an inbox.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { createMailer, parseMailConfig, senderFor } from "../../src/lib/better-auth/mail.ts";

export const ALERT_QUIET_MS = 6 * 60 * 60_000;
const UNIT = /^[A-Za-z0-9][A-Za-z0-9@:._-]{0,79}$/;
const ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export type AlertResult = "sent" | "quiet";

export async function sendAlert(unit: string, {
  env = process.env, now = new Date(), stateDir = env.BEACHHERO_ALERT_STATE_DIR ?? "/run/beachhero-alert",
}: { env?: NodeJS.ProcessEnv; now?: Date; stateDir?: string } = {}): Promise<AlertResult> {
  if (!UNIT.test(unit)) throw new Error("The failed unit's name is not valid");
  const to = (env.BEACHHERO_ALERT_EMAIL ?? "").trim().toLowerCase();
  if (to.length > 254 || !ADDRESS.test(to)) throw new Error("BEACHHERO_ALERT_EMAIL must be one email address");

  // One state file per job, named by a safe encoding of the unit name.
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const marker = join(stateDir, `${unit.replace(/[^A-Za-z0-9._-]/g, "_")}.last`);
  let last = 0;
  try { last = Number(readFileSync(marker, "utf8")) || 0; } catch { /* first alert for this job */ }
  if (last && now.getTime() >= last && now.getTime() - last < ALERT_QUIET_MS) return "quiet"; // a marker from the future (clock set back) does not silence

  const config = parseMailConfig(env);
  const mailer = createMailer(config);
  const host = hostname().replace(/[^A-Za-z0-9.-]/g, "").slice(0, 60) || "server";
  await mailer.sendMail({
    from: senderFor(config), to,
    subject: `BeachHero alert: ${unit} failed`,
    text: [
      `The job ${unit} failed on ${host} at ${now.toISOString()}.`,
      "",
      `Look at it with: systemctl status ${unit}   and   journalctl -u ${unit} -n 50`,
      "",
      "This message names the job only. You get at most one for the same job every six hours.",
      "",
    ].join("\n"),
  });
  writeFileSync(marker, String(now.getTime()), { mode: 0o600 });
  return "sent";
}
