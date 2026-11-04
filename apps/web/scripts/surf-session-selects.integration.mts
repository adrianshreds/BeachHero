/**
 * Regression: every shared `surf_sessions` select must be accepted by PostgREST.
 *
 * `surf_sessions` has two foreign keys to `beaches`, so an unqualified
 * `beaches(...)` embed fails with PGRST201 and the session pages show
 * "Could not load sessions". This runs the exact select strings the pages use.
 *
 *   npm run test:surf-session-selects   (needs local Supabase)
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSignedInTestUser } from "./lib/supabase-test.ts";
import {
  MOD_SESSION_DETAIL_SELECT,
  MOD_SESSION_QUEUE_SELECT,
  SURFER_SESSION_DETAIL_SELECT,
  SURFER_SESSION_LIST_SELECT,
} from "../src/lib/sessions/selects.ts";

describe("surf_sessions page selects", () => {
  it("are unambiguous for surfer and moderator clients", async () => {
    const surfer = await createSignedInTestUser({
      label: "session-selects-surfer",
      roles: ["surfer"],
    });
    const moderator = await createSignedInTestUser({
      label: "session-selects-mod",
      roles: ["moderator"],
    });
    try {
      for (const [name, select] of [
        ["SURFER_SESSION_LIST_SELECT", SURFER_SESSION_LIST_SELECT],
        ["SURFER_SESSION_DETAIL_SELECT", SURFER_SESSION_DETAIL_SELECT],
      ] as const) {
        const result = await surfer.client
          .from("surf_sessions")
          .select(select)
          .eq("surfer_id", surfer.userId)
          .limit(1);
        assert.equal(result.error, null, `${name}: ${result.error?.message}`);
      }
      for (const [name, select] of [
        ["MOD_SESSION_QUEUE_SELECT", MOD_SESSION_QUEUE_SELECT],
        ["MOD_SESSION_DETAIL_SELECT", MOD_SESSION_DETAIL_SELECT],
      ] as const) {
        const result = await moderator.client
          .from("surf_sessions")
          .select(select)
          .limit(1);
        assert.equal(result.error, null, `${name}: ${result.error?.message}`);
      }
    } finally {
      const errors: unknown[] = [];
      for (const user of [surfer, moderator]) {
        const { error } = await user.admin.auth.admin.deleteUser(user.userId);
        if (error) errors.push(error);
      }
      assert.deepEqual(errors, [], "test user cleanup failed");
    }
  });
});
