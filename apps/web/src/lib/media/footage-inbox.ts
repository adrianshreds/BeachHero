import { createClient } from "@/lib/supabase/server";
import { mintAuthorizedMediaUrl } from "@/lib/media/signed-url";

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
      .select(
        "candidate_id, authorization_status, photographer_display_name, beach_name, beach_slug, media_type, capture_local_date, preview_available, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      return {
        ok: false,
        items: [],
        message: "Your Footage inbox could not be loaded.",
      };
    }

    const items: FootageInboxItem[] = (data ?? []).map((row) => {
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
    });

    return {
      ok: true,
      items,
      matchingNote:
        "Automatic beach/time matching (HERO-16) is not live yet. This inbox only shows existing authorization records. Beach/time overlap alone never unlocks private media.",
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
      .select(
        "candidate_id, authorization_status, photographer_display_name, beach_name, beach_slug, media_type, capture_local_date, preview_available, created_at, media_asset_id",
      )
      .eq("candidate_id", candidateId)
      .maybeSingle();

    if (error) {
      return { ok: false, message: "Footage item could not be loaded." };
    }
    if (!data) {
      return { ok: false, message: "Footage item not found." };
    }

    const status = data.authorization_status as FootageInboxStatus;
    const copy = describeStatus(status);
    const item: FootageInboxItem = {
      candidateId: data.candidate_id,
      authorizationStatus: status,
      photographerDisplayName: data.photographer_display_name,
      beachName: data.beach_name,
      beachSlug: data.beach_slug,
      mediaType: data.media_type === "video" ? "video" : "photo",
      captureLocalDate: data.capture_local_date,
      previewAvailable: Boolean(data.preview_available),
      createdAt: data.created_at,
      statusLabel: copy.label,
      statusDescription: copy.description,
    };

    if (!item.previewAvailable) {
      return { ok: true, item, previewUrl: null, previewError: null };
    }

    const signed = await mintAuthorizedMediaUrl(data.media_asset_id);
    if (!signed.ok) {
      return {
        ok: true,
        item,
        previewUrl: null,
        previewError: signed.message,
      };
    }

    return { ok: true, item, previewUrl: signed.url, previewError: null };
  } catch {
    return { ok: false, message: "Footage item could not be loaded." };
  }
}
