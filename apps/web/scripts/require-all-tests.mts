// Runs one npm test script and fails if any test was skipped. Several suites
// skip themselves when a tool or setting is absent, which CI must not accept.
import { spawn } from "node:child_process";
import { testSummaryProblem } from "./lib/test-summary.mts";

const script = process.argv[2];
if (!script?.startsWith("test") || process.argv.length !== 3) {
  throw new Error("Usage: require-all-tests.mts <npm test script>");
}
const child = spawn("npm", ["run", script], {
  env: { ...process.env, NODE_OPTIONS: "--test-reporter=tap" },
  stdio: ["ignore", "pipe", "inherit"],
});
let output = "";
child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
  // The summary closes the report, so the end is all that needs keeping.
  output = (output + chunk).slice(-65_536);
  process.stdout.write(chunk);
});
const code = await new Promise<number | null>((resolve, reject) => child.on("error", reject).on("close", resolve));
const problem = testSummaryProblem(output) ?? (code === 0 ? null : `npm run ${script} exited with ${code}`);
if (problem) {
  console.error(`::error::${script}: ${problem}`);
  process.exitCode = 1;
}
