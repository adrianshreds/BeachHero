import Link from "next/link";
import { redirect } from "next/navigation";
import { cancelFindFootageAction } from "@/app/actions/onboarding";
import { AuthForm } from "@/components/auth-form";
import { FootageInboxList } from "@/components/footage-inbox";
import { PublicGallery } from "@/components/public-gallery";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { listFootageInbox } from "@/lib/media/footage-inbox";
import {
  listPublicGalleryForBeach,
  type PublicGalleryItem,
  type PublicGalleryResult,
} from "@/lib/media/gallery";
import { createClient } from "@/lib/supabase/server";

type ResultsPageProps = {
  searchParams: Promise<{ requestId?: string; status?: string }>;
};

function statusTitle(status: string | undefined): string {
  switch (status) {
    case "matched_pending":
      return "Awaiting photographer";
    case "no_shareable_yet":
      return "No shareable footage yet";
    case "cancelled":
      return "Search cancelled";
    case "match_failed":
      return "Matching failed";
    case "already_searching":
      return "Searching";
    default:
      return "Search status";
  }
}

export default async function FindFootageResultsPage({
  searchParams,
}: ResultsPageProps) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage%2Fresults");
  }

  const params = await searchParams;
  const requestId = params.requestId;
  if (!requestId) {
    redirect("/onboarding/find-footage");
  }

  const { data: request } = await supabase
    .from("footage_search_requests")
    .select(
      "id, status, local_surf_date, beach_id, consent_at, beaches(name, slug, timezone)",
    )
    .eq("id", requestId)
    .eq("surfer_id", user.id)
    .maybeSingle();

  if (!request) {
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-12 sm:px-6">
        <StatePanel
          variant="error"
          title="Search not found"
          action={
            <Link href="/onboarding/find-footage" className={primaryButtonClass}>
              New search
            </Link>
          }
        />
      </main>
    );
  }

  const beach =
    request.beaches && typeof request.beaches === "object"
      ? (request.beaches as { name?: string; slug?: string; timezone?: string })
      : null;
  const beachSlug = beach?.slug ?? null;
  const title = statusTitle(
    request.status === "cancelled" ? "cancelled" : params.status,
  );

  const gallery = beachSlug
    ? await listPublicGalleryForBeach(beachSlug, { limit: 48 })
    : {
        ok: false as const,
        items: [] as PublicGalleryItem[],
        message: "Beach unavailable.",
      };
  const sameDayResult: PublicGalleryResult = gallery.ok
    ? {
        ok: true,
        items: gallery.items.filter(
          (item) => item.captureLocalDate === request.local_surf_date,
        ),
      }
    : { ok: false, items: [], message: gallery.message };

  const inbox = await listFootageInbox();
  const relatedInbox = inbox.ok
    ? {
        ...inbox,
        items: inbox.items.filter(
          (item) =>
            !beachSlug ||
            item.beachSlug === beachSlug ||
            item.captureLocalDate === request.local_surf_date,
        ),
      }
    : inbox;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-10 px-4 py-12 sm:px-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          {title}
        </h1>
        <p className="text-sm text-zinc-600">
          {request.status === "cancelled" && !request.beach_id
            ? "Search details were cleared for privacy."
            : `${beach?.name ?? "Beach"} · ${request.local_surf_date ?? "—"}`}
        </p>
      </header>

      {beachSlug ? (
        <PublicGallery
          beachName={beach?.name ?? "this beach"}
          beachSlug={beachSlug}
          result={sameDayResult}
        />
      ) : null}

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-lg font-semibold text-zinc-900">Your Footage</h2>
          <Link href="/app/footage" className="text-sm font-medium underline">
            Inbox
          </Link>
        </div>
        <FootageInboxList result={relatedInbox} />
      </section>

      <div className="flex flex-wrap gap-3">
        <Link href="/app" className={primaryButtonClass}>
          Done
        </Link>
        <Link href="/onboarding/find-footage" className={secondaryButtonClass}>
          New search
        </Link>
        {request.status !== "cancelled" ? (
          <AuthForm
            action={cancelFindFootageAction}
            submitLabel="Cancel search"
            pendingLabel="Cancelling…"
          >
            <input type="hidden" name="request_id" value={request.id} />
          </AuthForm>
        ) : null}
      </div>
    </main>
  );
}
