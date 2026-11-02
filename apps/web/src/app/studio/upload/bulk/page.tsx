import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { BeachesUnavailablePanel } from "@/components/studio/beaches-unavailable";
import { BulkUploadQueue } from "@/components/studio/bulk-upload-queue";
import { secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { listStudioBeaches } from "@/lib/media/beaches";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Bulk upload" };

export default async function StudioBulkUploadPage() {
  const { userId } = await requireRolesOrRedirect(["photographer", "moderator"], {
    nextPath: "/studio/upload/bulk",
  });
  const beachResult = await listStudioBeaches();
  const supabase = await createClient();
  const { data: drops } = await supabase
    .from("surf_drops")
    .select("id, title, beach_id, capture_local_date")
    .eq("photographer_id", userId)
    .order("created_at", { ascending: false });

  return (
    <div className="space-y-8">
      <PageHeader
        title="Bulk upload"
        description="Laptop-friendly drag-and-drop queue. Each file validates and uploads independently to private Storage. Failed files can retry without clearing successes."
        actions={
          <>
            <Link href="/studio/upload" className={secondaryButtonClass}>
              Single upload
            </Link>
            <Link href="/studio/drops" className={secondaryButtonClass}>
              Surf Drops
            </Link>
          </>
        }
      />
      {beachResult.ok ? (
        <div className="border border-zinc-200 bg-white p-4 sm:p-6">
          <BulkUploadQueue beaches={beachResult.beaches} drops={drops ?? []} />
        </div>
      ) : (
        <BeachesUnavailablePanel message={beachResult.message} />
      )}
    </div>
  );
}
