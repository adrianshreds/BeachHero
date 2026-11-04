import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { claimPaths, claimStatusLabel, claimTimestamp } from "@/components/claims/claim-copy";
import { listClaims, type ClaimRole } from "@/lib/claims";

const copy = {
  surfer: {
    title: "Your claims",
    description: "Follow your “That’s me” requests. Each claim needs independent verification; a match or referral is not proof of identity.",
    emptyTitle: "No claims yet",
    emptyDescription: "Open an authorized item in Your Footage to request a claim.",
  },
  photographer: {
    title: "Review claims",
    description: "Review surfers’ requests on your footage. Approve only when you can independently verify the person in the capture.",
    emptyTitle: "No claims to review",
    emptyDescription: "Requests on your footage appear here when a surfer submits a claim.",
  },
  moderator: {
    title: "Claim disputes",
    description: "Review contested identity claims. A moderator who is part of the claim cannot resolve its dispute.",
    emptyTitle: "No open disputes",
    emptyDescription: "Disputed claims appear here for independent review.",
  },
} satisfies Record<ClaimRole, {
  title: string;
  description: string;
  emptyTitle: string;
  emptyDescription: string;
}>;

export async function ClaimList({ role }: { role: ClaimRole }) {
  const result = await listClaims(role);
  const content = copy[role];

  return (
    <div className="space-y-8">
      <PageHeader
        title={content.title}
        description={content.description}
        actions={role === "surfer" ? (
          <Link href="/app/footage" className={secondaryButtonClass}>Your Footage</Link>
        ) : role === "moderator" ? (
          <Link href="/mod" className={secondaryButtonClass}>Mod home</Link>
        ) : undefined}
      />

      {!result.ok ? (
        <StatePanel variant="error" title="Claims unavailable" description={result.message} />
      ) : result.items.length === 0 ? (
        <StatePanel
          variant="empty"
          title={content.emptyTitle}
          description={content.emptyDescription}
        />
      ) : (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {result.items.map((claim) => (
            <li key={claim.id}>
              <Link
                href={`${claimPaths[role]}/${claim.id}`}
                className="flex flex-col gap-2 px-4 py-4 hover:bg-zinc-50 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1">
                  <p className="font-medium text-zinc-900">{claim.mediaTitle}</p>
                  <p className="text-sm text-zinc-600">
                    {claim.beachName}{claim.captureLocalDate ? ` · ${claim.captureLocalDate}` : ""}
                  </p>
                  <p className="text-xs text-zinc-500">
                    Requested {claimTimestamp(claim.created_at)}
                  </p>
                </div>
                <span className="text-sm font-medium text-zinc-800">
                  {claimStatusLabel(claim.status)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
