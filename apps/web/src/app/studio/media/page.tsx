import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { MediaModerationControls } from "@/components/studio/media-moderation-controls";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Media library" };

export default async function StudioMediaLibraryPage() {
  const { userId } = await requireRolesOrRedirect(["photographer", "moderator"], {
    nextPath: "/studio/media",
  });
  const supabase = await createClient();
  const { data: media } = await supabase
    .from("media_assets")
    .select(
      "id, media_type, visibility, moderation_status, status, capture_local_date, uploaded_at, storage_bucket, surf_drop_id, beaches(name)",
    )
    .eq("photographer_id", userId)
    .order("uploaded_at", { ascending: false })
    .limit(100);

  return (
    <div className="space-y-8">
      <PageHeader
        title="Media library"
        description="Your private media only. Other photographers cannot see these uploads."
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

      {!media || media.length === 0 ? (
        <StatePanel
          variant="empty"
          title="No media yet"
          description="Upload individually or in bulk. New uploads stay private until moderated."
        />
      ) : (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {media.map((item) => {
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
                      {item.visibility === "public" ? "Public" : "Private"} ·{" "}
                      {item.status} · uploaded{" "}
                      {new Date(item.uploaded_at).toISOString()}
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
                  visibility={item.visibility}
                  moderationStatus={item.moderation_status}
                  status={item.status}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
