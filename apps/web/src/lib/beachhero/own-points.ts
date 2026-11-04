/** Studio own-points cap. Filter active in the query before applying this limit. */
export const OWN_BEACHHERO_POINTS_LIMIT = 24;

/**
 * Active-only window for studio own points: filter before limit so newer
 * reversed rows cannot crowd out older active awards.
 */
export function selectOwnActiveBeachHeroPoints<
  T extends { id: string; status: string; created_at: string },
>(rows: T[], limit = OWN_BEACHHERO_POINTS_LIMIT): T[] {
  return [...rows]
    .filter((row) => row.status === "active")
    .sort((a, b) => {
      if (a.created_at !== b.created_at) {
        return a.created_at < b.created_at ? 1 : -1;
      }
      return a.id < b.id ? 1 : -1;
    })
    .slice(0, limit);
}
