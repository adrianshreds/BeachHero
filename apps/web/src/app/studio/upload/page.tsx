import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { BeachesUnavailablePanel } from "@/components/studio/beaches-unavailable";
import { SingleUploadForm } from "@/components/studio/single-upload-form";
import { secondaryButtonClass } from "@/components/ui-links";
import { listStudioBeaches } from "@/lib/media/beaches";

export const metadata: Metadata = { title: "Upload" };

type UploadPageProps = {
  searchParams: Promise<{ drop?: string }>;
};

export default async function StudioUploadPage({ searchParams }: UploadPageProps) {
  const params = await searchParams;
  const beachResult = await listStudioBeaches();

  return (
    <div className="space-y-8">
      <PageHeader
        title="Upload media"
        description="Upload a private photo or video. Enter the beach and beach-local capture date manually; exact time is optional and separate from upload time. Your upload stays private until you explicitly publish it."
        actions={
          <Link href="/studio/drops/new" className={secondaryButtonClass}>
            New Surf Drop
          </Link>
        }
      />
      {beachResult.ok ? (
        <div className="max-w-xl border border-zinc-200 bg-white p-6">
          <SingleUploadForm
            beaches={beachResult.beaches}
            surfDropId={params.drop}
          />
        </div>
      ) : (
        <BeachesUnavailablePanel message={beachResult.message} />
      )}
      <p className="text-sm text-zinc-500">
        Prefer many files?{" "}
        <Link href="/studio/upload/bulk" className="underline underline-offset-2">
          Open bulk upload
        </Link>
        .
      </p>
    </div>
  );
}
