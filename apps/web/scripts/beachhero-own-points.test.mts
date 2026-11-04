import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  OWN_BEACHHERO_POINTS_LIMIT,
  selectOwnActiveBeachHeroPoints,
} from "../src/lib/beachhero/own-points.ts";

describe("selectOwnActiveBeachHeroPoints", () => {
  it("keeps active points behind 24+ newer reversed rows", () => {
    const active = {
      id: "active-old",
      status: "active",
      created_at: "2019-01-01T00:00:00.000Z",
    };
    const reversed = Array.from({ length: OWN_BEACHHERO_POINTS_LIMIT + 6 }, (_, i) => ({
      id: `rev-${String(i).padStart(2, "0")}`,
      status: "reversed",
      created_at: `2019-06-${String((i % 28) + 1).padStart(2, "0")}T12:${String(i).padStart(2, "0")}:00.000Z`,
    }));
    const mixed = [...reversed, active];

    // Limit-then-filter (the old studio bug) drops the older active row.
    const buggy = [...mixed]
      .sort((a, b) => {
        if (a.created_at !== b.created_at) {
          return a.created_at < b.created_at ? 1 : -1;
        }
        return a.id < b.id ? 1 : -1;
      })
      .slice(0, OWN_BEACHHERO_POINTS_LIMIT)
      .filter((row) => row.status === "active");
    assert.equal(buggy.length, 0, "limit-before-active-filter must drop the old active row");

    const fixed = selectOwnActiveBeachHeroPoints(mixed);
    assert.equal(fixed.length, 1);
    assert.equal(fixed[0]?.id, "active-old");
  });

  it("orders active points by created_at desc, then id desc", () => {
    const rows = [
      { id: "a", status: "active", created_at: "2019-03-01T00:00:00.000Z" },
      { id: "c", status: "active", created_at: "2019-03-02T00:00:00.000Z" },
      { id: "b", status: "active", created_at: "2019-03-02T00:00:00.000Z" },
      { id: "z", status: "reversed", created_at: "2019-03-03T00:00:00.000Z" },
    ];
    assert.deepEqual(
      selectOwnActiveBeachHeroPoints(rows).map((row) => row.id),
      ["c", "b", "a"],
    );
  });
});
