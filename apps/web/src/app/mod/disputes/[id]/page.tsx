import type { Metadata } from "next";
import { ClaimDetail } from "@/components/claims/claim-detail";

export const metadata: Metadata = { title: "Review dispute" };

export default async function ClaimDisputeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClaimDetail id={id} role="moderator" />;
}
