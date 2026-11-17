import { StatePanel } from "@/components/state-panel";

// Rankings are retired (HERO-44): neutral copy, no score/hour promise.
export default function Loading() {
  return <StatePanel variant="loading" title="Loading page…" />;
}
