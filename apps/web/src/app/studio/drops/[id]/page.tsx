import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { BeachesUnavailablePanel } from "@/components/studio/beaches-unavailable";
import { EditDropForm } from "@/components/studio/edit-drop-form";
import { MediaModerationControls } from "@/components/studio/media-moderation-controls";
import { SingleUploadForm } from "@/components/studio/single-upload-form";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { formatWallInTimeZone } from "@/lib/auth/beach-time";
import { listStudioBeaches } from "@/lib/media/beaches";
import { formatCaptureTime } from "@/lib/media/capture-time";
import { isSurfDropCaptureLocked } from "@/lib/media/drop-capture-lock";
import { createClient } from "@/lib/supabase/server";

type DropPageProps = {
  params: Promise<{ id: string }>;
};

export const metadata: Metadata = { title: "Surf Drop" };

/** Dynamic drop ids need runtime data (auth + ownership). */
export const instant = false;

export default async function SurfDropDetailPage({ params }: DropPageProps) {
  const { id } = await params;
  const { userId } = await requireRolesOrRedirect("signed-in-account", {
    nextPath: `/studio/drops/${id}`,
  });
  const supabase = await createClient();

  const { data: drop } = await supabase
    .from("surf_drops")
    .select(
      "id, title, beach_id, capture_local_date, capture_start_at, capture_end_at, default_visibility, status, photographer_id, capture_locked_at, beaches(name, timezone)",
    )
    .eq("id", id)
    .maybeSingle();

  if (!drop) {
    notFound();
  }
  if (drop.photographer_id !== userId) {
    // RLS should already hide others' drops; belt-and-suspenders.
    redirect("/studio/drops");
  }

  const { data: media } = await supabase
    .from("media_assets")
    .select(
      "id, media_type, visibility, moderation_status, status, capture_local_date, capture_taken_at, uploaded_at, storage_bucket, owner_media_publications(published_at,withdrawn_at,blocked)",
    )
    .eq("surf_drop_id", id)
    .eq("photographer_id", userId)
    .order("uploaded_at", { ascending: false });

  const beachResult = await listStudioBeaches();
  const beachName =
    drop.beaches && typeof drop.beaches === "object" && "name" in drop.beaches
      ? String((drop.beaches as { name: string }).name)
      : "Beach";
  const timeZone =
    drop.beaches &&
    typeof drop.beaches === "object" &&
    "timezone" in drop.beaches
      ? String((drop.beaches as { timezone: string }).timezone)
      : "";

  if (!timeZone) {
    // Never edit or display capture times in a guessed zone.
    return (
      <StatePanel
        variant="error"
        title="Beach time zone unavailable"
        description="This drop's beach time zone could not be loaded, so capture times can't be shown or edited safely. Try again later."
        action={
          <Link href="/studio/drops" className={secondaryButtonClass}>
            All drops
          </Link>
        }
      />
    );
  }

  return (
    <div className="space-y-10">
      <PageHeader
        eyebrow="Surf Drop"
        title={drop.title}
        description={
          <>
            {beachName} · capture date {drop.capture_local_date} (beach-local window).
            Default visibility: {drop.default_visibility}. Status: {drop.status}.
          </>
        }
        actions={
          <>
            <Link
              href={`/studio/drops/${id}/share`}
              className={primaryButtonClass}
            >
              Share invite / QR
            </Link>
            <Link
              href={`/studio/upload/bulk`}
              className={secondaryButtonClass}
            >
              Bulk upload
            </Link>
            <Link href="/studio/drops" className={secondaryButtonClass}>
              All drops
            </Link>
          </>
        }
      />

      <section className="max-w-xl space-y-4 border border-zinc-200 bg-white p-6">
        <h2 className="text-lg font-semibold text-zinc-900">Manage drop</h2>
        <EditDropForm
          dropId={drop.id}
          title={drop.title}
          captureLocalDate={drop.capture_local_date}
          captureStartAt={drop.capture_start_at}
          captureEndAt={drop.capture_end_at}
          defaultVisibility={drop.default_visibility}
          timeZone={timeZone}
          captureLocked={isSurfDropCaptureLocked(media, {
            captureLockedAt: drop.capture_locked_at,
          })}
        />
      </section>

      <section className="space-y-4">

        <h2 className="text-lg font-semibold text-zinc-900">Media in this drop</h2>
        {!media || media.length === 0 ? (
          <StatePanel
            variant="empty"
            title="No media yet"
            description="Uploads stay private until you explicitly publish. Reports and takedowns still apply."
          />
        ) : (
          <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
            {media.map((item) => (
              <li key={item.id} className="space-y-3 px-4 py-4">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-medium text-zinc-900">
                      {item.media_type} · {item.capture_local_date} ·{" "}
                      {formatCaptureTime(item.capture_taken_at, timeZone, formatWallInTimeZone)}
                    </p>
                    <p className="text-xs text-zinc-500">
                      Bucket {item.storage_bucket} · uploaded{" "}
                      {new Date(item.uploaded_at).toISOString()}
                    </p>
                  </div>
                  <span className="text-sm text-zinc-600">{item.status}</span>
                </div>
                <MediaModerationControls
                  mediaId={item.id}
                  storageBucket={item.storage_bucket}
                  ownerPublication={item.owner_media_publications}
                  visibility={item.visibility}
                  moderationStatus={item.moderation_status}
                  status={item.status}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="max-w-xl space-y-4 border border-zinc-200 bg-white p-6">
        <h2 className="text-lg font-semibold text-zinc-900">Upload into this drop</h2>
        {beachResult.ok ? (
          <SingleUploadForm
            beaches={beachResult.beaches}
            surfDropId={drop.id}
            defaultBeachId={drop.beach_id}
            defaultCaptureDate={drop.capture_local_date}
          />
        ) : (
          <BeachesUnavailablePanel message={beachResult.message} />
        )}
      </section>
    </div>
  );
}
