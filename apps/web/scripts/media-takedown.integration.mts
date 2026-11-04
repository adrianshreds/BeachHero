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
  completePendingQuarantine,
  quarantineObjectPath,
  reconcileLegacyRevokedMetadata,
  reconcilePendingQuarantines,
  restoreQuarantinedMediaObject,
  storageObjectDownloadFails as qDownloadFails,
  storageObjectListed as qListed,
} from "../src/lib/media/quarantine-storage.ts";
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

async function takeDownAndQuarantine(
  modClient: ReturnType<typeof createSignedInTestUser> extends Promise<infer U>
    ? U["client"]
    : never,
  admin: ReturnType<typeof createServiceClient>,
  mediaId: string,
  reason: string,
): Promise<{ eventId: string; quarantinePath: string; previousPath: string; previousBucket: string }> {
  const td = await modClient.rpc("take_down_media_asset", {
    p_media_id: mediaId,
    p_reason: reason,
  });
  assert.equal(td.error, null, td.error?.message);
  assertNoStorageLeak(td.data, "takedown event");
  const eventId = (td.data as { event_id: string }).event_id;
  assert.ok(eventId);

  const event = await admin
    .from("media_takedown_events")
    .select(
      "previous_storage_bucket, previous_storage_path, quarantine_status",
    )
    .eq("id", eventId)
    .single();
  assert.equal(event.error, null, event.error?.message);
  assert.equal(event.data!.quarantine_status, "pending");

  const location = await completePendingQuarantine(admin, {
    eventId,
    sourceBucket: event.data!.previous_storage_bucket!,
    sourcePath: event.data!.previous_storage_path!,
  });

  return {
    eventId,
    quarantinePath: location.path,
    previousPath: event.data!.previous_storage_path!,
    previousBucket: event.data!.previous_storage_bucket!,
  };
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

    // Pre-takedown: owner/moderator can download + mint signed URLs (both buckets).
    assert.equal(
      (await photo.client.storage.from("media-public").download(publicPath))
        .error,
      null,
      "owner public download allowed before takedown",
    );
    assert.equal(
      (await photo.client.storage.from("media-private").download(privatePath))
        .error,
      null,
      "owner private download allowed before takedown",
    );
    assert.equal(
      (await mod.client.storage.from("media-public").download(publicPath)).error,
      null,
      "moderator public download allowed before takedown",
    );
    const prePublicSigned = await photo.client.storage
      .from("media-public")
      .createSignedUrl(publicPath, 120);
    assert.equal(prePublicSigned.error, null, prePublicSigned.error?.message);
    assert.ok(prePublicSigned.data?.signedUrl);
    const prePrivateSigned = await photo.client.storage
      .from("media-private")
      .createSignedUrl(privatePath, 120);
    assert.equal(prePrivateSigned.error, null, prePrivateSigned.error?.message);
    assert.ok(prePrivateSigned.data?.signedUrl);

    // Pre-takedown gallery membership.
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      1,
    );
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

    // Moderator takedown + Storage quarantine (public).
    const publicQ = await takeDownAndQuarantine(
      mod.client,
      admin,
      publicId,
      "public abuse",
    );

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

    // Owner + moderator direct download / createSignedUrl denied after takedown.
    assert.ok(
      (await photo.client.storage.from("media-public").download(publicPath))
        .error ||
        !(await photo.client.storage.from("media-public").download(publicPath))
          .data,
      "owner download denied after takedown (public)",
    );
    assert.ok(
      (await mod.client.storage.from("media-public").download(publicPath)).error,
      "moderator download denied after takedown (public)",
    );
    assert.ok(
      (
        await photo.client.storage
          .from("media-public")
          .createSignedUrl(publicPath, 60)
      ).error,
      "createSignedUrl denied after takedown (public)",
    );

    // Quarantine moved public bytes off the original key.
    assert.ok(
      await storageObjectDownloadFails(admin, "media-public", publicPath),
      "quarantine must move public bytes off the original key",
    );
    assert.equal(
      await storageObjectListed(admin, "media-private", publicQ.quarantinePath),
      true,
    );
    // media_assets.storage_path still original.
    assert.equal(
      (
        await admin
          .from("media_assets")
          .select("storage_path")
          .eq("id", publicId)
          .single()
      ).data?.storage_path,
      publicPath,
    );

    // Pre-takedown signed URL must fail after quarantine (anon fetch).
    const stalePublic = await fetch(prePublicSigned.data!.signedUrl);
    assert.ok(
      stalePublic.status >= 400,
      "pre-takedown signed URL must fail after quarantine (public)",
    );

    // Private takedown + quarantine.
    const privateQ = await takeDownAndQuarantine(
      mod.client,
      admin,
      privateId,
      "private privacy",
    );
    assert.ok(
      (await photo.client.storage.from("media-private").download(privatePath))
        .error,
      "owner download denied after takedown (private)",
    );
    assert.ok(
      (
        await photo.client.storage
          .from("media-private")
          .createSignedUrl(privatePath, 60)
      ).error,
      "createSignedUrl denied after takedown (private)",
    );
    const stalePrivate = await fetch(prePrivateSigned.data!.signedUrl);
    assert.ok(
      stalePrivate.status >= 400,
      "pre-takedown signed URL must fail after quarantine (private)",
    );
    assert.ok(
      await storageObjectDownloadFails(admin, "media-private", privatePath),
      "quarantine must move private bytes off the original key",
    );
    assert.equal(
      await storageObjectListed(admin, "media-private", privateQ.quarantinePath),
      true,
    );

    const inbox = await surfer.client
      .from("footage_inbox")
      .select("preview_available")
      .eq("candidate_id", candidateId)
      .maybeSingle();
    assert.equal(inbox.data?.preview_available, false);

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
        "id, reason, moderator_id, purged_at, previous_storage_path, revoked_storage_path, quarantine_status, quarantine_storage_path",
      )
      .eq("media_asset_id", publicId)
      .is("reinstated_at", null)
      .maybeSingle();
    assert.equal(event.error, null, event.error?.message);
    assert.equal(event.data?.reason, "public abuse");
    assert.equal(event.data?.moderator_id, mod.userId);
    assert.equal(event.data?.purged_at, null);
    assert.equal(event.data?.previous_storage_path, publicPath);
    assert.equal(event.data?.quarantine_status, "done");
    assert.equal(event.data?.quarantine_storage_path, publicQ.quarantinePath);
    assertNoStorageLeak(
      { reason: event.data?.reason, moderator_id: event.data?.moderator_id },
      "audit summary",
    );

    // Self-reinstatement denial.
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

    // Reinstate moves back and access is restored.
    await restoreQuarantinedMediaObject(admin, {
      quarantineBucket: "media-private",
      quarantinePath: publicQ.quarantinePath,
      destBucket: "media-public",
      destPath: publicPath,
    });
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
      "reinstate moves back and access is restored (gallery)",
    );
    assert.equal(
      (await photo.client.storage.from("media-public").download(publicPath))
        .error,
      null,
      "reinstate moves back and access is restored (owner download)",
    );
    const postReinstateSigned = await photo.client.storage
      .from("media-public")
      .createSignedUrl(publicPath, 60);
    assert.equal(
      postReinstateSigned.error,
      null,
      "reinstate moves back and access is restored (new signed URL)",
    );
    const postFetch = await fetch(postReinstateSigned.data!.signedUrl);
    assert.equal(postFetch.status, 200, "new signed URL works after reinstate");
    await assertAnonPublicObjectDenied(publicPath, "after reinstate");

    // Take down again, quarantine, expire, purge quarantine key.
    const publicQ2 = await takeDownAndQuarantine(
      mod.client,
      admin,
      publicId,
      "purge path",
    );
    await expireActiveTakedown(admin, publicId);

    const dueBefore = await admin
      .from("media_takedown_events")
      .select(
        "id, previous_storage_bucket, previous_storage_path, quarantine_storage_bucket, quarantine_storage_path, quarantine_status",
      )
      .eq("media_asset_id", publicId)
      .is("reinstated_at", null)
      .is("purged_at", null)
      .maybeSingle();
    assert.ok(dueBefore.data?.quarantine_storage_path);
    assert.equal(dueBefore.data!.quarantine_status, "done");
    const purgeBucket = dueBefore.data!.quarantine_storage_bucket!;
    const purgePath = dueBefore.data!.quarantine_storage_path!;
    assert.equal(purgePath, publicQ2.quarantinePath);

    assert.equal(
      await storageObjectListed(admin, purgeBucket, purgePath),
      true,
      "quarantine object bytes must exist before ops purge",
    );

    const listed = await listRevokedMediaDueForPurge(admin, 50);
    const dueRow = listed.find((row) => row.event_id === dueBefore.data!.id);
    assert.ok(dueRow, "list_revoked_media_due_for_purge must include expired event");
    assert.equal(dueRow.storage_bucket, purgeBucket);
    assert.equal(dueRow.storage_path, purgePath);

    const stillDue = await listRevokedMediaDueForPurge(admin, 50);
    assert.ok(
      stillDue.some((row) => row.event_id === dueBefore.data!.id),
      "item remains eligible when delete is not attempted",
    );

    const purged = await purgeRevokedMediaBatch(admin, [dueRow]);
    assert.equal(purged.failures.length, 0, JSON.stringify(purged.failures));
    assert.equal(purged.completedEventIds.length, 1);
    assert.ok(
      await storageObjectDownloadFails(admin, purgeBucket, purgePath),
      "ops purge must physically delete quarantine bytes (download fails)",
    );
    assert.equal(
      await storageObjectListed(admin, purgeBucket, purgePath),
      false,
      "ops purge must remove quarantine object from Storage list",
    );
    assert.ok(
      await storageObjectAbsent(admin, purgeBucket, purgePath),
      "ops purge must physically delete revoked bytes",
    );

    const purgedAgain = await purgeAllRevokedMediaDue(admin, { limit: 50 });
    assert.equal(
      purgedAgain.failures.length,
      0,
      JSON.stringify(purgedAgain.failures),
    );

    const afterPurge = await admin
      .from("media_takedown_events")
      .select(
        "purged_at, previous_storage_path, revoked_storage_path, quarantine_storage_path, reason, moderator_id",
      )
      .eq("media_asset_id", publicId)
      .not("purged_at", "is", null)
      .order("taken_down_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    assert.ok(afterPurge.data?.purged_at);
    assert.equal(afterPurge.data?.previous_storage_path, null);
    assert.equal(afterPurge.data?.quarantine_storage_path, null);
    assert.equal(afterPurge.data?.reason, "purge path");

    // Unexpired private quarantine must remain.
    assert.equal(
      await storageObjectListed(admin, "media-private", privateQ.quarantinePath),
      true,
      "unexpired revoked content must be preserved",
    );
    // Active selfPath never purged (still at original; quarantine pending for self).
    assert.equal(
      (await admin.storage.from("media-private").download(selfPath)).error,
      null,
      "purge must not delete active content",
    );

    const lateReinstate = await mod.client.rpc("reinstate_media_asset", {
      p_media_id: publicId,
      p_notes: "too late",
    });
    assert.ok(lateReinstate.error, "reinstate after purge must fail");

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

    const q = await takeDownAndQuarantine(
      mod.client,
      admin,
      mediaId,
      "retry safety",
    );
    await expireActiveTakedown(admin, mediaId);

    const dueRow = (
      await listRevokedMediaDueForPurge(admin, 50)
    ).find((row) => row.event_id === q.eventId);
    assert.ok(dueRow);
    assert.equal(dueRow.storage_path, q.quarantinePath);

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
                      error: {
                        name: "StorageError",
                        message: "simulated Storage failure",
                      },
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
          .eq("id", q.eventId)
          .single()
      ).data?.purged_at,
      null,
      "failed delete leaves item eligible",
    );
    assert.equal(
      await storageObjectListed(admin, "media-private", q.quarantinePath),
      true,
      "bytes remain after simulated failure",
    );

    const retry = await purgeRevokedMediaBatch(admin, [dueRow]);
    assert.equal(retry.failures.length, 0, JSON.stringify(retry.failures));
    assert.deepEqual(retry.completedEventIds, [q.eventId]);
    assert.ok(
      await storageObjectDownloadFails(admin, "media-private", q.quarantinePath),
      "retry must physically delete bytes",
    );
    assert.ok(
      await storageObjectAbsent(admin, "media-private", q.quarantinePath),
      "retry must remove object from Storage list",
    );
  });

  it("quarantine failure path stays pending, blocked and retryable; reconcile completes it", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-qfail-photo",
      roles: ["photographer"],
    });
    const mod = await createSignedInTestUser({
      label: "hero19-td-qfail-mod",
      roles: ["moderator"],
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");
    const mediaId = randomUUID();
    const path = `${photo.userId}/2026/${mediaId}-qfail.jpg`;
    const bytes = Buffer.from("hero19-qfail-bytes");

    assert.equal(
      (
        await admin.storage
          .from("media-private")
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
          storage_bucket: "media-private",
          storage_path: path,
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
          capture_local_date: "2026-08-05",
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );

    const td = await mod.client.rpc("take_down_media_asset", {
      p_media_id: mediaId,
      p_reason: "leave pending",
    });
    assert.equal(td.error, null, td.error?.message);
    const eventId = (td.data as { event_id: string }).event_id;

    // Status blocks even while quarantine pending.
    assert.ok(
      (await photo.client.storage.from("media-private").download(path)).error,
      "owner download denied while quarantine pending",
    );
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .select("quarantine_status")
          .eq("id", eventId)
          .single()
      ).data?.quarantine_status,
      "pending",
      "quarantine failure path stays pending",
    );
    assert.equal(
      await storageObjectListed(admin, "media-private", path),
      true,
      "original bytes remain while pending",
    );

    const reconciled = await reconcilePendingQuarantines(admin, { limit: 50 });
    assert.ok(
      reconciled.completed.includes(eventId),
      "reconcile completes pending quarantine",
    );
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .select("quarantine_status, quarantine_storage_path")
          .eq("id", eventId)
          .single()
      ).data?.quarantine_status,
      "done",
    );
    const qPath = quarantineObjectPath(eventId, path);
    assert.ok(await qDownloadFails(admin, "media-private", path));
    assert.equal(await qListed(admin, "media-private", qPath), true);
  });

  it("legacy .revoked-* reconciliation realigns then Storage-deletes; skips live originals", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-legacy-photo",
      roles: ["photographer"],
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    // Orphan legacy: upload real bytes, then apply the old-style SQL rename.
    const orphanOriginal = `${photo.userId}/2026/${randomUUID()}-legacy-orphan.jpg`;
    const orphanBytes = Buffer.from("hero19-legacy-orphan-bytes");
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(orphanOriginal, orphanBytes, {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    const orphanRevoked = await admin.rpc(
      "seed_legacy_revoked_metadata_fixture",
      {
        p_bucket: "media-public",
        p_original_name: orphanOriginal,
        p_age_days: 40,
      },
    );
    assert.equal(orphanRevoked.error, null, orphanRevoked.error?.message);
    assert.match(String(orphanRevoked.data), /\.revoked-[0-9a-f-]+$/);

    // Live legacy: media_assets still references original — must skip.
    const liveId = randomUUID();
    const liveOriginal = `${photo.userId}/2026/${liveId}-legacy-live.jpg`;
    const liveBytes = Buffer.from("hero19-legacy-live-bytes");
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(liveOriginal, liveBytes, {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    const liveRevoked = await admin.rpc("seed_legacy_revoked_metadata_fixture", {
      p_bucket: "media-public",
      p_original_name: liveOriginal,
      p_age_days: 40,
    });
    assert.equal(liveRevoked.error, null, liveRevoked.error?.message);
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: liveId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-public",
          storage_path: liveOriginal,
          visibility: "public",
          moderation_status: "approved",
          status: "ready",
          capture_local_date: "2026-08-06",
          declared_byte_size: liveBytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );

    const result = await reconcileLegacyRevokedMetadata(admin, { limit: 100 });
    assert.ok(
      result.purged.includes(orphanOriginal),
      "legacy .revoked-* reconciliation must purge orphan original",
    );
    assert.ok(
      await storageObjectDownloadFails(admin, "media-public", orphanOriginal),
      "legacy orphan bytes must be gone",
    );
    assert.ok(
      result.skipped.some(
        (row) =>
          row.original_name === liveOriginal &&
          row.skip_reason === "live_media_assets_references_original",
      ),
      "legacy row whose original key is live is skipped",
    );
  });

  it("owner withdrawal enters retention and is purged after expiry", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-withdraw-photo",
      roles: ["photographer"],
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");
    const mediaId = randomUUID();
    const path = `${photo.userId}/2026/${mediaId}-withdraw.jpg`;
    const bytes = Buffer.from("hero19-owner-withdraw-bytes");

    assert.equal(
      (
        await admin.storage
          .from("media-private")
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
          storage_bucket: "media-private",
          storage_path: path,
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
          capture_local_date: "2026-08-07",
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );

    const withdrawn = await photo.client.rpc("withdraw_own_media_asset", {
      p_media_id: mediaId,
      p_reason: "owner cleanup",
    });
    assert.equal(withdrawn.error, null, withdrawn.error?.message);
    assertNoStorageLeak(withdrawn.data, "owner withdrawal receipt");
    const eventId = (withdrawn.data as { event_id: string }).event_id;

    assert.equal(
      (
        await admin
          .from("media_assets")
          .select("status")
          .eq("id", mediaId)
          .single()
      ).data?.status,
      "removed",
      "owner withdrawal enters retention",
    );
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .select("event_type, quarantine_status")
          .eq("id", eventId)
          .single()
      ).data?.event_type,
      "owner_withdrawal",
    );

    await completePendingQuarantine(admin, {
      eventId,
      sourceBucket: "media-private",
      sourcePath: path,
    });
    await expireActiveTakedown(admin, mediaId);

    const due = (await listRevokedMediaDueForPurge(admin, 50)).find(
      (row) => row.event_id === eventId,
    );
    assert.ok(due);
    const purged = await purgeRevokedMediaBatch(admin, [due]);
    assert.equal(purged.failures.length, 0, JSON.stringify(purged.failures));
    assert.ok(
      await storageObjectAbsent(admin, due.storage_bucket, due.storage_path),
      "owner withdrawal purged after expiry",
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

    const pubQ = await takeDownAndQuarantine(
      mod.client,
      admin,
      publicId,
      "http public",
    );
    await takeDownAndQuarantine(mod.client, admin, privateId, "http private");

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

    await restoreQuarantinedMediaObject(admin, {
      quarantineBucket: "media-private",
      quarantinePath: pubQ.quarantinePath,
      destBucket: "media-public",
      destPath: publicPath,
    });
    assert.equal(
      (
        await mod.client.rpc("reinstate_media_asset", {
          p_media_id: publicId,
          p_notes: "http restore",
        })
      ).error,
      null,
    );
    // Private reinstate also needs restore if quarantined — restore then reinstate.
    const privateEvent = await admin
      .from("media_takedown_events")
      .select("quarantine_storage_bucket, quarantine_storage_path, previous_storage_bucket, previous_storage_path")
      .eq("media_asset_id", privateId)
      .is("reinstated_at", null)
      .maybeSingle();
    if (
      privateEvent.data?.quarantine_storage_path &&
      privateEvent.data.quarantine_storage_bucket
    ) {
      await restoreQuarantinedMediaObject(admin, {
        quarantineBucket: privateEvent.data.quarantine_storage_bucket,
        quarantinePath: privateEvent.data.quarantine_storage_path,
        destBucket: privateEvent.data.previous_storage_bucket!,
        destPath: privateEvent.data.previous_storage_path!,
      });
    }
    assert.equal(
      (
        await mod.client.rpc("reinstate_media_asset", {
          p_media_id: privateId,
          p_notes: "http restore private",
        })
      ).error,
      null,
    );

    assert.equal(await statusOf(mediaUrl), 200, "anon public after reinstate");
    assert.equal(
      await statusOf(mediaUrl, ownerCookie),
      200,
      "owner public after reinstate",
    );
    assert.equal(
      await statusOf(footageUrl, surferCookie),
      404,
      "surfer footage stays withdrawn after reinstate (re-authorization required)",
    );
  });
});
