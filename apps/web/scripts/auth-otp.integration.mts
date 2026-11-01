/**
 * Local Supabase Auth integration checks (HERO-6).
 * Requires `supabase start` (Mailpit optional — falls back to admin generateLink).
 *
 *   npm run test:auth-otp
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const anon =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const service =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

async function latestOtpFromMailpit(email: string): Promise<string | null> {
  try {
    const res = await fetch("http://127.0.0.1:54324/api/v1/messages?limit=30");
    if (!res.ok) return null;
    const body = (await res.json()) as {
      messages?: Array<{ ID: string; To?: Array<{ Address?: string }> }>;
    };
    const match = (body.messages ?? []).find((m) =>
      (m.To ?? []).some(
        (t) => (t.Address ?? "").toLowerCase() === email.toLowerCase(),
      ),
    );
    if (!match) return null;
    const detail = await fetch(
      `http://127.0.0.1:54324/api/v1/message/${match.ID}`,
    );
    if (!detail.ok) return null;
    const msg = (await detail.json()) as { Text?: string; HTML?: string };
    const text = `${msg.Text ?? ""}\n${msg.HTML ?? ""}`;
    const code = text.match(/\b(\d{6})\b/);
    return code?.[1] ?? null;
  } catch {
    return null;
  }
}

describe("local email OTP auth", () => {
  it("sends OTP, rejects bad code, verifies valid code, password + role guards", async () => {
    const email = `hero6-${Date.now()}@example.test`;
    const client = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const admin = createClient(url, service, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const send = await client.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true },
    });
    assert.equal(send.error, null, send.error?.message);

    const bad = await client.auth.verifyOtp({
      email,
      token: "000000",
      type: "email",
    });
    assert.ok(bad.error, "invalid OTP must fail");

    let otp = await latestOtpFromMailpit(email);
    if (!otp) {
      const link = await admin.auth.admin.generateLink({
        type: "magiclink",
        email,
      });
      otp = link.data.properties?.email_otp ?? null;
    }
    assert.ok(otp, "expected a 6-digit OTP from Mailpit or admin generateLink");

    const verify = await client.auth.verifyOtp({
      email,
      token: otp,
      type: "email",
    });
    assert.equal(verify.error, null, verify.error?.message);
    assert.ok(verify.data.user);

    const { data: profile } = await admin
      .from("profiles")
      .select("id, display_name")
      .eq("id", verify.data.user!.id)
      .maybeSingle();
    assert.ok(profile, "handle_new_user should create profile");
    assert.equal(
      profile!.display_name,
      null,
      "new profiles must not publish email-derived display names",
    );

    const pwd = await client.auth.updateUser({
      password: "SurfCode1",
      data: { password_enabled: true },
    });
    assert.equal(pwd.error, null, pwd.error?.message);

    await client.auth.signOut();

    const passwordLogin = await client.auth.signInWithPassword({
      email,
      password: "SurfCode1",
    });
    assert.equal(passwordLogin.error, null, passwordLogin.error?.message);

    const surferRole = await client.from("user_roles").insert({
      user_id: verify.data.user!.id,
      role: "surfer",
    });
    assert.equal(surferRole.error, null, surferRole.error?.message);

    const denied = await client.from("user_roles").insert({
      user_id: verify.data.user!.id,
      role: "moderator",
    });
    assert.ok(denied.error, "clients must not self-grant moderator");
  });
});
