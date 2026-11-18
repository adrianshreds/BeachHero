import Link from "next/link";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";

export default function StudioNotFound() {
  return (
    <StatePanel
      variant="empty"
      title="This drop or claim doesn't exist or isn't yours."
      action={
        <Link href="/studio" className={secondaryButtonClass}>
          Back to Studio
        </Link>
      }
    />
  );
}
