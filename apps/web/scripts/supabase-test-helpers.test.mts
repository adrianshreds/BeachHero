import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createAnonClient,
  createServiceClient,
  localAnonKey,
  localServiceRoleKey,
  localSupabaseUrl,
} from "./lib/supabase-test.ts";

describe("supabase test helpers", () => {
  it("exposes stable local defaults and clients", () => {
    assert.match(localSupabaseUrl, /^https?:\/\//);
    assert.ok(localAnonKey.length > 20);
    assert.ok(localServiceRoleKey.length > 20);
    assert.notEqual(localAnonKey, localServiceRoleKey);

    const anon = createAnonClient();
    const admin = createServiceClient();
    assert.ok(anon);
    assert.ok(admin);
  });
});
