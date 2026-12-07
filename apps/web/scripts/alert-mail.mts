// Run by systemd (beachhero-alert@.service) when a job fails: node scripts/alert-mail.mts <unit name>.
// Needs the app's SMTP settings (app.env) and BEACHHERO_ALERT_EMAIL. Exits 1 if the mail cannot be sent,
// so a broken alert path is itself visible in `systemctl --failed`.
import { sendAlert } from "./lib/alert.mts";

try {
  const result = await sendAlert(process.argv[2] ?? "");
  console.log(result === "sent" ? "Alert sent" : "Alert skipped: one was sent for this job within six hours");
} catch (error) {
  console.error(`Alert not sent: ${error instanceof Error && /^(The failed unit|BEACHHERO_ALERT_EMAIL|SMTP mail mode|BEACHHERO_)/.test(error.message) ? error.message : "the mail could not be delivered"}`);
  process.exitCode = 1;
}
