"use server";

import { revalidatePath } from "next/cache";
import {
  BeachTimeError,
  beachLocalDateAndTimesToUtc,
} from "@/lib/auth/beach-time";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import {
  canSurferDeleteSession,
  canSurferEditSession,
} from "@/lib/sessions/status";
import { createClient } from "@/lib/supabase/server";

export type SessionActionResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
  sessionId?: string;
};

async function requireSurfer() {
  return requireRolesOrRedirect(["surfer", "moderator"], {
    nextPath: "/app/sessions",
  });
}

async function loadBeachTimezone(
  beachId: string,
): Promise<{ id: string; timezone: string; name: string } | null> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("beaches")
    .select("id, timezone, name")
    .eq("id", beachId)
    .eq("is_public", true)
    .maybeSingle();
  return data;
}

function parseIntent(formData: FormData): "draft" | "submit" {
  const intent = String(formData.get("intent") ?? "draft");
  return intent === "submit" ? "submit" : "draft";
}

function parseNotes(formData: FormData): string | null {
  const notes = String(formData.get("surfer_notes") ?? "").trim();
  if (notes.length > 2000) {
    throw new BeachTimeError("Notes must be 2000 characters or fewer.");
  }
  return notes.length > 0 ? notes : null;
}

function mapSessionWriteError(error: { message?: string; code?: string } | null): string {
  const message = error?.message ?? "";
  if (message.includes("surf_sessions_no_overlap") || error?.code === "23P01") {
    return "That time overlaps another submitted or in-review session. Adjust the window or open the existing session.";
  }
  if (message.includes("local_surf_date must match")) {
    return "Surf date must match the beach-local start date.";
  }
  if (
    message.includes("must share the same beach")
    || message.includes("must share the same local surf date")
    || message.includes("beach/date must match")
  ) {
    return "Beach and date must match the linked footage-discovery request.";
  }
  if (
    message.includes("while linked to a SurfHero session")
    || message.includes("while linked to a discovery request")
  ) {
    return "Beach and date stay locked together for linked discovery and SurfHero sessions. Use a linked correction, or adjust times only.";
  }
  if (message.includes("already linked")) {
    return "That footage-discovery request is already linked to a SurfHero session.";
  }
  if (
    message.includes("must use the validated link RPC")
    || message.includes("cannot rebind")
    || message.includes("same surfer")
  ) {
    return "That discovery↔SurfHero link is not allowed.";
  }
  if (message.includes("clients may only") || message.includes("clients cannot")) {
    return "That change is not allowed for self-reported sessions.";
  }
  if (
    message.includes("confirm_surf_session")
    || message.includes("re-confirmed")
    || message.includes("open for confirmation")
    || message.includes("Did you surf")
  ) {
    return message;
  }
  if (message.includes("eligible minutes") || message.includes("manipulate eligible")) {
    return "Eligible minutes can only be set by moderator approval.";
  }
  return error?.message ?? "Could not save the surf session.";
}

export async function createSurfSessionAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  const { userId } = await requireSurfer();
  const supabase = await createClient();

  const beachId = String(formData.get("beach_id") ?? "").trim();
  const localDate = String(formData.get("local_surf_date") ?? "").trim();
  const startLocal = String(formData.get("start_local") ?? "").trim();
  const endLocal = String(formData.get("end_local") ?? "").trim();
  const intent = parseIntent(formData);
  const footageSearchId = String(formData.get("footage_search_id") ?? "").trim();

  let notes: string | null;
  try {
    notes = parseNotes(formData);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Invalid notes.",
    };
  }

  if (!beachId || !localDate || !startLocal || !endLocal) {
    return { ok: false, message: "Beach, date, and start/end times are required." };
  }

  const beach = await loadBeachTimezone(beachId);
  if (!beach) {
    return { ok: false, message: "Choose a valid public beach." };
  }

  let range;
  try {
    range = beachLocalDateAndTimesToUtc({
      localSurfDate: localDate,
      startTime: startLocal,
      endTime: endLocal,
      timeZone: beach.timezone,
    });
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof BeachTimeError
          ? error.message
          : "Invalid beach-local session times.",
    };
  }

  // Discovery-prefilled path is one DB transaction (create/attach/submit).
  if (footageSearchId) {
    const created = await supabase.rpc("create_surf_session_from_discovery", {
      p_footage_search_id: footageSearchId,
      p_beach_id: beach.id,
      p_local_surf_date: localDate,
      p_start_at: range.startUtc.toISOString(),
      p_end_at: range.endUtc.toISOString(),
      p_notes: notes,
      p_submit: intent === "submit",
    });

    if (created.error || !created.data) {
      return { ok: false, message: mapSessionWriteError(created.error) };
    }

    const sessionId = created.data as string;
    const { data: createdRow } = await supabase
      .from("surf_sessions")
      .select("id, status")
      .eq("id", sessionId)
      .maybeSingle();

    revalidatePath("/app/sessions");
    revalidatePath(`/app/sessions/${sessionId}`);

    return {
      ok: true,
      sessionId,
      redirectTo: `/app/sessions/${sessionId}`,
      message:
        createdRow?.status === "needs_review"
          ? "Session saved and queued for review because the duration looks unusually long."
          : intent === "submit"
            ? "Session submitted for confirmation. It is still self-reported — not GPS verified."
            : "Private draft saved and linked to your footage-discovery request.",
    };
  }

  const status = intent === "submit" ? "submitted" : "draft";
  const { data, error } = await supabase
    .from("surf_sessions")
    .insert({
      surfer_id: userId,
      beach_id: beach.id,
      source: "self_reported",
      purpose: "surf_hours",
      local_surf_date: localDate,
      start_at: range.startUtc.toISOString(),
      end_at: range.endUtc.toISOString(),
      status,
      surfer_notes: notes,
    })
    .select("id, status")
    .single();

  if (error || !data) {
    return { ok: false, message: mapSessionWriteError(error) };
  }

  revalidatePath("/app/sessions");
  revalidatePath(`/app/sessions/${data.id}`);

  return {
    ok: true,
    sessionId: data.id,
    redirectTo: `/app/sessions/${data.id}`,
    message:
      data.status === "needs_review"
        ? "Session saved and queued for review because the duration looks unusually long."
        : intent === "submit"
          ? "Session submitted for confirmation. It is still self-reported — not GPS verified."
          : "Private draft saved. Submit when you are ready to confirm SurfHero hours.",
  };
}

export async function updateSurfSessionAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  const { userId } = await requireSurfer();
  const supabase = await createClient();

  const sessionId = String(formData.get("session_id") ?? "").trim();
  const beachId = String(formData.get("beach_id") ?? "").trim();
  const localDate = String(formData.get("local_surf_date") ?? "").trim();
  const startLocal = String(formData.get("start_local") ?? "").trim();
  const endLocal = String(formData.get("end_local") ?? "").trim();
  const intent = parseIntent(formData);

  let notes: string | null;
  try {
    notes = parseNotes(formData);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Invalid notes.",
    };
  }

  if (!sessionId || !beachId || !localDate || !startLocal || !endLocal) {
    return { ok: false, message: "Session, beach, date, and times are required." };
  }

  const { data: existing, error: loadError } = await supabase
    .from("surf_sessions")
    .select("id, surfer_id, status, source, beach_id, local_surf_date, confirmation")
    .eq("id", sessionId)
    .maybeSingle();

  if (loadError || !existing || existing.surfer_id !== userId) {
    return { ok: false, message: "Surf session not found for your account." };
  }
  if (!canSurferEditSession(existing.status)) {
    return {
      ok: false,
      message: "This session is locked after review. Ask a moderator if a correction is needed.",
    };
  }

  const beach = await loadBeachTimezone(beachId);
  if (!beach) {
    return { ok: false, message: "Choose a valid public beach." };
  }

  let range;
  try {
    range = beachLocalDateAndTimesToUtc({
      localSurfDate: localDate,
      startTime: startLocal,
      endTime: endLocal,
      timeZone: beach.timezone,
    });
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof BeachTimeError
          ? error.message
          : "Invalid beach-local session times.",
    };
  }

  const { data: linkedDiscovery } = await supabase
    .from("footage_search_requests")
    .select("id")
    .eq("surf_session_id", sessionId)
    .eq("surfer_id", userId)
    .limit(1)
    .maybeSingle();

  const beachOrDateChanged =
    existing.beach_id !== beach.id
    || existing.local_surf_date !== localDate;

  // Linked pairs must correct beach/date together; times-only edits stay direct.
  if (linkedDiscovery && beachOrDateChanged) {
    const corrected = await supabase.rpc("correct_linked_discovery_session", {
      p_session_id: sessionId,
      p_beach_id: beach.id,
      p_local_surf_date: localDate,
      p_start_at: range.startUtc.toISOString(),
      p_end_at: range.endUtc.toISOString(),
      p_notes: notes,
      p_submit: intent === "submit",
    });

    if (corrected.error || !corrected.data) {
      return { ok: false, message: mapSessionWriteError(corrected.error) };
    }

    const { data: after } = await supabase
      .from("surf_sessions")
      .select("id, status")
      .eq("id", sessionId)
      .maybeSingle();

    revalidatePath("/app/sessions");
    revalidatePath(`/app/sessions/${sessionId}`);
    return {
      ok: true,
      sessionId,
      message:
        after?.status === "needs_review"
          ? "Linked discovery and SurfHero session corrected and queued for review."
          : "Linked discovery and SurfHero session corrected together.",
    };
  }

  // Drafts may stay draft or submit. Submitted/needs_review stay editable for
  // corrections until a moderator locks them (HERO-12 eligibility decisions).
  const statusPayload =
    existing.status === "draft"
      ? intent === "submit"
        ? "submitted"
        : "draft"
      : intent === "submit"
        ? "submitted"
        : existing.status;

  const { data, error } = await supabase
    .from("surf_sessions")
    .update({
      beach_id: beach.id,
      local_surf_date: localDate,
      start_at: range.startUtc.toISOString(),
      end_at: range.endUtc.toISOString(),
      status: statusPayload,
      surfer_notes: notes,
    })
    .eq("id", sessionId)
    .eq("surfer_id", userId)
    .select("id, status")
    .single();

  if (error || !data) {
    return { ok: false, message: mapSessionWriteError(error) };
  }

  const { data: afterSave } = await supabase
    .from("surf_sessions")
    .select("id, status, confirmation")
    .eq("id", sessionId)
    .maybeSingle();

  revalidatePath("/app/sessions");
  revalidatePath(`/app/sessions/${sessionId}`);

  if (
    existing.confirmation === "yes"
    && afterSave?.confirmation === "pending"
    && afterSave.status === "draft"
  ) {
    return {
      ok: true,
      sessionId: data.id,
      message:
        "Correction saved. Previous Did you surf? confirmation was cleared — confirm again before eligibility review.",
    };
  }

  return {
    ok: true,
    sessionId: data.id,
    message:
      data.status === "needs_review"
        ? "Correction saved and queued for review."
        : intent === "submit"
          ? "Session submitted for confirmation."
          : "Session updated.",
  };
}

export async function deleteSurfSessionDraftAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  const { userId } = await requireSurfer();
  const supabase = await createClient();
  const sessionId = String(formData.get("session_id") ?? "").trim();
  if (!sessionId) {
    return { ok: false, message: "Session id is required." };
  }

  const { data: existing } = await supabase
    .from("surf_sessions")
    .select("id, status, surfer_id")
    .eq("id", sessionId)
    .maybeSingle();

  if (!existing || existing.surfer_id !== userId) {
    return { ok: false, message: "Surf session not found for your account." };
  }
  if (!canSurferDeleteSession(existing.status)) {
    return { ok: false, message: "Only private drafts can be deleted." };
  }

  const { error } = await supabase
    .from("surf_sessions")
    .delete()
    .eq("id", sessionId)
    .eq("surfer_id", userId)
    .eq("status", "draft");

  if (error) {
    return { ok: false, message: error.message };
  }

  revalidatePath("/app/sessions");
  return {
    ok: true,
    redirectTo: "/app/sessions",
    message: "Draft deleted.",
  };
}

export async function confirmSurfSessionAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  const { userId } = await requireSurfer();
  const supabase = await createClient();

  const sessionId = String(formData.get("session_id") ?? "").trim();
  const response = String(formData.get("response") ?? "").trim().toLowerCase();
  const startLocal = String(formData.get("start_local") ?? "").trim();
  const endLocal = String(formData.get("end_local") ?? "").trim();
  const localDate = String(formData.get("local_surf_date") ?? "").trim();
  const beachId = String(formData.get("beach_id") ?? "").trim();

  let notes: string | null;
  try {
    notes = parseNotes(formData);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Invalid notes.",
    };
  }

  if (!sessionId || !["yes", "no", "skipped"].includes(response)) {
    return {
      ok: false,
      message: "Choose Yes, No, or Skip for the Did you surf? confirmation.",
    };
  }

  const { data: existing, error: loadError } = await supabase
    .from("surf_sessions")
    .select("id, surfer_id, status, beach_id, local_surf_date, confirmation")
    .eq("id", sessionId)
    .maybeSingle();

  if (loadError || !existing || existing.surfer_id !== userId) {
    return { ok: false, message: "Surf session not found for your account." };
  }
  if (!canSurferEditSession(existing.status)) {
    return {
      ok: false,
      message: "This session is locked after review and cannot be re-confirmed.",
    };
  }

  let startAt: string | null = null;
  let endAt: string | null = null;

  if (response === "yes" && (startLocal || endLocal)) {
    if (!startLocal || !endLocal || !localDate || !beachId) {
      return {
        ok: false,
        message: "Confirming Yes requires beach, date, and start/end times.",
      };
    }
    const beach = await loadBeachTimezone(beachId);
    if (!beach) {
      return { ok: false, message: "Choose a valid public beach." };
    }
    try {
      const range = beachLocalDateAndTimesToUtc({
        localSurfDate: localDate,
        startTime: startLocal,
        endTime: endLocal,
        timeZone: beach.timezone,
      });
      startAt = range.startUtc.toISOString();
      endAt = range.endUtc.toISOString();
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof BeachTimeError
            ? error.message
            : "Invalid beach-local session times.",
      };
    }
  }

  const { data, error } = await supabase.rpc("confirm_surf_session", {
    p_session_id: sessionId,
    p_response: response,
    p_start_at: startAt,
    p_end_at: endAt,
    p_notes: notes,
  });

  if (error || !data) {
    return { ok: false, message: mapSessionWriteError(error) };
  }

  const row = data as { id?: string; status?: string; confirmation?: string };
  revalidatePath("/app/sessions");
  revalidatePath(`/app/sessions/${sessionId}`);
  revalidatePath("/mod/sessions");

  const message =
    response === "yes"
      ? row.status === "needs_review"
        ? "Confirmed you surfed. Duration looks unusually long, so a moderator will review before SurfHero hours."
        : "Confirmed you surfed. Hours stay self-reported — not GPS verified — until a moderator marks them eligible."
      : response === "no"
        ? "Recorded that you did not surf. This session is not eligible for SurfHero hours."
        : "Skipped for now. Come back when you can confirm whether you surfed.";

  return {
    ok: true,
    sessionId,
    message,
    redirectTo: `/app/sessions/${sessionId}`,
  };
}

export async function linkDiscoveryRequestAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  const { userId } = await requireSurfer();
  const supabase = await createClient();
  const footageSearchId = String(formData.get("footage_search_id") ?? "").trim();
  const submit = String(formData.get("intent") ?? "draft") === "submit";

  if (!footageSearchId) {
    return { ok: false, message: "Footage search request is required." };
  }

  const { data: owned } = await supabase
    .from("footage_search_requests")
    .select("id, surf_session_id")
    .eq("id", footageSearchId)
    .eq("surfer_id", userId)
    .maybeSingle();

  if (!owned) {
    return { ok: false, message: "Footage search request not found." };
  }
  if (owned.surf_session_id) {
    return {
      ok: true,
      sessionId: owned.surf_session_id,
      redirectTo: `/app/sessions/${owned.surf_session_id}`,
      message: "This discovery request is already linked to a SurfHero session.",
    };
  }

  const { data, error } = await supabase.rpc("link_discovery_to_surf_session", {
    p_footage_search_id: footageSearchId,
    p_submit: submit,
  });

  if (error || !data) {
    return { ok: false, message: mapSessionWriteError(error) };
  }

  revalidatePath("/app/sessions");
  revalidatePath(`/app/sessions/${data}`);
  return {
    ok: true,
    sessionId: data as string,
    redirectTo: `/app/sessions/${data}`,
    message:
      "Linked discovery times into a self-reported SurfHero session. Confirm separately — discovery alone does not count.",
  };
}
