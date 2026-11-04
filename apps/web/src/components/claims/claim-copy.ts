import type { ClaimRole } from "@/lib/claims";

export const claimPaths: Record<ClaimRole, string> = {
  surfer: "/app/claims",
  photographer: "/studio/claims",
  moderator: "/mod/disputes",
};

export function claimStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    requested: "Pending review",
    approved: "Approved",
    rejected: "Rejected",
    disputed: "Under dispute",
    resolved: "Revoked",
  };
  return labels[status] ?? "Unavailable";
}

export function claimStatusDescription(status: string): string {
  const descriptions: Record<string, string> = {
    requested: "The photographer has not verified this claim yet.",
    approved: "This claim has been independently verified.",
    rejected: "This claim was rejected. The surfer can dispute the decision for moderator review.",
    disputed: "This claim is awaiting an independent moderator decision. It is not currently verified.",
    resolved: "A participant revoked this claim. It is no longer verified and cannot be reopened.",
  };
  return descriptions[status] ?? "This claim is unavailable.";
}

export function claimActionLabel(action: string): string {
  const labels: Record<string, string> = {
    request: "Claim requested",
    requested: "Claim requested",
    approve: "Photographer approved",
    reject: "Photographer rejected",
    revoke: "Claim revoked",
    dispute: "Decision disputed",
    resolve_approved: "Moderator approved",
    resolve_rejected: "Moderator rejected",
    legacy_approval_revoked: "Previous approval revoked",
  };
  return labels[action] ?? "Claim updated";
}

export function verificationMethodLabel(method: string | null | undefined): string {
  if (method === "recognized_details") return "Recognized identifying details";
  if (method === "direct_confirmation") return "Direct confirmation";
  return "Not recorded";
}

export function claimTimestamp(timestamp: string): string {
  return new Date(timestamp).toLocaleString("en-CA", {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "short",
  }) + " UTC";
}
