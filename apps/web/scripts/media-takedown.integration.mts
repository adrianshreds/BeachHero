/**
 * Authenticated API tests for HERO-19 media takedown + retention.
 *
 *   npm run test:media-takedown
 *
 * Requires local Supabase with HERO-19 migration applied (CI resets).
 * HTTP content checks skip unless MEDIA_TAKEDOWN_HTTP_BASE_URL (or
 * INVITE_HTTP_BASE_URL) points at a running Next production server.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createServerClient } from "@supabase/ssr";
import {
  createAnonClient,
  createSignedInTestUser,
  createServiceClient,
  getBeachBySlug,
  localAnonKey,
  localSupabaseUrl,
} from "./lib/supabase-test.ts";
import {
  listRevokedMediaDueForPurge,
  purgeAllRevokedMediaDue,
  purgeRevokedMediaBatch,
  storageObjectAbsent,
  storageObjectDownloadFails,
  storageObjectListed,
} from "./lib/purge-revoked-media.ts";

function assertNoStorageLeak(payload: unknown, label: string) {
  const text = JSON.stringify(payload);
  assert.ok(
    !/media-public|media-private|\.revoked-|storage_path|storage_bucket/i.test(
      text,
    ),
    `${label}: response must not leak Storage paths/buckets`,
  );
}

const httpBase = (
  process.env.MEDIA_TAKEDOWN_HTTP_BASE_URL ??
  process.env.INVITE_HTTP_BASE_URL ??
  ""
).replace(/\/$/, "");

async function authCookieHeader(
  email: string,
  password: string,
): Promise<string> {
  const jar = new Map<string, string>();
  const client = createServerClient(localSupabaseUrl, localAnonKey, {
    cookies: {
      getAll() {
        return [...jar.entries()].map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          jar.set(name, value);
        }
      },
    },
  });
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  assert.ok(jar.size > 0, "expected supabase auth cookies");
  return [...jar.entries()]
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

async function expireActiveTakedown(
  admin: ReturnType<typeof createServiceClient>,
  mediaId: string,
) {
  assert.equal(
    (
      await admin
        .from("media_takedown_events")
        .update({
          taken_down_at: new Date(Date.now() - 40 * 86400000).toISOString(),
          reinstate_deadline_at: new Date(
            Date.now() - 10 * 86400000,
          ).toISOString(),
        })
        .eq("media_asset_id", mediaId)
        .is("reinstated_at", null)
        .is("purged_at", null)
    ).error,
    null,
  );
}

async function assertAnonPublicObjectDenied(
  path: string,
  label: string,
): Promise<void> {
  const guest = createAnonClient();
  const downloaded = await guest.storage.from("media-public").download(path);
  assert.ok(
    downloaded.error || !downloaded.data,
    `${label}: anon direct public-bucket download must be denied`,
  );
}

describe("HERO-19 media takedown + retention API", () => {
  it("blocks delivery immediately, enforces authz, reinstate window, and purge", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-photo",
      roles: ["photographer"],
      displayName: "TD Photographer",
    });
    const surfer = await createSignedInTestUser({
      label: "hero19-td-surfer",
      roles: ["surfer"],
      displayName: "TD Surfer",
    });
    const mod = await createSignedInTestUser({
      label: "hero19-td-mod",
      roles: ["moderator"],
      displayName: "TD Moderator",
    });
    const selfMod = await createSignedInTestUser({
      label: "hero19-td-selfmod",
      roles: ["moderator", "photographer"],
      displayName: "TD Self Mod",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: true })
          .eq("id", surfer.userId)
      ).error,
      null,
    );

    const publicId = randomUUID();
    const privateId = randomUUID();
    const selfId = randomUUID();
    const publicPath = `${photo.userId}/2026/${publicId}.jpg`;
    const privatePath = `${photo.userId}/2026/${privateId}.jpg`;
    const selfPath = `${selfMod.userId}/2026/${selfId}.jpg`;
    const bytes = Buffer.from("hero19-takedown-bytes");

    for (const [bucket, path] of [
      ["media-public", publicPath],
      ["media-private", privatePath],
      ["media-private", selfPath],
    ] as const) {
      assert.equal(
        (
          await admin.storage
            .from(bucket)
            .upload(path, bytes, { contentType: "image/jpeg", upsert: false })
        ).error,
        null,
      );
    }

    assert.equal(
      (
        await admin.from("media_assets").insert([
          {
            id: publicId,
            photographer_id: photo.userId,
            beach_id: beach.id,
            media_type: "photo",
            storage_bucket: "media-public",
            storage_path: publicPath,
            visibility: "public",
            moderation_status: "approved",
            status: "ready",
            capture_local_date: "2026-08-02",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          },
          {
            id: privateId,
            photographer_id: photo.userId,
            beach_id: beach.id,
            media_type: "photo",
            storage_bucket: "media-private",
            storage_path: privatePath,
            visibility: "private",
            moderation_status: "pending",
            status: "ready",
            capture_local_date: "2026-08-02",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          },
          {
            id: selfId,
            photographer_id: selfMod.userId,
            beach_id: beach.id,
            media_type: "photo",
            storage_bucket: "media-private",
            storage_path: selfPath,
            visibility: "private",
            moderation_status: "pending",
            status: "ready",
            capture_local_date: "2026-08-02",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          },
        ])
      ).error,
      null,
    );

    const search = await admin
      .from("footage_search_requests")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-08-02",
        approx_start_at: "2026-08-02T15:00:00Z",
        approx_end_at: "2026-08-02T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(search.error, null, search.error?.message);

    const candidate = await admin
      .from("footage_candidates")
      .insert({
        surfer_id: surfer.userId,
        media_asset_id: privateId,
        search_request_id: search.data!.id,
        authorization_status: "visible_to_surfer",
        match_basis: "manual_test",
      })
      .select("id")
      .single();
    assert.equal(candidate.error, null, candidate.error?.message);
    const candidateId = candidate.data!.id;

    const guest = createAnonClient();

    // Pre-takedown: public gallery membership + anon Storage access exist.
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      1,
    );
    // Public media is app-proxied only: direct anon Storage reads are denied
    // even while approved (gallery membership above is the public path).
    assert.notEqual(
      (await guest.storage.from("media-public").download(publicPath)).error,
      null,
      "anon must not download media-public objects directly",
    );

    // Non-moderator cannot take down.
    const nonMod = await surfer.client.rpc("take_down_media_asset", {
      p_media_id: publicId,
      p_reason: "nope",
    });
    assert.ok(nonMod.error, "non-moderator must not take down");
    assertNoStorageLeak(nonMod, "non-mod takedown error");

    // Self-review blocked.
    const selfTd = await selfMod.client.rpc("take_down_media_asset", {
      p_media_id: selfId,
      p_reason: "self",
    });
    assert.ok(selfTd.error, "self-moderator must not take down own upload");
    assert.match(
      selfTd.error!.message,
      /cannot take down their own media/i,
    );

    // Moderator takedown of public + private.
    const tdPublic = await mod.client.rpc("take_down_media_asset", {
      p_media_id: publicId,
      p_reason: "public abuse",
    });
    assert.equal(tdPublic.error, null, tdPublic.error?.message);
    assertNoStorageLeak(tdPublic.data, "takedown event");

    const tdPrivate = await mod.client.rpc("take_down_media_asset", {
      p_media_id: privateId,
      p_reason: "private privacy",
    });
    assert.equal(tdPrivate.error, null, tdPrivate.error?.message);

    // Immediate access loss: gallery + footage preview + anon Storage RLS.
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      0,
    );
    await assertAnonPublicObjectDenied(
      publicPath,
      "owner/original public path must fail after takedown",
    );

    // Bytes remain at the original key (service role); no SQL rename.
    assert.equal(
      (await admin.storage.from("media-public").download(publicPath)).error,
      null,
      "takedown must keep original public bytes until purge",
    );
    assert.equal(
      (await admin.storage.from("media-private").download(privatePath)).error,
      null,
      "takedown must keep original private bytes until purge",
    );
    assert.equal(
      await storageObjectListed(admin, "media-public", publicPath),
      true,
    );

    const inbox = await surfer.client
      .from("footage_inbox")
      .select("preview_available")
      .eq("candidate_id", candidateId)
      .maybeSingle();
    assert.equal(inbox.data?.preview_available, false);

    // Photographer owner also cannot resolve public gallery membership.
    assert.equal(
      (
        await photo.client
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      0,
    );

    const event = await admin
      .from("media_takedown_events")
      .select(
        "id, reason, moderator_id, purged_at, previous_storage_path, revoked_storage_path",
      )
      .eq("media_asset_id", publicId)
      .is("reinstated_at", null)
      .maybeSingle();
    assert.equal(event.error, null, event.error?.message);
    assert.equal(event.data?.reason, "public abuse");
    assert.equal(event.data?.moderator_id, mod.userId);
    assert.equal(event.data?.purged_at, null);
    assert.equal(event.data?.previous_storage_path, publicPath);
    assert.equal(event.data?.revoked_storage_path, publicPath);
    assertNoStorageLeak(
      { reason: event.data?.reason, moderator_id: event.data?.moderator_id },
      "audit summary",
    );

    // Self-reinstatement denial: owner-moderator cannot reinstate own media.
    // Take down self media via other moderator first.
    assert.equal(
      (
        await mod.client.rpc("take_down_media_asset", {
          p_media_id: selfId,
          p_reason: "self media for reinstate denial",
        })
      ).error,
      null,
    );
    const selfReinstate = await selfMod.client.rpc("reinstate_media_asset", {
      p_media_id: selfId,
      p_notes: "self",
    });
    assert.ok(selfReinstate.error, "self-reinstatement must be denied");
    assert.match(
      selfReinstate.error!.message,
      /cannot reinstate their own media/i,
    );

    // Reinstate within window.
    const reinstate = await mod.client.rpc("reinstate_media_asset", {
      p_media_id: publicId,
      p_notes: "false positive",
    });
    assert.equal(reinstate.error, null, reinstate.error?.message);
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      1,
    );
    // Restored public access is gallery membership (above); direct anon
    // Storage reads stay denied by design (app-proxied delivery only).
    await assertAnonPublicObjectDenied(publicPath, "after reinstate");

    // Take down again, expire window, Storage-API purge of original key.
    assert.equal(
      (
        await mod.client.rpc("take_down_media_asset", {
          p_media_id: publicId,
          p_reason: "purge path",
        })
      ).error,
      null,
    );

    await expireActiveTakedown(admin, publicId);

    const dueBefore = await admin
      .from("media_takedown_events")
      .select(
        "id, previous_storage_bucket, previous_storage_path, revoked_storage_bucket, revoked_storage_path",
      )
      .eq("media_asset_id", publicId)
      .is("reinstated_at", null)
      .is("purged_at", null)
      .maybeSingle();
    assert.ok(dueBefore.data?.previous_storage_path);
    const originalBucket =
      dueBefore.data!.revoked_storage_bucket ??
      dueBefore.data!.previous_storage_bucket!;
    const originalPath =
      dueBefore.data!.revoked_storage_path ??
      dueBefore.data!.previous_storage_path!;
    assert.equal(originalPath, publicPath);

    assert.equal(
      await storageObjectListed(admin, originalBucket, originalPath),
      true,
      "original object bytes must exist before ops purge",
    );

    const listed = await listRevokedMediaDueForPurge(admin, 50);
    const dueRow = listed.find((row) => row.event_id === dueBefore.data!.id);
    assert.ok(dueRow, "list_revoked_media_due_for_purge must include expired event");
    assert.equal(dueRow.storage_bucket, originalBucket);
    assert.equal(dueRow.storage_path, originalPath);

    // Simulated failed delete: skip Storage remove, leave eligible for retry.
    const stillDue = await listRevokedMediaDueForPurge(admin, 50);
    assert.ok(
      stillDue.some((row) => row.event_id === dueBefore.data!.id),
      "item remains eligible when delete is not attempted",
    );
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .select("purged_at")
          .eq("id", dueBefore.data!.id)
          .single()
      ).data?.purged_at,
      null,
      "failed/skipped delete must not mark purged_at",
    );

    // Re-run completes via Storage API against the recorded original key.
    const purged = await purgeRevokedMediaBatch(admin, [dueRow]);
    assert.equal(purged.failures.length, 0, JSON.stringify(purged.failures));
    assert.equal(purged.completedEventIds.length, 1);
    assert.equal(purged.completedEventIds[0], dueBefore.data!.id);
    assert.ok(
      await storageObjectDownloadFails(admin, originalBucket, originalPath),
      "ops purge must physically delete original bytes (download fails)",
    );
    assert.equal(
      await storageObjectListed(admin, originalBucket, originalPath),
      false,
      "ops purge must remove object from Storage list",
    );
    assert.ok(
      await storageObjectAbsent(admin, originalBucket, originalPath),
      "ops purge must physically delete revoked bytes",
    );

    // Idempotent re-run (empty / unrelated).
    const purgedAgain = await purgeAllRevokedMediaDue(admin, { limit: 50 });
    assert.equal(
      purgedAgain.failures.length,
      0,
      JSON.stringify(purgedAgain.failures),
    );

    const afterPurge = await admin
      .from("media_takedown_events")
      .select(
        "purged_at, previous_storage_path, revoked_storage_path, reason, moderator_id",
      )
      .eq("media_asset_id", publicId)
      .not("purged_at", "is", null)
      .order("taken_down_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    assert.ok(afterPurge.data?.purged_at);
    assert.equal(afterPurge.data?.previous_storage_path, null);
    assert.equal(afterPurge.data?.revoked_storage_path, null);
    assert.equal(afterPurge.data?.reason, "purge path");
    assert.ok(afterPurge.data?.moderator_id);

    // Active / unrelated content still present (selfPath never purged).
    assert.equal(
      (await admin.storage.from("media-private").download(selfPath)).error,
      null,
      "purge must not delete active content",
    );
    // Unexpired private takedown must still retain its original object.
    const privateEvent = await admin
      .from("media_takedown_events")
      .select(
        "previous_storage_bucket, previous_storage_path, revoked_storage_bucket, revoked_storage_path, reinstate_deadline_at",
      )
      .eq("media_asset_id", privateId)
      .is("reinstated_at", null)
      .is("purged_at", null)
      .maybeSingle();
    const privateBucket =
      privateEvent.data!.revoked_storage_bucket ??
      privateEvent.data!.previous_storage_bucket!;
    const privateRecorded =
      privateEvent.data!.revoked_storage_path ??
      privateEvent.data!.previous_storage_path!;
    assert.equal(privateRecorded, privatePath);
    assert.ok(
      new Date(privateEvent.data!.reinstate_deadline_at).getTime() > Date.now(),
      "private takedown window should still be open",
    );
    assert.equal(
      await storageObjectListed(admin, privateBucket, privateRecorded),
      true,
      "unexpired revoked content must be preserved",
    );

    const lateReinstate = await mod.client.rpc("reinstate_media_asset", {
      p_media_id: publicId,
      p_notes: "too late",
    });
    assert.ok(lateReinstate.error, "reinstate after purge must fail");

    // Clients cannot list/complete.
    assert.ok(
      (await mod.client.rpc("list_revoked_media_due_for_purge", { p_limit: 5 }))
        .error,
      "moderator JWT must not list purge candidates",
    );
    assert.ok(
      (
        await mod.client.rpc("complete_revoked_media_purge", {
          p_event_ids: [dueBefore.data!.id],
        })
      ).error,
      "moderator JWT must not complete purge",
    );
  });

  it("keeps failed Storage deletes eligible and completes them on retry", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-retry-photo",
      roles: ["photographer"],
      displayName: "TD Retry Photo",
    });
    const mod = await createSignedInTestUser({
      label: "hero19-td-retry-mod",
      roles: ["moderator"],
      displayName: "TD Retry Mod",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");
    const mediaId = randomUUID();
    const path = `${photo.userId}/2026/${mediaId}-retry.jpg`;
    const bytes = Buffer.from("hero19-retry-purge-bytes");

    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(path, bytes, { contentType: "image/jpeg", upsert: false })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: mediaId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-public",
          storage_path: path,
          visibility: "public",
          moderation_status: "approved",
          status: "ready",
          capture_local_date: "2026-08-03",
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );

    assert.equal(
      (
        await mod.client.rpc("take_down_media_asset", {
          p_media_id: mediaId,
          p_reason: "retry safety",
        })
      ).error,
      null,
    );
    await expireActiveTakedown(admin, mediaId);

    const event = await admin
      .from("media_takedown_events")
      .select(
        "id, previous_storage_bucket, previous_storage_path, revoked_storage_bucket, revoked_storage_path",
      )
      .eq("media_asset_id", mediaId)
      .is("purged_at", null)
      .maybeSingle();
    assert.ok(event.data?.id);
    const recordedBucket =
      event.data!.revoked_storage_bucket ??
      event.data!.previous_storage_bucket!;
    const recordedPath =
      event.data!.revoked_storage_path ?? event.data!.previous_storage_path!;
    assert.equal(recordedPath, path);

    const dueRow = (
      await listRevokedMediaDueForPurge(admin, 50)
    ).find((row) => row.event_id === event.data!.id);
    assert.ok(dueRow);

    // Simulate a failed Storage remove: same client, but remove() errors.
    const failingAdmin = new Proxy(admin, {
      get(target, prop, receiver) {
        if (prop === "storage") {
          return {
            from(bucket: string) {
              const real = admin.storage.from(bucket);
              return new Proxy(real, {
                get(t, p) {
                  if (p === "remove") {
                    return async () => ({
                      data: null,
                      error: { name: "StorageError", message: "simulated Storage failure" },
                    });
                  }
                  const v = Reflect.get(t, p);
                  return typeof v === "function" ? v.bind(t) : v;
                },
              });
            },
          };
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as typeof admin;

    const failed = await purgeRevokedMediaBatch(failingAdmin, [dueRow]);
    assert.equal(failed.completedEventIds.length, 0);
    assert.ok(failed.failures.length >= 1, "simulated delete failure expected");
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .select("purged_at")
          .eq("id", event.data!.id)
          .single()
      ).data?.purged_at,
      null,
      "failed delete leaves item eligible",
    );
    assert.equal(
      await storageObjectListed(admin, recordedBucket, recordedPath),
      true,
      "bytes remain after simulated failure",
    );

    const retry = await purgeRevokedMediaBatch(admin, [dueRow]);
    assert.equal(retry.failures.length, 0, JSON.stringify(retry.failures));
    assert.deepEqual(retry.completedEventIds, [event.data!.id]);
    assert.ok(
      await storageObjectDownloadFails(admin, recordedBucket, recordedPath),
      "retry must physically delete bytes",
    );
    assert.ok(
      await storageObjectAbsent(admin, recordedBucket, recordedPath),
      "retry must remove object from Storage list",
    );
    assert.ok(
      (
        await admin
          .from("media_takedown_events")
          .select("purged_at")
          .eq("id", event.data!.id)
          .single()
      ).data?.purged_at,
    );
  });
});

describe("HERO-19 content HTTP delivery around takedown", { skip: !httpBase }, () => {
  it("checks media/footage content for owner, surfer, and anonymous across lifecycle", async () => {
    assert.ok(httpBase);

    const photo = await createSignedInTestUser({
      label: "hero19-td-http-photo",
      roles: ["photographer"],
      displayName: "TD HTTP Photo",
    });
    const surfer = await createSignedInTestUser({
      label: "hero19-td-http-surfer",
      roles: ["surfer"],
      displayName: "TD HTTP Surfer",
    });
    const mod = await createSignedInTestUser({
      label: "hero19-td-http-mod",
      roles: ["moderator"],
      displayName: "TD HTTP Mod",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");
    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: true })
          .eq("id", surfer.userId)
      ).error,
      null,
    );

    const publicId = randomUUID();
    const privateId = randomUUID();
    const publicPath = `${photo.userId}/2026/${publicId}-http.jpg`;
    const privatePath = `${photo.userId}/2026/${privateId}-http.jpg`;
    const bytes = Buffer.from("hero19-http-content-bytes");

    for (const [bucket, path] of [
      ["media-public", publicPath],
      ["media-private", privatePath],
    ] as const) {
      assert.equal(
        (
          await admin.storage
            .from(bucket)
            .upload(path, bytes, { contentType: "image/jpeg", upsert: false })
        ).error,
        null,
      );
    }

    assert.equal(
      (
        await admin.from("media_assets").insert([
          {
            id: publicId,
            photographer_id: photo.userId,
            beach_id: beach.id,
            media_type: "photo",
            storage_bucket: "media-public",
            storage_path: publicPath,
            visibility: "public",
            moderation_status: "approved",
            status: "ready",
            capture_local_date: "2026-08-04",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          },
          {
            id: privateId,
            photographer_id: photo.userId,
            beach_id: beach.id,
            media_type: "photo",
            storage_bucket: "media-private",
            storage_path: privatePath,
            visibility: "private",
            moderation_status: "pending",
            status: "ready",
            capture_local_date: "2026-08-04",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          },
        ])
      ).error,
      null,
    );

    const search = await admin
      .from("footage_search_requests")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-08-04",
        approx_start_at: "2026-08-04T15:00:00Z",
        approx_end_at: "2026-08-04T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(search.error, null, search.error?.message);

    const candidate = await admin
      .from("footage_candidates")
      .insert({
        surfer_id: surfer.userId,
        media_asset_id: privateId,
        search_request_id: search.data!.id,
        authorization_status: "visible_to_surfer",
        match_basis: "manual_http_test",
      })
      .select("id")
      .single();
    assert.equal(candidate.error, null, candidate.error?.message);
    const candidateId = candidate.data!.id;

    const ownerCookie = await authCookieHeader(photo.email, photo.password);
    const surferCookie = await authCookieHeader(surfer.email, surfer.password);
    const mediaUrl = `${httpBase}/api/media/${publicId}/content`;
    const footageUrl = `${httpBase}/api/footage/${candidateId}/content`;

    async function statusOf(
      url: string,
      cookie?: string,
    ): Promise<number> {
      const res = await fetch(url, {
        headers: cookie ? { Cookie: cookie } : undefined,
        redirect: "manual",
      });
      return res.status;
    }

    // Before takedown
    assert.equal(await statusOf(mediaUrl), 200, "anon public content before");
    assert.equal(
      await statusOf(mediaUrl, ownerCookie),
      200,
      "owner public content before",
    );
    assert.equal(
      await statusOf(footageUrl, surferCookie),
      200,
      "authorized surfer footage before",
    );
    assert.equal(
      await statusOf(footageUrl),
      401,
      "anonymous footage must stay closed",
    );

    assert.equal(
      (
        await mod.client.rpc("take_down_media_asset", {
          p_media_id: publicId,
          p_reason: "http public",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await mod.client.rpc("take_down_media_asset", {
          p_media_id: privateId,
          p_reason: "http private",
        })
      ).error,
      null,
    );

    // After takedown — content endpoints + direct public-bucket access.
    assert.equal(await statusOf(mediaUrl), 404, "anon public after takedown");
    assert.equal(
      await statusOf(mediaUrl, ownerCookie),
      404,
      "owner public after takedown",
    );
    assert.equal(
      await statusOf(footageUrl, surferCookie),
      404,
      "authorized surfer footage after takedown",
    );
    await assertAnonPublicObjectDenied(
      publicPath,
      "direct public-bucket after takedown",
    );

    assert.equal(
      (
        await mod.client.rpc("reinstate_media_asset", {
          p_media_id: publicId,
          p_notes: "http restore",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await mod.client.rpc("reinstate_media_asset", {
          p_media_id: privateId,
          p_notes: "http restore private",
        })
      ).error,
      null,
    );

    // After reinstatement
    assert.equal(await statusOf(mediaUrl), 200, "anon public after reinstate");
    assert.equal(
      await statusOf(mediaUrl, ownerCookie),
      200,
      "owner public after reinstate",
    );
    // Takedown withdraws footage candidates (HERO-16 reconcile); reinstatement
    // deliberately does not re-grant surfer access — the photographer must
    // authorize again. Surfer access stays closed after reinstate.
    assert.equal(
      await statusOf(footageUrl, surferCookie),
      404,
      "surfer footage stays withdrawn after reinstate (re-authorization required)",
    );
  });
});
