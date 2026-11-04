import type { Metadata } from "next";
import { ClaimList } from "@/components/claims/claim-list";

export const metadata: Metadata = { title: "Claim disputes" };

export default function ClaimDisputesPage() {
  return <ClaimList role="moderator" />;
}
