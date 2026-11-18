import Link from "next/link";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";

export default function ModerationNotFound() {
  return (
    <StatePanel
      variant="empty"
      title="This report, dispute or session doesn't exist."
      action={
        <Link href="/mod" className={secondaryButtonClass}>
          Back to moderation
        </Link>
      }
    />
  );
}
