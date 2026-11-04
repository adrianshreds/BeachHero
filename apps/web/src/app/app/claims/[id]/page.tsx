import type { Metadata } from "next";
import { ClaimDetail } from "@/components/claims/claim-detail";

export const metadata: Metadata = { title: "Claim detail" };

export default async function SurferClaimDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClaimDetail id={id} role="surfer" />;
}
