import type { Metadata } from "next";
import { ClaimList } from "@/components/claims/claim-list";

export const metadata: Metadata = { title: "Claims" };

export default function ClaimsPage() {
  return <ClaimList role="surfer" />;
}
