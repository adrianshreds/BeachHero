import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Session reviews" };

// Retired page: parent access gates remain; do not fetch private history.
export default function RetiredPage() {
  return <PageHeader title="Sessions unavailable" description="Session logging, hour confirmation and SurfHero rankings are not available in this MVP." />;
}
