import type { Metadata } from "next";
import Link from "next/link";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { getFootageCandidateDetail } from "@/lib/media/footage-inbox";
import { AuthForm } from "@/components/auth-form";
import { requestIdentityClaimAction } from "@/app/actions/identity-claims";

export const metadata: Metadata = { title: "Footage detail" };

type FootageDetailProps = {
  params: Promise<{ candidateId: string }>;
};

export default async function FootageDetailPage({ params }: FootageDetailProps) {
  const { candidateId } = await params;
  const result = await getFootageCandidateDetail(candidateId);

  if (!result.ok) {
    return (
      <div className="space-y-6">
        <Link href="/app/footage" className="text-sm text-zinc-600 hover:underline">
          ← Your Footage
        </Link>
        <StatePanel
          variant="error"
          title="Footage unavailable"
          description={result.message}
        />
      </div>
    );
  }

  const { item, previewUrl, previewError } = result;

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <Link href="/app/footage" className="text-sm text-zinc-600 hover:underline">
          ← Your Footage
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          {item.beachName}
        </h1>
        <p className="text-sm text-zinc-600">
          {item.mediaType === "video" ? "Video" : "Photo"} · {item.captureLocalDate}{" "}
          · {item.photographerDisplayName}
        </p>
        <p className="text-sm font-medium text-zinc-800">{item.statusLabel}</p>
        <p className="max-w-2xl text-sm leading-6 text-zinc-600">
          {item.statusDescription}
        </p>
      </div>

      {item.authorizationStatus === "pending_auth" ? (
        <StatePanel
          variant="empty"
          title="Awaiting photographer authorization"
          description="A potential capture is on file, but no private thumbnail or video is shown until the photographer authorizes sharing with you."
        />
      ) : null}

      {item.authorizationStatus === "withdrawn" ? (
        <StatePanel
          variant="empty"
          title="Access withdrawn"
          description="Authorization was revoked. Private media bytes are not available from this inbox item."
        />
      ) : null}

      {item.authorizationStatus === "visible_to_surfer" ? (
        <div className="space-y-3">
          {previewError ? (
            <StatePanel
              variant="error"
              title="Preview failed to load"
              description={previewError}
            />
          ) : previewUrl ? (
            <figure className="overflow-hidden border border-zinc-200 bg-zinc-100">
              {item.mediaType === "video" ? (
                <video
                  src={previewUrl}
                  controls
                  className="max-h-[70vh] w-full bg-black"
                  preload="metadata"
                >
                  Your browser does not support video playback.
                </video>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewUrl}
                  alt={`Authorized private preview at ${item.beachName}`}
                  className="mx-auto max-h-[70vh] w-full object-contain"
                />
              )}
              <figcaption className="border-t border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-500">
                Private authorized preview. Not part of the public beach gallery.
                Link expires quickly; refresh this page to remint access.
              </figcaption>
            </figure>
          ) : (
            <StatePanel
              variant="empty"
              title="Preview unavailable"
              description="Authorization is recorded, but no playable object could be loaded."
            />
          )}
        </div>
      ) : null}

      {item.authorizationStatus === "visible_to_surfer" && item.previewAvailable ? (
        <section className="max-w-xl space-y-3">
          <h2 className="text-lg font-semibold">Is that you?</h2>
          <p className="text-sm text-zinc-600">
            The photographer must independently verify your claim before approving it.
          </p>
          <AuthForm action={requestIdentityClaimAction} submitLabel="That's me" pendingLabel="Requesting…">
            <input type="hidden" name="candidate_id" value={candidateId} />
            <label className="text-sm font-medium" htmlFor="claim-message">Message to the photographer (optional)</label>
            <textarea id="claim-message" name="surfer_message" maxLength={1000} rows={3} className="rounded-md border border-zinc-300 p-3" />
          </AuthForm>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-3">
        <Link href="/app/claims" className={secondaryButtonClass}>
          That’s me claims
        </Link>
        <Link
          href={`/beaches/${item.beachSlug}`}
          className={secondaryButtonClass}
        >
          Public beach gallery
        </Link>
      </div>
    </div>
  );
}
