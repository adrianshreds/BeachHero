import { presentSessionStatus } from "@/lib/sessions/status";

const TONE_CLASS = {
  neutral: "border-zinc-200 bg-zinc-50 text-zinc-800",
  info: "border-sky-200 bg-sky-50 text-sky-900",
  success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  warning: "border-amber-200 bg-amber-50 text-amber-950",
  danger: "border-red-200 bg-red-50 text-red-900",
} as const;

export function SessionStatusBadge({ status }: { status: string }) {
  const presentation = presentSessionStatus(status);
  return (
    <span
      className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-medium ${TONE_CLASS[presentation.tone]}`}
      title={presentation.description}
    >
      {presentation.label}
    </span>
  );
}
