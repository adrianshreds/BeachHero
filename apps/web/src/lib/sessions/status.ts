export type SurfSessionStatus =
  | "draft"
  | "submitted"
  | "eligible"
  | "needs_review"
  | "rejected"
  | "corrected";

export type SessionStatusPresentation = {
  label: string;
  description: string;
  tone: "neutral" | "info" | "success" | "warning" | "danger";
};

const STATUS_COPY: Record<SurfSessionStatus, SessionStatusPresentation> = {
  draft: {
    label: "Draft",
    description: "Private draft. Not submitted for SurfHero confirmation yet.",
    tone: "neutral",
  },
  submitted: {
    label: "Submitted",
    description: "Submitted for confirmation. Eligible hours are not awarded yet.",
    tone: "info",
  },
  needs_review: {
    label: "Needs review",
    description: "Flagged for moderator review (for example unusually long duration).",
    tone: "warning",
  },
  eligible: {
    label: "Eligible",
    description: "Confirmed eligible for SurfHero hour totals.",
    tone: "success",
  },
  rejected: {
    label: "Rejected",
    description: "Not eligible for SurfHero. Private record is retained.",
    tone: "danger",
  },
  corrected: {
    label: "Corrected",
    description: "Reviewed correction applied. See audit history for details.",
    tone: "info",
  },
};

export function presentSessionStatus(
  status: string | null | undefined,
): SessionStatusPresentation {
  if (status && status in STATUS_COPY) {
    return STATUS_COPY[status as SurfSessionStatus];
  }
  return {
    label: status ?? "Unknown",
    description: "Unrecognized session status.",
    tone: "neutral",
  };
}

export function canSurferEditSession(status: string | null | undefined): boolean {
  return status === "draft" || status === "submitted" || status === "needs_review";
}

export function canSurferDeleteSession(status: string | null | undefined): boolean {
  return status === "draft";
}

export const SELF_REPORTED_NOTICE =
  "Self-reported — not GPS verified. Media discovery searches never auto-award SurfHero hours.";
