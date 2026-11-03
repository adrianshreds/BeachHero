import "server-only";

/**
 * HERO-16 trusted footage matching boundary.
 *
 * Clients never call match RPCs. A service-role server job invokes
 * match_footage_search_request after the surfer has an explicit discovery
 * consent request + matching_opt_in. Results are always pending_auth.
 */

import { createAdminClient } from "@/lib/supabase/admin";

export type FootageMatchResult = {
  ok: boolean;
  reason: string;
  search_request_id: string;
  inserted: number;
  already_present: number;
  considered: number;
  limit?: number;
};

export async function matchFootageSearchRequest(options: {
  searchRequestId: string;
  limit?: number;
}): Promise<FootageMatchResult> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("match_footage_search_request", {
    p_search_request_id: options.searchRequestId,
    p_limit: options.limit ?? 25,
  });

  if (error) {
    throw new Error(error.message);
  }

  const row = (data ?? {}) as Partial<FootageMatchResult>;
  return {
    ok: Boolean(row.ok),
    reason: String(row.reason ?? "unknown"),
    search_request_id: String(
      row.search_request_id ?? options.searchRequestId,
    ),
    inserted: Number(row.inserted ?? 0),
    already_present: Number(row.already_present ?? 0),
    considered: Number(row.considered ?? 0),
    limit: row.limit == null ? undefined : Number(row.limit),
  };
}
