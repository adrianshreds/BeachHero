import Link from "next/link";
import { ClaimActions } from "@/components/claims/claim-actions";
import { claimActionLabel, claimPaths, claimStatusDescription, claimStatusLabel, claimTimestamp, verificationMethodLabel } from "@/components/claims/claim-copy";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { getClaim, type ClaimRole } from "@/lib/claims";

export async function ClaimDetail({ id, role }: { id: string; role: ClaimRole }) {
  const result = await getClaim(id, role);
  const backLabel = role === "moderator" ? "Claim disputes" : "Claims";

  if (!result.ok) {
    return (
      <div className="space-y-6">
        <Link href={claimPaths[role]} className="text-sm text-zinc-600 hover:underline">← {backLabel}</Link>
        <StatePanel variant="error" title="Claim unavailable" description={result.message} />
      </div>
    );
  }

  const { claim, events, viewerId, previewUrl } = result;

  return (
    <div className="space-y-8">
      <Link href={claimPaths[role]} className="text-sm text-zinc-600 hover:underline">← {backLabel}</Link>
      <PageHeader
        title={claim.mediaTitle}
        description={`${claim.beachName}${claim.captureLocalDate ? ` · ${claim.captureLocalDate}` : ""}`}
      />
      <div className="space-y-2 text-sm leading-6 text-zinc-600">
        <p className="font-medium text-zinc-900">{claimStatusLabel(claim.status)}</p>
        <p>{claimStatusDescription(claim.status)}</p>
      </div>

      {previewUrl ? (
        <figure className="overflow-hidden border border-zinc-200 bg-zinc-100">
          {claim.mediaType === "video" ? (
            <video src={previewUrl} controls preload="metadata" className="max-h-[70vh] w-full bg-black">
              Your browser does not support video playback.
            </video>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={previewUrl} alt={`Footage for claim review at ${claim.beachName}`} className="mx-auto max-h-[70vh] w-full object-contain" />
          )}
          <figcaption className="border-t border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-500">
            Private footage for this claim review. Access is checked whenever the preview loads.
          </figcaption>
        </figure>
      ) : role === "surfer" && claim.candidate_id ? (
        <Link href={`/app/footage/${claim.candidate_id}`} className={secondaryButtonClass}>Open authorized footage</Link>
      ) : (
        <StatePanel variant="empty" title="Preview unavailable" description="The footage may no longer be available for review. Do not approve without independent evidence." />
      )}

      <dl className="grid gap-5 border border-zinc-200 bg-white p-5 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-medium text-zinc-900">Requested</dt>
          <dd className="mt-1 text-zinc-600">{claimTimestamp(claim.created_at)}</dd>
        </div>
        <div>
          <dt className="font-medium text-zinc-900">Last updated</dt>
          <dd className="mt-1 text-zinc-600">{claimTimestamp(claim.updated_at)}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="font-medium text-zinc-900">Surfer’s message</dt>
          <dd className="mt-1 whitespace-pre-wrap break-words text-zinc-600">{claim.surfer_message?.trim() || "No message provided."}</dd>
        </div>
        {claim.photographer_note ? (
          <div className="sm:col-span-2">
            <dt className="font-medium text-zinc-900">Latest decision note</dt>
            <dd className="mt-1 whitespace-pre-wrap break-words text-zinc-600">{claim.photographer_note}</dd>
          </div>
        ) : null}
        {claim.status === "approved" && claim.verification_method ? (
          <div>
            <dt className="font-medium text-zinc-900">Verification method</dt>
            <dd className="mt-1 text-zinc-600">{verificationMethodLabel(claim.verification_method)}</dd>
          </div>
        ) : null}
      </dl>

      <section className="space-y-3" aria-labelledby="claim-history-heading">
        <h2 id="claim-history-heading" className="text-lg font-semibold text-zinc-900">Claim history</h2>
        {events.length === 0 ? (
          <p className="text-sm text-zinc-500">No history is available for this claim.</p>
        ) : (
          <ol className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
            {events.map((event) => (
              <li key={event.id} className="space-y-2 px-4 py-4">
                <p className="text-sm font-medium text-zinc-900">{claimActionLabel(event.action)}</p>
                <p className="text-xs text-zinc-500">
                  {claimTimestamp(event.created_at)} · {claimStatusLabel(event.to_status)}
                </p>
                {event.verification_method ? (
                  <p className="text-sm text-zinc-600">Verification: {verificationMethodLabel(event.verification_method)}</p>
                ) : null}
                {event.note ? <p className="whitespace-pre-wrap break-words text-sm leading-6 text-zinc-600">{event.note}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      <ClaimActions claim={claim} role={role} viewerId={viewerId} />
    </div>
  );
}
