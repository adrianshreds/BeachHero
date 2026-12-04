const counters = ["tests", "pass", "fail", "cancelled", "skipped", "todo"] as const;

// Reads the closing summary of Node's TAP reporter. A missing summary is a
// failure, and so is any test that did not actually run and pass.
export function testSummaryProblem(output: string) {
  const counts = Object.fromEntries(counters.map((name) => {
    const last = [...output.matchAll(new RegExp(`^# ${name} (\\d+)$`, "gm"))].at(-1);
    return [name, last ? Number(last[1]) : Number.NaN];
  })) as Record<(typeof counters)[number], number>;
  if (counters.some((name) => Number.isNaN(counts[name]))) return "No complete test summary was reported";
  if (!counts.tests) return "No tests ran";
  const unrun = (["fail", "cancelled", "skipped", "todo"] as const).filter((name) => counts[name]);
  if (unrun.length) return `Every test must run and pass: ${unrun.map((name) => `${counts[name]} ${name}`).join(", ")}`;
  return counts.pass === counts.tests ? null : `Only ${counts.pass} of ${counts.tests} tests passed`;
}
