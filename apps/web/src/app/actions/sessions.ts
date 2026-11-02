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

  // When linking discovery, insert as draft first so a failed attach can roll back.
  const initialStatus =
    footageSearchId || intent === "draft" ? "draft" : "submitted";

  // Discovery prefill must reuse an existing link and never silently create orphans.
  if (footageSearchId) {
    const { data: discovery, error: discoveryError } = await supabase
      .from("footage_search_requests")
      .select("id, beach_id, local_surf_date, surf_session_id")
      .eq("id", footageSearchId)
      .eq("surfer_id", userId)
      .maybeSingle();

    if (discoveryError || !discovery) {
      return {
        ok: false,
        message: "Footage-discovery request not found for your account.",
      };
    }

    if (discovery.surf_session_id) {
      revalidatePath("/app/sessions");
      revalidatePath(`/app/sessions/${discovery.surf_session_id}`);
      return {
        ok: true,
        sessionId: discovery.surf_session_id,
        redirectTo: `/app/sessions/${discovery.surf_session_id}`,
        message:
          "This footage-discovery request is already linked to a SurfHero session. Opened the existing record instead of creating a duplicate.",
      };
    }

    if (
      discovery.beach_id !== beach.id
      || discovery.local_surf_date !== localDate
    ) {
      return {
        ok: false,
        message:
          "Beach and date must match the linked footage-discovery request before submitting for SurfHero hours.",
      };
    }
  }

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
      status: initialStatus,
      surfer_notes: notes,
    })
    .select("id, status")
    .single();

  if (error || !data) {
    return { ok: false, message: mapSessionWriteError(error) };
  }

  const sessionId = data.id;
  let sessionStatus = data.status;

  if (footageSearchId) {
    const attached = await supabase.rpc("attach_surf_session_to_discovery", {
      p_footage_search_id: footageSearchId,
      p_session_id: data.id,
    });

    if (attached.error || !attached.data) {
      await supabase
        .from("surf_sessions")
        .delete()
        .eq("id", data.id)
        .eq("surfer_id", userId)
        .eq("status", "draft");

      return {
        ok: false,
        message: mapSessionWriteError(attached.error),
      };
    }
  }

  if (intent === "submit" && sessionStatus === "draft") {
    const submitted = await supabase
      .from("surf_sessions")
      .update({ status: "submitted" })
      .eq("id", sessionId)
      .eq("surfer_id", userId)
      .select("id, status")
      .single();

    if (submitted.error || !submitted.data) {
      return {
        ok: false,
        sessionId,
        redirectTo: `/app/sessions/${sessionId}`,
        message: mapSessionWriteError(submitted.error),
      };
    }
    sessionStatus = submitted.data.status;
  }

  revalidatePath("/app/sessions");
  revalidatePath(`/app/sessions/${sessionId}`);

  return {
    ok: true,
    sessionId,
    redirectTo: `/app/sessions/${sessionId}`,
    message:
      sessionStatus === "needs_review"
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
    .select("id, surfer_id, status, source")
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

  revalidatePath("/app/sessions");
  revalidatePath(`/app/sessions/${sessionId}`);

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
