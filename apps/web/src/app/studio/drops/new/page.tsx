import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { BeachesUnavailablePanel } from "@/components/studio/beaches-unavailable";
import { CreateDropForm } from "@/components/studio/create-drop-form";
import { secondaryButtonClass } from "@/components/ui-links";
import { listStudioBeaches } from "@/lib/media/beaches";

export const metadata: Metadata = { title: "New Surf Drop" };

export default async function NewSurfDropPage() {
  const beachResult = await listStudioBeaches();

  return (
    <div className="space-y-8">
      <PageHeader
        title="New Surf Drop"
        description="Name a capture window at a beach. Times are beach-local (DST-aware) and distinct from upload time."
        actions={
          <Link href="/studio/drops" className={secondaryButtonClass}>
            All drops
          </Link>
        }
      />
      {beachResult.ok ? (
        <div className="max-w-xl border border-zinc-200 bg-white p-6">
          <CreateDropForm beaches={beachResult.beaches} />
        </div>
      ) : (
        <BeachesUnavailablePanel message={beachResult.message} />
      )}
    </div>
  );
}
