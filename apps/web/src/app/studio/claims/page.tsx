import type { Metadata } from "next";
import { ClaimList } from "@/components/claims/claim-list";

export const metadata: Metadata = { title: "Review claims" };

export default function StudioClaimsPage() {
  return <ClaimList role="photographer" />;
}
