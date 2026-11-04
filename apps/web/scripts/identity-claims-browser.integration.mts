/**
 * HERO-17 browser OTP → onboarding → That's me → approve → dispute → resolve.
 *
 * Uses system Playwright + Chromium (not a repo dependency). Skips when the
 * base URL or Playwright module is unavailable. Sessions are real email OTP
 * via local Mailpit — never password helpers; OTP values are never logged.
 *
 *   CLAIMS_BROWSER_BASE_URL=http://127.0.0.1:3000 npm run test:identity-claims-browser
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createServiceClient, getBeachBySlug } from "./lib/supabase-test.ts";

const base = process.env.CLAIMS_BROWSER_BASE_URL?.replace(/\/$/, "");
const chromiumPath = process.env.CLAIMS_BROWSER_CHROMIUM ?? "/usr/bin/chromium";
const require = createRequire(import.meta.url);

const PLAYWRIGHT_CANDIDATES = [
  process.env.PLAYWRIGHT_MODULE,
].filter(Boolean) as string[];

type PlaywrightModule = {
  chromium: {
    launch: (opts: Record<string, unknown>) => Promise<Browser>;
  };
};

type Browser = {
  newContext: () => Promise<BrowserContext>;
  close: () => Promise<void>;
};

type BrowserContext = {
  newPage: () => Promise<Page>;
  cookies: () => Promise<Array<{ name: string; value: string }>>;
  close: () => Promise<void>;
};

type Page = {
  goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>;
  locator: (selector: string, opts?: Record<string, unknown>) => Locator;
  getByRole: (role: string, opts?: Record<string, unknown>) => Locator;
  getByText: (text: string | RegExp, opts?: Record<string, unknown>) => Locator;
  waitForURL: (url: string | RegExp, opts?: Record<string, unknown>) => Promise<void>;
  url: () => string;
  content: () => Promise<string>;
};

type Locator = {
  fill: (value: string) => Promise<void>;
  click: () => Promise<void>;
  check: () => Promise<void>;
  uncheck: () => Promise<void>;
  selectOption: (value: string) => Promise<void>;
  count: () => Promise<number>;
  filter: (opts: Record<string, unknown>) => Locator;
  locator: (selector: string, opts?: Record<string, unknown>) => Locator;
  waitFor: (opts?: Record<string, unknown>) => Promise<void>;
  getByRole: (role: string, opts?: Record<string, unknown>) => Locator;
  first: () => Locator;
};

function loadPlaywright(): PlaywrightModule | null {
  for (const candidate of PLAYWRIGHT_CANDIDATES) {
    try {
      return require(candidate) as PlaywrightModule;
    } catch {
      // try next
    }
  }
  try {
    return require("playwright") as PlaywrightModule;
  } catch {
    return null;
  }
}

const playwright = loadPlaywright();
const skipReason = !base
  ? "CLAIMS_BROWSER_BASE_URL unset"
  : !playwright
    ? "system Playwright module unavailable"
    : null;

async function latestOtpFromMailpit(email: string): Promise<string | null> {
  try {
    // Server-side recipient filter — avoid scanning the shared mailbox locally.
    const searchUrl =
      `http://127.0.0.1:54324/api/v1/search?${new URLSearchParams({
        query: `to:"${email}"`,
      }).toString()}`;
    const res = await fetch(searchUrl);
    if (!res.ok) return null;
    const body = (await res.json()) as {
      messages?: Array<{ ID: string }>;
    };
    const match = (body.messages ?? [])[0];
    if (!match?.ID) return null;
    const detail = await fetch(`http://127.0.0.1:54324/api/v1/message/${match.ID}`);
    if (!detail.ok) return null;
    const msg = (await detail.json()) as { Text?: string; HTML?: string };
    // Prefer plain text; HTML may contain unrelated 6-digit sequences (e.g. #333333).
    // Local magic_link template: "sign-in code" / "one-time code", then {{ .Token }}.
    // Never log OTP values or message bodies.
    return extractOtp(msg.Text) ?? extractOtp(msg.HTML);
  } catch {
    return null;
  }
}

/** Match OTP from BeachHero magic_link wording or a lone 6-digit line; never log the value. */
function extractOtp(body: string | undefined): string | null {
  if (!body) return null;
  const afterWording = body.match(
    /(?:sign-in code|one-time code)[^\d]{0,120}(?<!#)(\d{6})\b/i,
  );
  if (afterWording?.[1]) return afterWording[1];
  const standaloneLine = body.match(/(?:^|\r?\n)\s*(\d{6})\s*(?:\r?\n|$)/);
  if (standaloneLine?.[1]) return standaloneLine[1];
  return null;
}

async function waitForOtp(email: string): Promise<string> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const otp = await latestOtpFromMailpit(email);
    if (otp) return otp;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Mailpit did not deliver an OTP for ${email}`);
}

function userIdFromAuthCookie(cookies: Array<{ name: string; value: string }>): string {
  const raw = cookies.find((c) => c.name === "sb-127-auth-token")?.value;
  assert.ok(raw, "expected sb-127-auth-token cookie after OTP sign-in");
  const encoded = raw.startsWith("base64-") ? raw.slice("base64-".length) : raw;
  const session = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as {
    access_token?: string;
  };
  assert.ok(session.access_token, "auth cookie missing access_token");
  const payload = JSON.parse(
    Buffer.from(session.access_token.split(".")[1]!, "base64url").toString("utf8"),
  ) as { sub?: string };
  assert.ok(payload.sub, "access token missing sub");
  return payload.sub;
}

async function otpSignIn(page: Page, email: string) {
  await page.goto(`${base}/sign-in`, { waitUntil: "domcontentloaded" });
  await page.locator('input[name="email"]').fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.waitForURL(/\/sign-in\/verify/, { timeout: 15_000 });
  const otp = await waitForOtp(email);
  await page.locator('input[name="token"]').fill(otp);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.waitForURL(/\/(onboarding|app|studio|mod)/, { timeout: 20_000 });
}

async function completeOnboarding(
  page: Page,
  options: { displayName: string; roles: Array<"surfer" | "photographer"> },
) {
  await page.waitForURL(/\/onboarding\/role/, { timeout: 15_000 });
  await page.locator('input[name="display_name"]').fill(options.displayName);
  const surfer = page.locator('input[name="roles"][value="surfer"]');
  const photographer = page.locator('input[name="roles"][value="photographer"]');
  if (options.roles.includes("surfer")) await surfer.check();
  else await surfer.uncheck();
  if (options.roles.includes("photographer")) await photographer.check();
  else await photographer.uncheck();
  // HERO-19 pilot 18+ gate: explicit confirmation is required to continue.
  await page.locator('input[name="adult_confirmed"]').check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/(onboarding\/find-footage|studio|app)/, { timeout: 20_000 });
}

type FixtureTrack = {
  dropIds: string[];
  mediaIds: string[];
  candidateIds: string[];
  searchIds: string[];
  paths: string[];
};

async function seedAuthorizedCandidate(
  admin: ReturnType<typeof createServiceClient>,
  opts: {
    surferId: string;
    photoId: string;
    beachId: string;
    localDate: string;
    title: string;
  },
  track: FixtureTrack,
) {
  const start = `${opts.localDate}T16:00:00.000Z`;
  const end = `${opts.localDate}T18:00:00.000Z`;
  const dropId = randomUUID();
  const mediaId = randomUUID();
  const candidateId = randomUUID();
  const searchId = randomUUID();
  const path = `${opts.photoId}/2028/${mediaId}.jpg`;
  const bytes = Buffer.from("hero17-browser-private-fixture");
  assert.equal((await admin.from("surf_drops").insert({
    id: dropId, photographer_id: opts.photoId, beach_id: opts.beachId,
    title: opts.title, capture_start_at: start, capture_end_at: end,
    capture_local_date: opts.localDate, status: "ready",
  })).error, null);
  track.dropIds.push(dropId);
  assert.equal((await admin.storage.from("media-private").upload(path, bytes, { contentType: "image/jpeg" })).error, null);
  track.paths.push(path);
  assert.equal((await admin.from("media_assets").insert({
    id: mediaId, photographer_id: opts.photoId, beach_id: opts.beachId,
    surf_drop_id: dropId, media_type: "photo", storage_bucket: "media-private",
    storage_path: path, visibility: "private", moderation_status: "pending",
    status: "ready", capture_local_date: opts.localDate,
    declared_byte_size: bytes.length, content_type: "image/jpeg",
  })).error, null);
  track.mediaIds.push(mediaId);
  assert.equal((await admin.from("footage_search_requests").insert({
    id: searchId, surfer_id: opts.surferId, beach_id: opts.beachId,
    source: "self_reported", purpose: "media_discovery", local_surf_date: opts.localDate,
    approx_start_at: start, approx_end_at: end,
    consent_at: new Date().toISOString(), status: "submitted",
  })).error, null);
  track.searchIds.push(searchId);
  assert.equal((await admin.from("footage_candidates").insert({
    id: candidateId, surfer_id: opts.surferId, media_asset_id: mediaId,
    search_request_id: searchId, match_basis: "manual_test",
    authorization_status: "visible_to_surfer",
    authorized_at: new Date().toISOString(),
  })).error, null);
  track.candidateIds.push(candidateId);
  return { dropId, mediaId, candidateId, searchId, path };
}

function collectCleanupError(
  errors: Error[],
  label: string,
  error: { message?: string } | null | undefined,
) {
  if (error) errors.push(new Error(`${label}: ${error.message ?? "unknown error"}`));
}

describe("HERO-17 browser OTP claim journey", { skip: Boolean(skipReason) }, () => {
  it("OTP onboarding → That's me → approve → dispute → independent resolve + denials", async () => {
    assert.ok(base && playwright, skipReason ?? "missing browser harness");
    const admin = createServiceClient();
    const stamp = Date.now();
    const emails = {
      surfer: `hero17-browser-surfer-${stamp}@example.test`,
      photo: `hero17-browser-photo-${stamp}@example.test`,
      other: `hero17-browser-other-${stamp}@example.test`,
      moderator: `hero17-browser-mod-${stamp}@example.test`,
    };
    const userIds: string[] = [];
    const track: FixtureTrack = {
      mediaIds: [],
      candidateIds: [],
      searchIds: [],
      dropIds: [],
      paths: [],
    };

    const browser = await playwright.chromium.launch({
      executablePath: chromiumPath,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const surferCtx = await browser.newContext();
    const photoCtx = await browser.newContext();
    const otherCtx = await browser.newContext();
    const modCtx = await browser.newContext();
    const anonCtx = await browser.newContext();

    const closeErrors: Error[] = [];
    const cleanupErrors: Error[] = [];
    let testError: unknown;
    try {
      const surferPage = await surferCtx.newPage();
      const photoPage = await photoCtx.newPage();
      const otherPage = await otherCtx.newPage();
      const modPage = await modCtx.newPage();
      const anonPage = await anonCtx.newPage();

      await otpSignIn(surferPage, emails.surfer);
      const surferId = userIdFromAuthCookie(await surferCtx.cookies());
      userIds.push(surferId);
      await completeOnboarding(surferPage, {
        displayName: `Browser Surfer ${stamp}`,
        roles: ["surfer"],
      });
      await otpSignIn(photoPage, emails.photo);
      const photoId = userIdFromAuthCookie(await photoCtx.cookies());
      userIds.push(photoId);
      await completeOnboarding(photoPage, {
        displayName: `Browser Photo ${stamp}`,
        roles: ["photographer"],
      });
      await otpSignIn(otherPage, emails.other);
      userIds.push(userIdFromAuthCookie(await otherCtx.cookies()));
      await completeOnboarding(otherPage, {
        displayName: `Browser Other ${stamp}`,
        roles: ["photographer"],
      });
      await otpSignIn(modPage, emails.moderator);
      const modId = userIdFromAuthCookie(await modCtx.cookies());
      userIds.push(modId);
      await completeOnboarding(modPage, {
        displayName: `Browser Mod ${stamp}`,
        roles: ["surfer"],
      });

      // Moderator cannot be self-granted via onboarding UI.
      assert.equal(
        (await admin.from("user_roles").insert({ user_id: modId, role: "moderator" })).error,
        null,
      );
      assert.equal(
        (await admin.from("profiles").update({ matching_opt_in: true }).eq("id", surferId)).error,
        null,
      );

      const beach = await getBeachBySlug(admin, "rincon");
      const localDate = "2028-07-04";
      const fixture = await seedAuthorizedCandidate(admin, {
        surferId, photoId, beachId: beach.id, localDate,
        title: "HERO-17 browser capture",
      }, track);

      await anonPage.goto(`${base}/app/footage/${fixture.candidateId}`, { waitUntil: "domcontentloaded" });
      await anonPage.waitForURL(/\/sign-in/, { timeout: 10_000 });
      assert.match(anonPage.url(), /sign-in/);

      await surferPage.goto(`${base}/app/footage/${fixture.candidateId}`, { waitUntil: "domcontentloaded" });
      await surferPage.getByRole("heading", { name: /Is that you/i }).waitFor({ timeout: 15_000 });
      await surferPage.locator('textarea[name="surfer_message"]').fill(
        "Blue board and red leash; please verify independently from the capture.",
      );
      await surferPage.getByRole("button", { name: "That's me" }).click();
      await surferPage.waitForURL(/\/app\/claims\/[0-9a-f-]{36}/, { timeout: 20_000 });
      await surferPage.getByText("Pending review", { exact: true }).waitFor({ timeout: 20_000 });
      const claimId = surferPage.url().split("/").pop()!;
      assert.match(claimId, /^[0-9a-f-]{36}$/i);

      await otherPage.goto(`${base}/studio/claims/${claimId}`, { waitUntil: "domcontentloaded" });
      assert.match(await otherPage.content(), /Claim unavailable|not found/i);
      assert.equal(await otherPage.locator('button:has-text("Approve claim")').count(), 0);

      await photoPage.goto(`${base}/studio/claims/${claimId}`, { waitUntil: "domcontentloaded" });
      const approve = photoPage.locator("section").filter({ hasText: "Approve this claim" });
      await approve.waitFor({ timeout: 15_000 });
      await approve.locator('select[name="verification_method"]').selectOption("recognized_details");
      await approve.locator('textarea[name="note"]').fill(
        "Recognized board color and leash from the original capture on the beach.",
      );
      await approve.locator('input[name="independent_verification"]').check();
      await approve.getByRole("button", { name: "Approve claim" }).click();
      await photoPage.getByText("Approved", { exact: true }).waitFor({ timeout: 20_000 });

      const approved = await admin.from("identity_claims").select("status").eq("id", claimId).single();
      assert.equal(approved.error, null, approved.error?.message);
      assert.equal(approved.data?.status, "approved");
      const pointsAfterApprove = await admin.from("beachhero_connection_ledger")
        .select("id")
        .eq("surfer_id", surferId)
        .eq("photographer_id", photoId)
        .eq("capture_local_date", localDate)
        .eq("status", "active");
      assert.equal(pointsAfterApprove.error, null, pointsAfterApprove.error?.message);
      assert.equal((pointsAfterApprove.data ?? []).length, 1);

      await surferPage.goto(`${base}/app/claims/${claimId}`, { waitUntil: "domcontentloaded" });
      const dispute = surferPage.locator("section").filter({ hasText: "Dispute this decision" });
      await dispute.waitFor({ timeout: 15_000 });
      await dispute.locator('textarea[name="note"]').fill(
        "Please re-check identifying details against the original capture.",
      );
      await dispute.getByRole("button", { name: "Submit dispute" }).click();
      await surferPage.getByText("Under dispute", { exact: true }).waitFor({ timeout: 20_000 });
      assert.equal(
        (await admin.from("identity_claims").select("status").eq("id", claimId).single()).data?.status,
        "disputed",
      );
      const pointsAfterDispute = await admin.from("beachhero_connection_ledger")
        .select("id")
        .eq("surfer_id", surferId)
        .eq("photographer_id", photoId)
        .eq("capture_local_date", localDate)
        .eq("status", "active");
      assert.equal((pointsAfterDispute.data ?? []).length, 0, "dispute must reverse active BeachHero credit");

      assert.equal(
        (await admin.from("user_roles").insert({ user_id: surferId, role: "moderator" })).error,
        null,
      );
      await surferPage.goto(`${base}/mod/disputes/${claimId}`, { waitUntil: "domcontentloaded" });
      assert.match(await surferPage.content(), /Another moderator must resolve|participant/i);
      assert.equal(await surferPage.locator('button:has-text("Resolve as approved")').count(), 0);
      assert.equal(await surferPage.locator('button:has-text("Resolve as rejected")').count(), 0);

      await modPage.goto(`${base}/mod/disputes/${claimId}`, { waitUntil: "domcontentloaded" });
      const resolve = modPage.locator("section").filter({ hasText: "Resolve and approve" });
      await resolve.waitFor({ timeout: 15_000 });
      await resolve.locator('select[name="verification_method"]').selectOption("direct_confirmation");
      await resolve.locator('textarea[name="note"]').fill(
        "Independent confirmation matches the capture details after dispute review.",
      );
      await resolve.locator('input[name="independent_verification"]').check();
      await resolve.getByRole("button", { name: "Resolve as approved" }).click();
      await modPage.getByText("Approved", { exact: true }).waitFor({ timeout: 20_000 });
      assert.equal(
        (await admin.from("identity_claims").select("status").eq("id", claimId).single()).data?.status,
        "approved",
      );
      const pointsFinal = await admin.from("beachhero_connection_ledger")
        .select("id")
        .eq("surfer_id", surferId)
        .eq("photographer_id", photoId)
        .eq("capture_local_date", localDate)
        .eq("status", "active");
      assert.equal((pointsFinal.data ?? []).length, 1);

      const rejectFixture = await seedAuthorizedCandidate(admin, {
        surferId, photoId, beachId: beach.id, localDate: "2028-07-05",
        title: "HERO-17 browser reject capture",
      }, track);

      await surferPage.goto(`${base}/app/footage/${rejectFixture.candidateId}`, { waitUntil: "domcontentloaded" });
      await surferPage.getByRole("button", { name: "That's me" }).click();
      await surferPage.waitForURL(/\/app\/claims\/[0-9a-f-]{36}/, { timeout: 20_000 });
      const rejectClaimId = surferPage.url().split("/").pop()!;

      await photoPage.goto(`${base}/studio/claims/${rejectClaimId}`, { waitUntil: "domcontentloaded" });
      const reject = photoPage.locator("section").filter({ hasText: "Reject this claim" });
      await reject.locator('textarea[name="note"]').fill(
        "Person in frame does not match; cannot independently verify.",
      );
      await reject.getByRole("button", { name: "Reject claim" }).click();
      await photoPage.getByText("Rejected", { exact: true }).waitFor({ timeout: 20_000 });
      assert.equal(
        (await admin.from("identity_claims").select("status").eq("id", rejectClaimId).single()).data?.status,
        "rejected",
      );
      assert.equal(
        ((await admin.from("beachhero_connection_ledger").select("id").eq("claim_id", rejectClaimId).eq("status", "active")).data ?? []).length,
        0,
      );
    } catch (err) {
      testError = err;
    } finally {
      // Close browsers separately so DB cleanup still runs if close throws.
      try {
        await Promise.all([
          surferCtx.close(),
          photoCtx.close(),
          otherCtx.close(),
          modCtx.close(),
          anonCtx.close(),
          browser.close(),
        ]);
      } catch (err) {
        closeErrors.push(err instanceof Error ? err : new Error(String(err)));
      }

      try {
        if (userIds.length) {
          collectCleanupError(
            cleanupErrors,
            "beachhero_connection_ledger",
            (await admin.from("beachhero_connection_ledger").delete().in("surfer_id", userIds)).error,
          );
          collectCleanupError(
            cleanupErrors,
            "identity_claims",
            (await admin.from("identity_claims").delete().in("surfer_id", userIds)).error,
          );
        }
        if (track.candidateIds.length) {
          collectCleanupError(
            cleanupErrors,
            "footage_candidates",
            (await admin.from("footage_candidates").delete().in("id", track.candidateIds)).error,
          );
        }
        if (track.mediaIds.length) {
          collectCleanupError(
            cleanupErrors,
            "media_assets",
            (await admin.from("media_assets").delete().in("id", track.mediaIds)).error,
          );
        }
        if (track.paths.length) {
          const removed = await admin.storage.from("media-private").remove(track.paths);
          collectCleanupError(cleanupErrors, "media-private storage", removed.error);
        }
        if (track.dropIds.length) {
          collectCleanupError(
            cleanupErrors,
            "surf_drops",
            (await admin.from("surf_drops").delete().in("id", track.dropIds)).error,
          );
        }
        if (track.searchIds.length) {
          collectCleanupError(
            cleanupErrors,
            "footage_search_requests",
            (await admin.from("footage_search_requests").delete().in("id", track.searchIds)).error,
          );
        }
        for (const id of userIds) {
          const { error } = await admin.auth.admin.deleteUser(id);
          collectCleanupError(cleanupErrors, `auth.users ${id}`, error);
        }
      } catch (err) {
        cleanupErrors.push(err instanceof Error ? err : new Error(String(err)));
      }
    }

    if (cleanupErrors.length || closeErrors.length) {
      throw new AggregateError(
        [...cleanupErrors, ...closeErrors],
        `HERO-17 browser cleanup failed (${cleanupErrors.length} cleanup, ${closeErrors.length} close)`,
      );
    }
    if (testError) throw testError;
  });
});
