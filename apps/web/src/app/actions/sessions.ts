"use server";

export type SessionActionResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
  sessionId?: string;
};

// HERO-44: preserve stale-client signatures without input, Auth or database access.
export async function createSurfSessionAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  void _prev;
  void formData;
  return { ok: false, message: "Session logging, hour confirmation and SurfHero rankings are not available in this MVP." };
}

export async function updateSurfSessionAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  void _prev;
  void formData;
  return { ok: false, message: "Session logging, hour confirmation and SurfHero rankings are not available in this MVP." };
}

export async function deleteSurfSessionDraftAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  void _prev;
  void formData;
  return { ok: false, message: "Session logging, hour confirmation and SurfHero rankings are not available in this MVP." };
}

export async function confirmSurfSessionAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  void _prev;
  void formData;
  return { ok: false, message: "Session logging, hour confirmation and SurfHero rankings are not available in this MVP." };
}

export async function linkDiscoveryRequestAction(
  _prev: SessionActionResult | null,
  formData: FormData,
): Promise<SessionActionResult> {
  void _prev;
  void formData;
  return { ok: false, message: "Session logging, hour confirmation and SurfHero rankings are not available in this MVP." };
}
