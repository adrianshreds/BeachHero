import { StatePanel } from "@/components/state-panel";

export default function Loading() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-12 sm:px-6">
      <StatePanel variant="loading" title="Loading results…" />
    </main>
  );
}
