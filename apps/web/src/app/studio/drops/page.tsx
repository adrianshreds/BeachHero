import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Drops" };

export default async function StudioDropsPage() {
  const { userId } = await requireRolesOrRedirect(["photographer", "moderator"], {
    nextPath: "/studio/drops",
  });
  const supabase = await createClient();
  const { data: drops } = await supabase
    .from("surf_drops")
    .select(
      "id, title, capture_local_date, capture_start_at, capture_end_at, default_visibility, status, beaches(name)",
    )
    .eq("photographer_id", userId)
    .order("created_at", { ascending: false });

  return (
    <div className="space-y-8">
      <PageHeader
        title="Surf Drops"
        description="Your drops by beach and capture window. Only you (and moderators) can see private drop contents."
        actions={
          <>
            <Link href="/studio/drops/new" className={primaryButtonClass}>
              New drop
            </Link>
            <Link href="/studio/upload" className={secondaryButtonClass}>
              Upload media
            </Link>
          </>
        }
      />

      {!drops || drops.length === 0 ? (
        <StatePanel
          variant="empty"
          title="No drops yet"
          description="Create a Surf Drop with a beach and beach-local capture window, then upload private media into it."
          action={
            <Link href="/studio/drops/new" className={primaryButtonClass}>
              Create Surf Drop
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {drops.map((drop) => {
            const beachName =
              drop.beaches &&
              typeof drop.beaches === "object" &&
              "name" in drop.beaches
                ? String((drop.beaches as { name: string }).name)
                : "Beach";
            return (
              <li key={drop.id}>
                <Link
                  href={`/studio/drops/${drop.id}`}
                  className="flex flex-col gap-1 px-4 py-4 hover:bg-zinc-50 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium text-zinc-900">{drop.title}</p>
                    <p className="text-sm text-zinc-600">
                      {beachName} · {drop.capture_local_date} ·{" "}
                      {drop.default_visibility}
                    </p>
                  </div>
                  <span className="text-sm text-zinc-500">{drop.status}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
