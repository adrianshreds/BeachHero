import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { DeleteHiddenUploadForm } from "@/components/studio/delete-hidden-upload-form";
import { MediaModerationControls } from "@/components/studio/media-moderation-controls";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Media library" };

export default async function StudioMediaLibraryPage() {
  const { userId } = await requireRolesOrRedirect("signed-in-account", {
    nextPath: "/studio/media",
  });
  const supabase = await createClient();
  const { data: media, error } = await supabase
    .from("media_assets")
    .select(
      "id, media_type, visibility, moderation_status, status, capture_local_date, uploaded_at, storage_bucket, surf_drop_id, beaches(name), owner_media_publications(published_at,withdrawn_at,blocked)",
    )
    .eq("photographer_id", userId)
    .order("uploaded_at", { ascending: false })
    .limit(100);

  return (
    <div className="space-y-8">
      <PageHeader
        title="Media library"
        description="Your media and publication controls. This management listing is ownership-scoped by RLS."
        actions={
          <>
            <Link href="/studio/upload/bulk" className={primaryButtonClass}>
              Bulk upload
            </Link>
            <Link href="/studio/upload" className={secondaryButtonClass}>
              Single upload
            </Link>
          </>
        }
      />

      {error ? (
        <StatePanel
          variant="error"
          title="Media library unavailable"
          description="We couldn’t load your media. Try again or return to your studio."
          action={
            <div className="flex flex-wrap items-center justify-center gap-3">
              <form action="/studio/media" method="get">
                <button type="submit" className={primaryButtonClass}>
                  Retry
                </button>
              </form>
              <Link href="/studio" className={secondaryButtonClass}>
                Back to studio
              </Link>
            </div>
          }
        />
      ) : !media || media.length === 0 ? (
        <StatePanel
          variant="empty"
          title="No media yet"
          description="Upload individually or in bulk. Everything lands in media-private first."
        />
      ) : (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {media.map((item) => {
            const uploadedAt =
              typeof item.uploaded_at === "string"
                ? new Date(item.uploaded_at)
                : null;
            const uploadedAtLabel =
              uploadedAt && Number.isFinite(uploadedAt.getTime())
                ? `uploaded ${uploadedAt.toISOString()}`
                : "Upload time unavailable";
            const beachName =
              item.beaches &&
              typeof item.beaches === "object" &&
              "name" in item.beaches
                ? String((item.beaches as { name: string }).name)
                : "Beach";
            return (
              <li key={item.id} className="space-y-3 px-4 py-4">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-medium text-zinc-900">
                      {item.media_type} · {beachName} · {item.capture_local_date}
                    </p>
                    <p className="text-xs text-zinc-500">
                      {item.storage_bucket} · {item.status} · {uploadedAtLabel}
                    </p>
                  </div>
                  {item.surf_drop_id ? (
                    <Link
                      href={`/studio/drops/${item.surf_drop_id}`}
                      className="text-sm underline underline-offset-2"
                    >
                      Open drop
                    </Link>
                  ) : null}
                </div>
                <MediaModerationControls
                  mediaId={item.id}
                  storageBucket={item.storage_bucket}
                  ownerPublication={item.owner_media_publications}
                  visibility={item.visibility}
                  moderationStatus={item.moderation_status}
                  status={item.status}
                />
                {item.moderation_status === "removed" ? <DeleteHiddenUploadForm mediaId={item.id} /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
