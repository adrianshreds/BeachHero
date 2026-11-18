import Link from "next/link";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";

export default function SurferAppNotFound() {
  return (
    <StatePanel
      variant="empty"
      title="This claim or session doesn't exist or isn't yours."
      action={
        <Link href="/app" className={secondaryButtonClass}>
          Back to surfer home
        </Link>
      }
    />
  );
}
