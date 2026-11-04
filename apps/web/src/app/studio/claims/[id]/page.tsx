import type { Metadata } from "next";
import { ClaimDetail } from "@/components/claims/claim-detail";

export const metadata: Metadata = { title: "Review claim" };

export default async function PhotographerClaimDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClaimDetail id={id} role="photographer" />;
}
