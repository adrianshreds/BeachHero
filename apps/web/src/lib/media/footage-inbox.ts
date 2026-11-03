import { createClient } from "@/lib/supabase/server";
import { footageContentUrl } from "@/lib/media/delivery";

export type FootageInboxStatus =
  | "pending_auth"
  | "visible_to_surfer"
  | "withdrawn";

export type FootageInboxItem = {
  candidateId: string;
  authorizationStatus: FootageInboxStatus;
  photographerDisplayName: string;
  beachName: string;
  beachSlug: string;
  mediaType: "photo" | "video";
  captureLocalDate: string;
  previewAvailable: boolean;
  createdAt: string;
  statusLabel: string;
  statusDescription: string;
};

export type FootageInboxResult =
  | { ok: true; items: FootageInboxItem[]; matchingNote: string }
  | { ok: false; items: []; message: string };

const INBOX_SELECT =
  "candidate_id, authorization_status, photographer_display_name, beach_name, beach_slug, media_type, capture_local_date, preview_available, created_at";

function describeStatus(status: FootageInboxStatus): {
  label: string;
  description: string;
} {
  switch (status) {
    case "visible_to_surfer":
      return {
        label: "Authorized preview",
        description:
          "The photographer authorized this private preview for you. It is not public gallery media.",
      };
    case "pending_auth":
      return {
        label: "Awaiting photographer authorization",
        description:
          "A potential capture is pending photographer share approval. No private thumbnail is shown until authorized.",
      };
    case "withdrawn":
      return {
        label: "Access withdrawn",
        description:
          "Authorization was revoked or withdrawn. Private media is no longer available here.",
      };
    default:
      return {
        label: "Unavailable",
        description: "This candidate is not available.",
      };
  }
}

function mapRow(row: {
  candidate_id: string;
  authorization_status: string;
  photographer_display_name: string;
  beach_name: string;
  beach_slug: string;
  media_type: string;
  capture_local_date: string;
  preview_available: boolean;
  created_at: string;
}): FootageInboxItem {
  const status = row.authorization_status as FootageInboxStatus;
  const copy = describeStatus(status);
  return {
    candidateId: row.candidate_id,
    authorizationStatus: status,
    photographerDisplayName: row.photographer_display_name,
    beachName: row.beach_name,
    beachSlug: row.beach_slug,
    mediaType: row.media_type === "video" ? "video" : "photo",
    captureLocalDate: row.capture_local_date,
    previewAvailable: Boolean(row.preview_available),
    createdAt: row.created_at,
    statusLabel: copy.label,
    statusDescription: copy.description,
  };
}

export async function listFootageInbox(): Promise<FootageInboxResult> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return { ok: false, items: [], message: "Sign in required." };
    }

    const { data, error } = await supabase
      .from("footage_inbox")
      .select(INBOX_SELECT)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      return {
        ok: false,
        items: [],
        message: "Your Footage inbox could not be loaded.",
      };
    }

    return {
      ok: true,
      items: (data ?? []).map(mapRow),
      matchingNote:
        "Private candidates appear after consented find-footage matching and photographer authorization. Beach/time overlap alone never unlocks private media or awards SurfHero hours.",
    };
  } catch {
    return {
      ok: false,
      items: [],
      message: "Your Footage inbox could not be loaded.",
    };
  }
}

export async function getFootageCandidateDetail(candidateId: string): Promise<
  | {
      ok: true;
      item: FootageInboxItem;
      previewUrl: string | null;
      previewError: string | null;
    }
  | { ok: false; message: string }
> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("footage_inbox")
      .select(INBOX_SELECT)
      .eq("candidate_id", candidateId)
      .maybeSingle();

    if (error) {
      return { ok: false, message: "Footage item could not be loaded." };
    }
    if (!data) {
      return { ok: false, message: "Footage item not found." };
    }

    const item = mapRow(data);
    if (!item.previewAvailable) {
      return { ok: true, item, previewUrl: null, previewError: null };
    }

    // Proxy URL only — authorization is re-checked on each content request.
    return {
      ok: true,
      item,
      previewUrl: footageContentUrl(item.candidateId),
      previewError: null,
    };
  } catch {
    return { ok: false, message: "Footage item could not be loaded." };
  }
}
