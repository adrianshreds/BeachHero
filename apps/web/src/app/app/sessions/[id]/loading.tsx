import { StatePanel } from "@/components/state-panel";

export default function SessionDetailLoading() {
  return (
    <StatePanel
      variant="loading"
      title="Loading session"
      description="Fetching your private self-reported session."
    />
  );
}
