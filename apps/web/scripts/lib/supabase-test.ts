/**
 * Shared helpers for local Supabase authenticated API tests.
 * Uses the default local demo keys unless env overrides are set.
 */
import assert from "node:assert/strict";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const localSupabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";

export const localAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";

export const localServiceRoleKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

export type TestAppRole = "surfer" | "photographer" | "moderator";

export function createAnonClient(): SupabaseClient {
  return createClient(localSupabaseUrl, localAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createServiceClient(): SupabaseClient {
  return createClient(localSupabaseUrl, localServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function createSignedInTestUser(options: {
  label: string;
  roles: TestAppRole[];
  displayName?: string;
  password?: string;
  /** Default true so existing suites stay pilot-eligible. Opt out for 18+ negatives. */
  confirmAdult?: boolean;
}): Promise<{
  admin: SupabaseClient;
  client: SupabaseClient;
  userId: string;
  email: string;
  password: string;
}> {
  const admin = createServiceClient();
  const email = `${options.label}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`;
  const password = options.password ?? "SurfCode1";
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.error, null, created.error?.message);
  const userId = created.data.user!.id;

  for (const role of options.roles) {
    const roleInsert = await admin
      .from("user_roles")
      .insert({ user_id: userId, role });
    assert.equal(roleInsert.error, null, roleInsert.error?.message);
  }

  const confirmAdult = options.confirmAdult !== false;
  const profilePatch: Record<string, string | null> = {};
  if (options.displayName) {
    profilePatch.display_name = options.displayName;
  }
  if (confirmAdult) {
    profilePatch.adult_confirmed_at = new Date().toISOString();
  }
  if (Object.keys(profilePatch).length > 0) {
    const profile = await admin
      .from("profiles")
      .update(profilePatch)
      .eq("id", userId);
    assert.equal(profile.error, null, profile.error?.message);
  }

  const client = createAnonClient();
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);

  return { admin, client, userId, email, password };
}

export async function getBeachBySlug(
  client: SupabaseClient,
  slug: string,
): Promise<{ id: string; slug: string; timezone?: string }> {
  const { data, error } = await client
    .from("beaches")
    .select("id, slug, timezone")
    .eq("slug", slug)
    .single();
  assert.equal(error, null, error?.message);
  assert.ok(data);
  return data;
}
