import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { DropReferralSharePanel } from "@/components/studio/drop-referral-share";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

type SharePageProps = {
  params: Promise<{ id: string }>;
};

export const metadata: Metadata = { title: "Share Surf Drop invite" };

export default async function SurfDropSharePage({ params }: SharePageProps) {
  const { id } = await params;
  const { userId } = await requireRolesOrRedirect(["photographer", "moderator"], {
    nextPath: `/studio/drops/${id}/share`,
  });
  const supabase = await createClient();

  const { data: drop } = await supabase
    .from("surf_drops")
    .select(
      "id, title, beach_id, capture_local_date, photographer_id, beaches(name, slug, timezone)",
    )
    .eq("id", id)
    .maybeSingle();

  if (!drop) notFound();
  if (drop.photographer_id !== userId) {
    redirect("/studio/drops");
  }

  const { data: tokens } = await supabase
    .from("referral_tokens")
    .select("id, status, expires_at, revoked_at, prefill_local_date, created_at")
    .eq("photographer_id", userId)
    .eq("surf_drop_id", id)
    .order("created_at", { ascending: false })
    .limit(20);

  const beachName =
    drop.beaches && typeof drop.beaches === "object" && "name" in drop.beaches
      ? String((drop.beaches as { name: string }).name)
      : "Beach";

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Referral / QR"
        title={`Share ${drop.title}`}
        description={
          <>
            Create a scoped invite for {beachName} on {drop.capture_local_date}.
            The link opens the public gallery for this beach and date. It never
            unlocks private media or proves a surfer appeared in a photo.
          </>
        }
        actions={
          <Link href={`/studio/drops/${id}`} className={secondaryButtonClass}>
            Back to drop
          </Link>
        }
      />

      <DropReferralSharePanel
        dropId={drop.id}
        tokens={(tokens ?? []).map((row) => ({
          id: row.id,
          status: row.status,
          expiresAt: row.expires_at,
          revokedAt: row.revoked_at,
          prefillLocalDate: row.prefill_local_date,
          createdAt: row.created_at,
        }))}
      />

      <StatePanel
        variant="empty"
        title="Privacy reminder"
        description="Show the QR at the booth or share the link. Raw invite secrets are displayed once when created. Expired or revoked invites show an unavailable notice with a link to browse beaches."
      />
    </div>
  );
}
