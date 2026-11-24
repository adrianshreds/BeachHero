"use server";

import { revalidatePath } from "next/cache";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { secureHiddenMediaStorage } from "@/lib/media/hidden-media-storage";
import { createClient } from "@/lib/supabase/server";

const ALLOWED_STATUS = new Set([
  "open",
  "in_review",
  "resolved",
  "dismissed",
]);

export type ReportTriageState = {
  ok: boolean;
  message: string | null;
};

export async function triageModerationReportAction(
  _prev: ReportTriageState,
  formData: FormData,
): Promise<ReportTriageState> {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/reports" });

  const reportId = String(formData.get("report_id") ?? "").trim();
  const status = String(formData.get("status") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();

  if (!reportId || !ALLOWED_STATUS.has(status)) {
    return { ok: false, message: "Choose a valid triage status." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("triage_moderation_report", {
    p_report_id: reportId,
    p_status: status,
    p_notes: notes || null,
  });

  if (error) {
    const msg = error.message ?? "";
    if (/already has status/i.test(msg)) {
      return { ok: false, message: "Report is already in that status." };
    }
    if (/moderator role required|authentication required/i.test(msg)) {
      return { ok: false, message: "Moderator access required." };
    }
    if (/not found/i.test(msg)) {
      return { ok: false, message: "Report not found." };
    }
    return {
      ok: false,
      message:
        "Triage failed. Status was not changed without a durable audit entry.",
    };
  }

  revalidatePath("/mod/reports");
  revalidatePath(`/mod/reports/${reportId}`);
  return {
    ok: true,
    message:
      "Report triage saved with audit log. This does not take down media by itself.",
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HideMediaState = {
  ok: boolean;
  message: string | null;
  /** Set when the stored file is not known to be secured: confirmed pending, or unknown. */
  storage?: "pending" | "unknown";
};

/**
 * TES-3: moderator hide. One audited RPC removes the media from every public
 * surface (gallery, app content proxy), blocks owner republication and, when a
 * report id is given, resolves that report in the same transaction. Retrying on
 * hidden media changes nothing.
 */
export async function hideReportedMediaAction(
  _prev: HideMediaState,
  formData: FormData,
): Promise<HideMediaState> {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/reports" });

  const mediaId = String(formData.get("media_id") ?? "").trim();
  const reportId = String(formData.get("report_id") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();

  if (!UUID_RE.test(mediaId) || (reportId && !UUID_RE.test(reportId))) {
    return { ok: false, message: "This media or report could not be identified." };
  }
  if (!notes) {
    return { ok: false, message: "Describe the policy violation before hiding." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("moderator_hide_media", {
    p_media_id: mediaId,
    p_report_id: reportId || null,
    p_notes: notes,
  });

  if (error) {
    const msg = error.message ?? "";
    if (/moderator role required|authentication required/i.test(msg)) {
      return { ok: false, message: "Moderator access required." };
    }
    if (/not found/i.test(msg)) {
      return { ok: false, message: "Media or report not found." };
    }
    return { ok: false, message: "Hide failed. Nothing was changed." };
  }

  revalidatePath("/mod/reports");
  if (reportId) revalidatePath(`/mod/reports/${reportId}`);
  const outcome = (data as { outcome?: string } | null)?.outcome;

  // Success means links shared before the hide stop working too, so the
  // private original must leave the uploader's folder. If that step fails the
  // media stays hidden in the app, the original is kept, and the moderator
  // can retry (resubmitting hide or "Finish securing file").
  const secured = await secureHiddenMediaStorage(mediaId);
  if (!secured.ok) {
    return secured.reason === "storage_error"
      ? { ok: false, message: NOT_SECURED_MESSAGE, storage: "pending" }
      : { ok: false, message: UNCONFIRMED_HIDE_MESSAGE, storage: "unknown" };
  }
  if (outcome === "already_hidden") {
    return {
      ok: true,
      message: secured.moved
        ? "This media was already hidden. Its stored file is now secured."
        : "This media was already hidden. Nothing changed.",
    };
  }
  return {
    ok: true,
    message:
      "Media hidden from the public gallery with an audit entry. Links shared before the hide no longer work.",
  };
}

const NOT_SECURED_MESSAGE =
  "Hidden from the public gallery, but the stored file is not secured yet, so a link shared earlier may still work. Use \"Finish securing file\" to retry. The original is kept.";

// Storage could not say where the file is (for example, its checks failed), so
// do not claim it is secured or that it is not.
const UNCONFIRMED_HIDE_MESSAGE =
  "Hidden from the public gallery, but we could not confirm whether the stored file is secured, so a link shared earlier may still work. Use \"Finish securing file\" to check again.";

/**
 * TES-3 retry path: finish moving a hidden item's private original out of the
 * uploader's folder. Only acts on media a moderator already hid. Safe to repeat.
 */
export async function secureHiddenMediaAction(
  _prev: HideMediaState,
  formData: FormData,
): Promise<HideMediaState> {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/reports" });

  const mediaId = String(formData.get("media_id") ?? "").trim();
  if (!UUID_RE.test(mediaId)) {
    return { ok: false, message: "This media could not be identified." };
  }

  const secured = await secureHiddenMediaStorage(mediaId);
  revalidatePath("/mod/reports");
  if (secured.ok) {
    return {
      ok: true,
      message: "The stored file is secured. Links shared before the hide no longer work.",
    };
  }
  if (secured.reason === "not_hidden") return { ok: false, message: "This media is not hidden." };
  if (secured.reason === "not_found") return { ok: false, message: "Media not found." };
  if (secured.reason === "unconfirmed") {
    return {
      ok: false,
      message: "Could not confirm whether the stored file is secured, so a link shared before the hide may still work. Try again.",
      storage: "unknown",
    };
  }
  return {
    ok: false,
    message: "Could not secure the stored file. Nothing was lost; try again.",
    storage: "pending",
  };
}
