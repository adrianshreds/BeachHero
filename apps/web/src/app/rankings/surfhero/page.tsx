import { PageHeader } from "@/components/page-header";

// Retired page: parent access gates remain; do not fetch private history.
export default function RetiredPage() {
  return <PageHeader title="Rankings unavailable" description="Session logging, hour confirmation and SurfHero rankings are not available in this MVP." />;
}
