export type SurfSessionStatus =
  | "draft"
  | "submitted"
  | "eligible"
  | "needs_review"
  | "rejected"
  | "corrected";

export type SurfSessionConfirmation = "pending" | "yes" | "no" | "skipped";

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
    description:
      "Surfer-confirmed and waiting for eligibility review. Eligible hours are not awarded yet.",
    tone: "info",
  },
  needs_review: {
    label: "Needs review",
    description: "Flagged for moderator review (for example unusually long duration).",
    tone: "warning",
  },
  eligible: {
    label: "Eligible",
    description: "Moderator-approved eligible minutes for SurfHero hour totals.",
    tone: "success",
  },
  rejected: {
    label: "Rejected",
    description: "Not eligible for SurfHero. Private record is retained.",
    tone: "danger",
  },
  corrected: {
    label: "Corrected",
    description:
      "Moderator corrected times. Reconfirm Did you surf? before eligibility can be considered.",
    tone: "info",
  },
};

const CONFIRMATION_COPY: Record<SurfSessionConfirmation, SessionStatusPresentation> = {
  pending: {
    label: "Confirmation pending",
    description: "Answer Did you surf? before SurfHero eligibility can be considered.",
    tone: "warning",
  },
  yes: {
    label: "Surfed (self-reported)",
    description: "You confirmed you surfed. Still not GPS verified.",
    tone: "info",
  },
  no: {
    label: "Did not surf",
    description: "You confirmed you did not surf. Not eligible for SurfHero hours.",
    tone: "danger",
  },
  skipped: {
    label: "Confirmation skipped",
    description: "Confirmation deferred. Come back when you can answer Did you surf?",
    tone: "neutral",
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

export function presentSessionConfirmation(
  confirmation: string | null | undefined,
): SessionStatusPresentation {
  if (confirmation && confirmation in CONFIRMATION_COPY) {
    return CONFIRMATION_COPY[confirmation as SurfSessionConfirmation];
  }
  return {
    label: confirmation ?? "Unknown",
    description: "Unrecognized confirmation state.",
    tone: "neutral",
  };
}

export function canSurferEditSession(status: string | null | undefined): boolean {
  return status === "draft" || status === "submitted" || status === "needs_review";
}

export function canSurferDeleteSession(status: string | null | undefined): boolean {
  return status === "draft";
}

export function canSurferConfirmSession(
  status: string | null | undefined,
  confirmation: string | null | undefined,
): boolean {
  // Denied / eligible are locked. Corrected requires fresh confirmation.
  if (status === "eligible" || status === "rejected") return false;
  if (confirmation === "no") return false;
  if (
    status === "draft"
    || status === "submitted"
    || status === "needs_review"
    || status === "corrected"
  ) {
    return true;
  }
  return false;
}

export function eligibleMinutesForDisplay(
  status: string | null | undefined,
  eligibleMinutes: number | null | undefined,
): number {
  if (status !== "eligible") return 0;
  return eligibleMinutes ?? 0;
}

export const SELF_REPORTED_NOTICE =
  "Self-reported — not GPS verified. Media discovery searches never auto-award SurfHero hours.";

export const ELIGIBILITY_NOTICE =
  "Only moderator-approved eligible sessions contribute to SurfHero hours. There is no artificial surfing-hour cap; unusual durations are flagged for review.";
