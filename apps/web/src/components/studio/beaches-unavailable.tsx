import { StatePanel } from "@/components/state-panel";

export function BeachesUnavailablePanel({ message }: { message: string }) {
  return (
    <StatePanel
      variant="error"
      title="Beaches unavailable for upload"
      description={message}
    />
  );
}
