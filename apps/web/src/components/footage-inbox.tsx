import Link from "next/link";
import { StatePanel } from "@/components/state-panel";
import type { FootageInboxItem } from "@/lib/media/footage-inbox";

type FootageInboxProps = {
  result:
    | { ok: true; items: FootageInboxItem[]; matchingNote: string }
    | { ok: false; items: []; message: string };
};

function statusTone(status: FootageInboxItem["authorizationStatus"]): string {
  switch (status) {
    case "visible_to_surfer":
      return "border-emerald-200 bg-emerald-50 text-emerald-900";
    case "pending_auth":
      return "border-amber-200 bg-amber-50 text-amber-900";
    case "withdrawn":
      return "border-zinc-200 bg-zinc-50 text-zinc-700";
    default:
      return "border-zinc-200 bg-white text-zinc-700";
  }
}

export function FootageInboxList({ result }: FootageInboxProps) {
  if (!result.ok) {
    return (
      <StatePanel
        variant="error"
        title="Inbox unavailable"
        description={result.message}
      />
    );
  }

  return (
    <div className="space-y-6">
      <p className="border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm leading-6 text-zinc-600">
        {result.matchingNote}
      </p>

      {result.items.length === 0 ? (
        <StatePanel
          variant="empty"
          title="No footage found yet"
          description="Nothing shareable is in your inbox yet. After you consent to find-footage, pending candidates wait for photographer authorization — overlap alone never unlocks private media."
          action={
            <Link href="/onboarding/find-footage" className="text-sm font-medium underline">
              Find my last surf footage
            </Link>
          }
        />
      ) : (
        <ul className="space-y-3">
          {result.items.map((item) => (
            <li key={item.candidateId}>
              <Link
                href={`/app/footage/${item.candidateId}`}
                className="block border border-zinc-200 bg-white p-4 hover:border-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-zinc-900">
                      {item.beachName}
                    </p>
                    <p className="text-xs text-zinc-500">
                      {item.mediaType === "video" ? "Video" : "Photo"} ·{" "}
                      {item.captureLocalDate} · {item.photographerDisplayName}
                    </p>
                  </div>
                  <span
                    className={`rounded px-2 py-1 text-[11px] font-medium ${statusTone(item.authorizationStatus)}`}
                  >
                    {item.statusLabel}
                  </span>
                </div>
                <p className="mt-3 text-sm leading-6 text-zinc-600">
                  {item.statusDescription}
                </p>
                {item.previewAvailable ? (
                  <p className="mt-2 text-xs font-medium text-emerald-800">
                    Authorized private preview available
                  </p>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
