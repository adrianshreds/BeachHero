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

function statusCopy(status: string | undefined): {
  title: string;
  body: string;
} {
  switch (status) {
    case "matched_pending":
      return {
        title: "Awaiting photographer",
        body: "Possible private captures are pending photographer authorization. Overlap alone never unlocks private media.",
      };
    case "no_shareable_yet":
      return {
        title: "No shareable footage yet",
        body: "We have not found shareable private footage for this window. Public gallery results below are approved public media only — not proof you were photographed.",
      };
    case "cancelled":
      return {
        title: "Search cancelled",
        body: "Matching consent was withdrawn for this request. Previously authorized private previews stop on the next check.",
      };
    case "already_searching":
      return {
        title: "Searching",
        body: "Your private discovery request is active. Check Your Footage for authorization updates.",
      };
    default:
      return {
        title: "Footage search status",
        body: "Private discovery never awards SurfHero hours and never claims a photographer definitely captured you.",
      };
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
          description="That private discovery request is missing or not yours."
          action={
            <Link href="/onboarding/find-footage" className={primaryButtonClass}>
              Start again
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
  const copy = statusCopy(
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
      <header className="space-y-3">
        <p className="text-xs font-medium uppercase tracking-[0.14em] text-zinc-500">
          Find footage results
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          {copy.title}
        </h1>
        <p className="text-sm leading-6 text-zinc-600">{copy.body}</p>
        <p className="text-sm text-zinc-600">
          {beach?.name ?? "Beach"} · {request.local_surf_date}
          {beach?.timezone ? (
            <>
              {" "}
              · <span className="font-mono text-xs">{beach.timezone}</span>
            </>
          ) : null}{" "}
          · request {request.status}
        </p>
      </header>

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-lg font-semibold text-zinc-900">
            Public gallery near this day
          </h2>
          {beachSlug ? (
            <Link
              href={`/beaches/${beachSlug}`}
              className="text-sm font-medium underline"
            >
              Open full beach gallery
            </Link>
          ) : null}
        </div>
        {beachSlug ? (
          <PublicGallery
            beachName={beach?.name ?? "this beach"}
            beachSlug={beachSlug}
            result={sameDayResult}
          />
        ) : (
          <StatePanel
            variant="empty"
            title="No public hits for that local date"
            description="Approved public gallery media for other days may still appear on the beach page. Public hits are never private candidate previews."
          />
        )}
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-lg font-semibold text-zinc-900">
            Your Footage (private)
          </h2>
          <Link href="/app/footage" className="text-sm font-medium underline">
            Open inbox
          </Link>
        </div>
        <FootageInboxList result={relatedInbox} />
      </section>

      <section className="flex flex-col gap-4 border border-zinc-200 bg-white p-6 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2 text-sm text-zinc-600">
          <p className="font-medium text-zinc-900">Next steps</p>
          <p>
            “That’s me” claims ship in HERO-17 — use Your Footage when a
            photographer authorizes a preview. You can cancel this discovery and
            withdraw matching consent anytime.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:items-end">
          <Link href="/app" className={primaryButtonClass}>
            Surfer home
          </Link>
          <Link
            href="/onboarding/find-footage"
            className={secondaryButtonClass}
          >
            New search
          </Link>
          {request.status !== "cancelled" ? (
            <AuthForm
              action={cancelFindFootageAction}
              submitLabel="Cancel search & withdraw consent"
              pendingLabel="Cancelling…"
            >
              <input type="hidden" name="request_id" value={request.id} />
            </AuthForm>
          ) : null}
        </div>
      </section>
    </main>
  );
}
