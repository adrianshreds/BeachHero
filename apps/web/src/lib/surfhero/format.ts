export function formatApprovedHours(eligibleMinutes: number): string {
  const hours = eligibleMinutes / 60;
  if (Number.isInteger(hours)) return `${hours}`;
  return hours.toFixed(1).replace(/\.0$/, "");
}

export function parseMonthParam(
  value: string | undefined,
  timeZone: string,
  now = new Date(),
): string {
  if (value && /^\d{4}-\d{2}-01$/.test(value)) {
    return value;
  }
  if (value && /^\d{4}-\d{2}$/.test(value)) {
    return `${value}-01`;
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${year}-${month}-01`;
}

export function shiftMonth(monthStart: string, delta: number): string {
  const [year, month] = monthStart.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}-01`;
}

export function formatMonthLabel(monthStart: string, timeZone: string): string {
  const [year, month] = monthStart.split("-").map(Number);
  if (!year || !month) return monthStart;
  const instant = new Date(Date.UTC(year, month - 1, 15, 12, 0, 0));
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone,
  }).format(instant);
}
