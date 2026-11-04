/**
 * Shared `surf_sessions` select strings.
 *
 * `surf_sessions` has two foreign keys to `beaches` (`beach_id` and
 * `confirmed_beach_id`), so an unqualified `beaches(...)` embed is ambiguous
 * and PostgREST rejects it (PGRST201). Always embed through the explicit
 * `surf_sessions_beach_id_fkey` relationship. The result key stays `beaches`.
 *
 * `scripts/surf-session-selects.integration.mts` runs every select below
 * against a real database so a future schema change can't silently break
 * these pages again.
 */
const BEACH = "beaches!surf_sessions_beach_id_fkey";

export const SURFER_SESSION_LIST_SELECT =
  `id, local_surf_date, start_at, end_at, duration_minutes, status, source, purpose, duration_anomaly, confirmation, eligible_minutes, ${BEACH}(name, timezone)` as const;

export const SURFER_SESSION_DETAIL_SELECT =
  `id, beach_id, local_surf_date, start_at, end_at, duration_minutes, status, source, purpose, surfer_notes, duration_anomaly, reviewed_at, confirmation, confirmed_at, eligible_minutes, ${BEACH}(name, timezone)` as const;

export const MOD_SESSION_QUEUE_SELECT =
  `id, local_surf_date, duration_minutes, status, confirmation, duration_anomaly, eligible_minutes, source, ${BEACH}(name)` as const;

export const MOD_SESSION_DETAIL_SELECT =
  `id, beach_id, local_surf_date, start_at, end_at, duration_minutes, status, source, purpose, surfer_notes, review_notes, confirmation, confirmed_at, duration_anomaly, eligible_minutes, reviewed_at, ${BEACH}(name, timezone)` as const;

export const SURF_SESSION_SELECTS = {
  SURFER_SESSION_LIST_SELECT,
  SURFER_SESSION_DETAIL_SELECT,
  MOD_SESSION_QUEUE_SELECT,
  MOD_SESSION_DETAIL_SELECT,
} as const;
