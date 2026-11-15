"use server";

export type ModSessionActionResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
};

// HERO-44: preserve stale-client signatures without input, Auth or database access.
export async function reviewSurfSessionEligibilityAction(
  _prev: ModSessionActionResult | null,
  formData: FormData,
): Promise<ModSessionActionResult> {
  void _prev;
  void formData;
  return { ok: false, message: "Session logging, hour confirmation and SurfHero rankings are not available in this MVP." };
}
