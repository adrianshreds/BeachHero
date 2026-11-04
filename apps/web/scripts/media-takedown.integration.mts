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
  completeRestoringReinstatement,
  loadActiveRetentionEvent,
  quarantineObjectPath,
  reconcileLegacyRevokedMetadata,
  reconcilePendingQuarantines,
  reconcilePendingReinstatements,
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
      "previous_storage_bucket, previous_storage_path, quarantine_status, quarantine_storage_bucket, quarantine_storage_path",
    )
    .eq("id", eventId)
    .single();
  assert.equal(event.error, null, event.error?.message);
  assert.equal(event.data!.quarantine_status, "pending");
  assert.equal(
    event.data!.quarantine_storage_path,
    quarantineObjectPath(eventId, event.data!.previous_storage_path!),
    "takedown must record deterministic quarantine path before Storage",
  );

  const location = await completePendingQuarantine(admin, {
    eventId,
    sourceBucket: event.data!.previous_storage_bucket!,
    sourcePath: event.data!.previous_storage_path!,
    quarantineBucket: event.data!.quarantine_storage_bucket,
    quarantinePath: event.data!.quarantine_storage_path,
  });

  return {
    eventId,
    quarantinePath: location.path,
    previousPath: event.data!.previous_storage_path!,
    previousBucket: event.data!.previous_storage_bucket!,
  };
}

async function beginAndCompleteReinstate(
  modClient: ReturnType<typeof createSignedInTestUser> extends Promise<infer U>
    ? U["client"]
    : never,
  admin: ReturnType<typeof createServiceClient>,
  mediaId: string,
  notes: string,
) {
  const began = await modClient.rpc("begin_media_reinstatement", {
    p_media_id: mediaId,
    p_notes: notes,
  });
  assert.equal(began.error, null, began.error?.message);
  const eventId = (began.data as { event_id: string }).event_id;
  const event = await loadActiveRetentionEvent(admin, mediaId);
  assert.ok(event);
  assert.equal(event!.reinstateStatus, "restoring");
  assert.equal(event!.eventId, eventId);
  await completeRestoringReinstatement(admin, event!);
  return eventId;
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

    // Self-reinstatement denial: begin fails before any Storage move.
    const selfQ = await takeDownAndQuarantine(
      mod.client,
      admin,
      selfId,
      "self media for reinstate denial",
    );
    const selfPreSigned = await admin.storage
      .from("media-private")
      .createSignedUrl(selfQ.previousPath, 60);
    // Signed URL for original key should already fail (quarantined).
    if (selfPreSigned.data?.signedUrl) {
      const staleSelf = await fetch(selfPreSigned.data.signedUrl);
      assert.ok(
        staleSelf.status >= 400,
        "pre-takedown signed URL still fails after quarantine (self)",
      );
    }
    const selfReinstate = await selfMod.client.rpc("begin_media_reinstatement", {
      p_media_id: selfId,
      p_notes: "self",
    });
    assert.ok(selfReinstate.error, "self-reinstatement must be denied");
    assert.match(
      selfReinstate.error!.message,
      /cannot reinstate their own media/i,
    );
    assert.equal(
      await storageObjectListed(admin, "media-private", selfQ.quarantinePath),
      true,
      "rejected self-reinstatement leaves bytes at the quarantine key",
    );
    assert.ok(
      await storageObjectDownloadFails(admin, "media-private", selfQ.previousPath),
      "rejected self-reinstatement leaves the original key absent",
    );
    // Another moderator can reinstate; restores bytes for later active-content checks.
    await beginAndCompleteReinstate(
      mod.client,
      admin,
      selfId,
      "other mod restores self media",
    );

    // Reinstate moves back and access is restored (begin → Storage → complete).
    await beginAndCompleteReinstate(
      mod.client,
      admin,
      publicId,
      "false positive",
    );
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

    const lateReinstate = await mod.client.rpc("begin_media_reinstatement", {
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
          p_event_id: dueBefore.data!.id,
          p_lease_token: randomUUID(),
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

    const eventRow = await admin
      .from("media_takedown_events")
      .select(
        "previous_storage_bucket, previous_storage_path, quarantine_storage_bucket, quarantine_storage_path",
      )
      .eq("id", eventId)
      .single();
    assert.equal(eventRow.error, null, eventRow.error?.message);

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
    assert.equal(eventRow.data!.quarantine_storage_path, qPath);
    assert.ok(await qDownloadFails(admin, "media-private", path));
    assert.equal(await qListed(admin, "media-private", qPath), true);
  });

  it("quarantine resumes after injected failures; purge of pending clears both locations", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-qresume-photo",
      roles: ["photographer"],
    });
    const mod = await createSignedInTestUser({
      label: "hero19-td-qresume-mod",
      roles: ["moderator"],
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    async function seedPublic(label: string) {
      const mediaId = randomUUID();
      const path = `${photo.userId}/2026/${mediaId}-${label}.jpg`;
      const bytes = Buffer.from(`hero19-qresume-${label}`);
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
            capture_local_date: "2026-08-08",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          })
        ).error,
        null,
      );
      const td = await mod.client.rpc("take_down_media_asset", {
        p_media_id: mediaId,
        p_reason: `qresume ${label}`,
      });
      assert.equal(td.error, null, td.error?.message);
      const eventId = (td.data as { event_id: string }).event_id;
      const event = await admin
        .from("media_takedown_events")
        .select(
          "previous_storage_bucket, previous_storage_path, quarantine_storage_bucket, quarantine_storage_path",
        )
        .eq("id", eventId)
        .single();
      assert.equal(event.error, null, event.error?.message);
      return { mediaId, path, eventId, event: event.data! };
    }

    for (const point of ["after_copy", "after_remove", "before_record"] as const) {
      const seeded = await seedPublic(point);
      await assert.rejects(
        () =>
          completePendingQuarantine(
            admin,
            {
              eventId: seeded.eventId,
              sourceBucket: seeded.event.previous_storage_bucket!,
              sourcePath: seeded.event.previous_storage_path!,
              quarantineBucket: seeded.event.quarantine_storage_bucket,
              quarantinePath: seeded.event.quarantine_storage_path,
            },
            { fault: { point } },
          ),
        /injected fault/,
      );
      assert.equal(
        (
          await admin
            .from("media_takedown_events")
            .select("quarantine_status")
            .eq("id", seeded.eventId)
            .single()
        ).data?.quarantine_status,
        "pending",
        `quarantine failure path stays pending after ${point}`,
      );
      assert.equal(
        (
          await admin
            .from("media_takedown_events")
            .update({
              storage_lease_until: new Date(Date.now() - 1000).toISOString(),
            })
            .eq("id", seeded.eventId)
        ).error,
        null,
      );
      const resumed = await reconcilePendingQuarantines(admin, { limit: 50 });
      assert.ok(
        resumed.completed.includes(seeded.eventId),
        `reconcile completes pending quarantine after ${point}`,
      );
    }

    // Same-bucket move fault (media-private).
    {
      const mediaId = randomUUID();
      const path = `${photo.userId}/2026/${mediaId}-after-move.jpg`;
      const bytes = Buffer.from("hero19-qresume-after-move");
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
            capture_local_date: "2026-08-08",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          })
        ).error,
        null,
      );
      const td = await mod.client.rpc("take_down_media_asset", {
        p_media_id: mediaId,
        p_reason: "qresume after_move",
      });
      assert.equal(td.error, null, td.error?.message);
      const eventId = (td.data as { event_id: string }).event_id;
      const event = await admin
        .from("media_takedown_events")
        .select(
          "previous_storage_bucket, previous_storage_path, quarantine_storage_bucket, quarantine_storage_path",
        )
        .eq("id", eventId)
        .single();
      await assert.rejects(
        () =>
          completePendingQuarantine(
            admin,
            {
              eventId,
              sourceBucket: event.data!.previous_storage_bucket!,
              sourcePath: event.data!.previous_storage_path!,
              quarantineBucket: event.data!.quarantine_storage_bucket,
              quarantinePath: event.data!.quarantine_storage_path,
            },
            { fault: { point: "after_move" } },
          ),
        /injected fault/,
      );
      assert.equal(
        (
          await admin
            .from("media_takedown_events")
            .update({
              storage_lease_until: new Date(Date.now() - 1000).toISOString(),
            })
            .eq("id", eventId)
        ).error,
        null,
      );
      const resumed = await reconcilePendingQuarantines(admin, { limit: 50 });
      assert.ok(
        resumed.completed.includes(eventId),
        "reconcile completes pending quarantine after after_move",
      );
    }

    // Pending (never recorded done) purge deletes both locations.
    const pendingSeed = await seedPublic("pending-purge");
    await completePendingQuarantine(
      admin,
      {
        eventId: pendingSeed.eventId,
        sourceBucket: pendingSeed.event.previous_storage_bucket!,
        sourcePath: pendingSeed.event.previous_storage_path!,
        quarantineBucket: pendingSeed.event.quarantine_storage_bucket,
        quarantinePath: pendingSeed.event.quarantine_storage_path,
      },
      { fault: { point: "before_record" } },
    ).catch(() => undefined);
    // Leave pending with possible partial quarantine; force pending, clear lease, expire.
    await admin
      .from("media_takedown_events")
      .update({
        quarantine_status: "pending",
        storage_op: null,
        storage_lease_token: null,
        storage_lease_until: null,
      })
      .eq("id", pendingSeed.eventId);
    await expireActiveTakedown(admin, pendingSeed.mediaId);
    const due = (await listRevokedMediaDueForPurge(admin, 50)).find(
      (row) => row.event_id === pendingSeed.eventId,
    );
    assert.ok(due, "pending expired event is due for purge");
    assert.ok(due.secondary_storage_path, "pending purge lists secondary quarantine key");
    const purged = await purgeRevokedMediaBatch(admin, [due]);
    assert.equal(purged.failures.length, 0, JSON.stringify(purged.failures));
    assert.ok(
      await storageObjectAbsent(admin, due.storage_bucket, due.storage_path),
      "purge leaves nothing behind at original",
    );
    assert.ok(
      await storageObjectAbsent(
        admin,
        due.secondary_storage_bucket!,
        due.secondary_storage_path!,
      ),
      "purge leaves nothing behind at quarantine",
    );
  });

  it("rejected expired reinstatement leaves quarantine bytes; restoring resumes via reconcile; purge skips restoring", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-restore-photo",
      roles: ["photographer"],
    });
    const mod = await createSignedInTestUser({
      label: "hero19-td-restore-mod",
      roles: ["moderator"],
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    const expiredId = randomUUID();
    const expiredPath = `${photo.userId}/2026/${expiredId}-expired.jpg`;
    const bytes = Buffer.from("hero19-expired-reinstate");
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(expiredPath, bytes, { contentType: "image/jpeg", upsert: false })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: expiredId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-public",
          storage_path: expiredPath,
          visibility: "public",
          moderation_status: "approved",
          status: "ready",
          capture_local_date: "2026-08-09",
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );
    const expiredQ = await takeDownAndQuarantine(
      mod.client,
      admin,
      expiredId,
      "expire reinstate",
    );
    await expireActiveTakedown(admin, expiredId);
    const expiredBegin = await mod.client.rpc("begin_media_reinstatement", {
      p_media_id: expiredId,
      p_notes: "too late",
    });
    assert.ok(expiredBegin.error, "expired reinstatement must be denied");
    assert.match(
      expiredBegin.error!.message,
      /reinstatement window has expired/i,
    );
    assert.equal(
      await storageObjectListed(admin, "media-private", expiredQ.quarantinePath),
      true,
      "expired reinstatement leaves bytes at the quarantine key",
    );
    assert.ok(
      await storageObjectDownloadFails(admin, "media-public", expiredPath),
      "expired reinstatement leaves the original key absent",
    );
    const preSigned = await admin.storage
      .from("media-public")
      .createSignedUrl(expiredPath, 60);
    // createSignedUrl may succeed for service role; fetch of original must fail.
    if (preSigned.data?.signedUrl) {
      const stale = await fetch(preSigned.data.signedUrl);
      assert.ok(
        stale.status >= 400,
        "pre-takedown signed URL still fails after expired reinstate denial",
      );
    }

    // Restoring + complete failure → reconcile resumes.
    const restoreId = randomUUID();
    const restorePath = `${photo.userId}/2026/${restoreId}-restore.jpg`;
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(restorePath, bytes, { contentType: "image/jpeg", upsert: false })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: restoreId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-public",
          storage_path: restorePath,
          visibility: "public",
          moderation_status: "approved",
          status: "ready",
          capture_local_date: "2026-08-09",
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );
    await takeDownAndQuarantine(mod.client, admin, restoreId, "restore resume");
    const began = await mod.client.rpc("begin_media_reinstatement", {
      p_media_id: restoreId,
      p_notes: "resume me",
    });
    assert.equal(began.error, null, began.error?.message);
    const restoring = await loadActiveRetentionEvent(admin, restoreId);
    assert.ok(restoring);
    assert.equal(restoring!.reinstateStatus, "restoring");
    await assert.rejects(
      () =>
        completeRestoringReinstatement(admin, restoring!, {
          fault: { point: "before_complete_reinstate" },
        }),
      /injected fault/,
    );
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .select("reinstate_status, reinstated_at")
          .eq("id", restoring!.eventId)
          .single()
      ).data?.reinstate_status,
      "restoring",
      "failure after a successful move leaves reinstate_status=restoring",
    );
    // Purge must never delete a restoring event's bytes.
    await expireActiveTakedown(admin, restoreId);
    const dueRestoring = (await listRevokedMediaDueForPurge(admin, 100)).find(
      (row) => row.event_id === restoring!.eventId,
    );
    assert.equal(
      dueRestoring,
      undefined,
      "purge never deletes a restoring event's bytes",
    );
    assert.equal(
      await storageObjectListed(admin, "media-public", restorePath),
      true,
      "restoring event bytes remain after purge listing skips them",
    );

    // Expire the restore lease so reconcile can reclaim and complete.
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .update({
            storage_lease_until: new Date(Date.now() - 1000).toISOString(),
          })
          .eq("id", restoring!.eventId)
      ).error,
      null,
    );

    const resumed = await reconcilePendingReinstatements(admin, { limit: 50 });
    assert.ok(
      resumed.completed.includes(restoring!.eventId),
      "failure after a successful move is resumed by reconcile",
    );
    assert.equal(
      (
        await admin
          .from("media_assets")
          .select("moderation_status")
          .eq("id", restoreId)
          .single()
      ).data?.moderation_status,
      "approved",
    );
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

    // Live (approved) legacy: media_assets still references original — must skip.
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

    // Terminal removed asset referencing original key (HERO-15 case) — eligible after expiry.
    const removedId = randomUUID();
    const removedOriginal = `${photo.userId}/2026/${removedId}-legacy-removed.jpg`;
    const removedBytes = Buffer.from("hero19-legacy-removed-bytes");
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(removedOriginal, removedBytes, {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: removedId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-public",
          storage_path: removedOriginal,
          visibility: "public",
          moderation_status: "removed",
          status: "ready",
          capture_local_date: "2026-08-06",
          declared_byte_size: removedBytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );
    const removedRevoked = await admin.rpc(
      "seed_legacy_revoked_metadata_fixture",
      {
        p_bucket: "media-public",
        p_original_name: removedOriginal,
        p_age_days: 40,
      },
    );
    assert.equal(removedRevoked.error, null, removedRevoked.error?.message);

    // Unexpired legacy item is preserved.
    const freshOriginal = `${photo.userId}/2026/${randomUUID()}-legacy-fresh.jpg`;
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(freshOriginal, Buffer.from("fresh"), {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    const freshRevoked = await admin.rpc("seed_legacy_revoked_metadata_fixture", {
      p_bucket: "media-public",
      p_original_name: freshOriginal,
      p_age_days: 1,
    });
    assert.equal(freshRevoked.error, null, freshRevoked.error?.message);

    // Simulated delete failure after realignment, then a fresh run completes it.
    const failOriginal = `${photo.userId}/2026/${randomUUID()}-legacy-fail.jpg`;
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(failOriginal, Buffer.from("fail-retry"), {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    const failRevoked = await admin.rpc("seed_legacy_revoked_metadata_fixture", {
      p_bucket: "media-public",
      p_original_name: failOriginal,
      p_age_days: 40,
    });
    assert.equal(failRevoked.error, null, failRevoked.error?.message);

    const failedRun = await reconcileLegacyRevokedMetadata(admin, {
      limit: 100,
      fault: { point: "after_move", error: "simulated legacy delete failure" },
    });
    // Fault fires after realignment, before Storage delete — durable row stays pending.
    assert.ok(
      failedRun.failures.length >= 1,
      "simulated delete failure after realignment",
    );

    const result = await reconcileLegacyRevokedMetadata(admin, { limit: 100 });
    assert.ok(
      result.purged.includes(orphanOriginal) ||
        failedRun.purged.includes(orphanOriginal) ||
        (await storageObjectDownloadFails(admin, "media-public", orphanOriginal)),
      "legacy .revoked-* reconciliation must purge orphan original",
    );
    assert.ok(
      await storageObjectDownloadFails(admin, "media-public", orphanOriginal),
      "legacy orphan bytes must be gone",
    );
    assert.ok(
      await storageObjectDownloadFails(admin, "media-public", failOriginal),
      "simulated delete failure after realignment, then a fresh run completes it",
    );
    assert.ok(
      await storageObjectDownloadFails(admin, "media-public", removedOriginal),
      "legacy removed asset referencing its original key gets cleaned after expiry",
    );
    assert.ok(
      result.skipped.some(
        (row) =>
          row.original_name === liveOriginal &&
          row.skip_reason === "live_media_assets_references_original",
      ) ||
        failedRun.skipped.some(
          (row) =>
            row.original_name === liveOriginal &&
            row.skip_reason === "live_media_assets_references_original",
        ),
      "a live (approved) asset's key is never touched",
    );
    // The legacy SQL rename means the Storage API can't address the live
    // original by name (that's the HERO-15 bug), so prove it was untouched:
    // its .revoked-* metadata row still exists and no cleanup row was created.
    const liveRevokedName = String(liveRevoked.data);
    const liveMetaListed = await qListed(admin, "media-public", liveRevokedName);
    const liveCleanup = await admin
      .from("legacy_revoked_object_cleanups")
      .select("id")
      .eq("bucket", "media-public")
      .eq("revoked_name", liveRevokedName);
    assert.equal(
      liveMetaListed && liveCleanup.error === null && (liveCleanup.data?.length ?? 0) === 0,
      true,
      "live approved legacy original bytes remain (metadata untouched, never queued)",
    );
    // Fresh/unexpired: either still listed under revoked name or skipped.
    const freshStillThere =
      (await qListed(admin, "media-public", String(freshRevoked.data))) ||
      !(await storageObjectDownloadFails(admin, "media-public", freshOriginal));
    assert.ok(
      freshStillThere ||
        result.skipped.some(
          (row) =>
            row.original_name === freshOriginal &&
            row.skip_reason === "retention_window_not_elapsed",
        ) ||
        failedRun.skipped.some(
          (row) =>
            row.original_name === freshOriginal &&
            row.skip_reason === "retention_window_not_elapsed",
        ),
      "an unexpired legacy item is preserved",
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

    const withdrawEvent = await admin
      .from("media_takedown_events")
      .select(
        "quarantine_storage_bucket, quarantine_storage_path, previous_storage_bucket, previous_storage_path",
      )
      .eq("id", eventId)
      .single();
    assert.equal(withdrawEvent.error, null, withdrawEvent.error?.message);
    await completePendingQuarantine(admin, {
      eventId,
      sourceBucket: withdrawEvent.data!.previous_storage_bucket!,
      sourcePath: withdrawEvent.data!.previous_storage_path!,
      quarantineBucket: withdrawEvent.data!.quarantine_storage_bucket,
      quarantinePath: withdrawEvent.data!.quarantine_storage_path,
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

  it("storage leases serialize ops; after_copy reinstate clears quarantine; owner cannot plant at removed keys", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-lease-photo",
      roles: ["photographer"],
    });
    const mod = await createSignedInTestUser({
      label: "hero19-td-lease-mod",
      roles: ["moderator"],
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    // --- after_copy → reconcile to done → reinstate → quarantine key gone ---
    const copyId = randomUUID();
    const copyPath = `${photo.userId}/2026/${copyId}-after-copy-reinstate.jpg`;
    const reviewedBytes = Buffer.from("hero19-reviewed-bytes-v1");
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(copyPath, reviewedBytes, {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: copyId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-public",
          storage_path: copyPath,
          visibility: "public",
          moderation_status: "approved",
          status: "ready",
          capture_local_date: "2026-08-10",
          declared_byte_size: reviewedBytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );
    const tdCopy = await mod.client.rpc("take_down_media_asset", {
      p_media_id: copyId,
      p_reason: "after_copy reinstate",
    });
    assert.equal(tdCopy.error, null, tdCopy.error?.message);
    const copyEventId = (tdCopy.data as { event_id: string }).event_id;
    const copyEvent = await admin
      .from("media_takedown_events")
      .select(
        "previous_storage_bucket, previous_storage_path, quarantine_storage_bucket, quarantine_storage_path",
      )
      .eq("id", copyEventId)
      .single();
    assert.equal(copyEvent.error, null, copyEvent.error?.message);

    await assert.rejects(
      () =>
        completePendingQuarantine(
          admin,
          {
            eventId: copyEventId,
            sourceBucket: copyEvent.data!.previous_storage_bucket!,
            sourcePath: copyEvent.data!.previous_storage_path!,
            quarantineBucket: copyEvent.data!.quarantine_storage_bucket,
            quarantinePath: copyEvent.data!.quarantine_storage_path,
          },
          { fault: { point: "after_copy" } },
        ),
      /injected fault/,
    );
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .update({
            storage_lease_until: new Date(Date.now() - 1000).toISOString(),
          })
          .eq("id", copyEventId)
      ).error,
      null,
    );
    const qDone = await reconcilePendingQuarantines(admin, { limit: 50 });
    assert.ok(
      qDone.completed.includes(copyEventId),
      "reconcile completes pending quarantine after after_copy",
    );

    // Plant different bytes at the original key (service) — restore must overwrite.
    const plantedBytes = Buffer.from("hero19-planted-hijack-bytes-XXXX");
    assert.equal(
      (
        await admin.storage.from("media-public").upload(copyPath, plantedBytes, {
          contentType: "image/jpeg",
          upsert: true,
        })
      ).error,
      null,
    );

    const beganCopy = await mod.client.rpc("begin_media_reinstatement", {
      p_media_id: copyId,
      p_notes: "after_copy restore",
    });
    assert.equal(beganCopy.error, null, beganCopy.error?.message);
    const restoringCopy = await loadActiveRetentionEvent(admin, copyId);
    assert.ok(restoringCopy);
    await completeRestoringReinstatement(admin, restoringCopy!);
    assert.equal(
      await qListed(
        admin,
        copyEvent.data!.quarantine_storage_bucket!,
        copyEvent.data!.quarantine_storage_path!,
      ),
      false,
      "after_copy reinstate must leave the quarantine key absent",
    );
    const restoredDl = await admin.storage.from("media-public").download(copyPath);
    assert.equal(restoredDl.error, null, restoredDl.error?.message);
    const restoredText = Buffer.from(await restoredDl.data!.arrayBuffer()).toString(
      "utf8",
    );
    assert.equal(
      restoredText,
      reviewedBytes.toString("utf8"),
      "planted destination object is overwritten by the reviewed quarantine bytes on reinstatement",
    );

    // --- quarantine in flight blocks begin + purge; stale lease reclaimable ---
    const leaseId = randomUUID();
    const leasePath = `${photo.userId}/2026/${leaseId}-lease.jpg`;
    const leaseBytes = Buffer.from("hero19-lease-bytes");
    assert.equal(
      (
        await admin.storage
          .from("media-private")
          .upload(leasePath, leaseBytes, {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: leaseId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-private",
          storage_path: leasePath,
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
          capture_local_date: "2026-08-10",
          declared_byte_size: leaseBytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );
    const tdLease = await mod.client.rpc("take_down_media_asset", {
      p_media_id: leaseId,
      p_reason: "lease serialize",
    });
    assert.equal(tdLease.error, null, tdLease.error?.message);
    const leaseEventId = (tdLease.data as { event_id: string }).event_id;

    const qClaim = await admin.rpc("claim_media_storage_op", {
      p_event_id: leaseEventId,
      p_op: "quarantine",
      p_ttl_seconds: 300,
    });
    assert.equal(qClaim.error, null, qClaim.error?.message);

    const beginWhileQ = await mod.client.rpc("begin_media_reinstatement", {
      p_media_id: leaseId,
      p_notes: "blocked",
    });
    assert.ok(
      beginWhileQ.error,
      "quarantine in flight blocks begin_media_reinstatement",
    );

    await expireActiveTakedown(admin, leaseId);
    const dueWhileQ = (await listRevokedMediaDueForPurge(admin, 50)).find(
      (row) => row.event_id === leaseEventId,
    );
    assert.equal(
      dueWhileQ,
      undefined,
      "quarantine in flight blocks purge listing",
    );

    // Stale (expired) lease can be reclaimed.
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .update({
            storage_lease_until: new Date(Date.now() - 1000).toISOString(),
          })
          .eq("id", leaseEventId)
      ).error,
      null,
    );
    const reclaim = await admin.rpc("claim_media_storage_op", {
      p_event_id: leaseEventId,
      p_op: "quarantine",
      p_ttl_seconds: 60,
    });
    assert.equal(reclaim.error, null, reclaim.error?.message);
    assert.ok(reclaim.data, "stale (expired) lease can be reclaimed");

    // Finish quarantine under the reclaimed lease path via helpers (expire first).
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .update({
            storage_op: null,
            storage_lease_token: null,
            storage_lease_until: null,
            taken_down_at: new Date(Date.now() - 86400000).toISOString(),
            reinstate_deadline_at: new Date(
              Date.now() + 20 * 86400000,
            ).toISOString(),
          })
          .eq("id", leaseEventId)
      ).error,
      null,
    );
    const leaseEvent = await admin
      .from("media_takedown_events")
      .select(
        "previous_storage_bucket, previous_storage_path, quarantine_storage_bucket, quarantine_storage_path",
      )
      .eq("id", leaseEventId)
      .single();
    await completePendingQuarantine(admin, {
      eventId: leaseEventId,
      sourceBucket: leaseEvent.data!.previous_storage_bucket!,
      sourcePath: leaseEvent.data!.previous_storage_path!,
      quarantineBucket: leaseEvent.data!.quarantine_storage_bucket,
      quarantinePath: leaseEvent.data!.quarantine_storage_path,
    });

    // Owner upload at removed original key must be denied.
    const ownerUpload = await photo.client.storage
      .from("media-private")
      .upload(leasePath, Buffer.from("owner-plant"), {
        contentType: "image/jpeg",
        upsert: true,
      });
    assert.ok(
      ownerUpload.error,
      "owner upload attempt after takedown is denied",
    );

    // Purge holding lease blocks reinstatement (window expired for purge claim).
    await expireActiveTakedown(admin, leaseId);
    const purgeClaim = await admin.rpc("claim_media_storage_op", {
      p_event_id: leaseEventId,
      p_op: "purge",
      p_ttl_seconds: 300,
    });
    assert.equal(purgeClaim.error, null, purgeClaim.error?.message);
    const beginWhilePurge = await mod.client.rpc("begin_media_reinstatement", {
      p_media_id: leaseId,
      p_notes: "blocked by purge",
    });
    assert.ok(
      beginWhilePurge.error,
      "purge holding the lease blocks reinstatement",
    );

    // abandon_stale_media_reinstatement unlocks purge after stuck restoring.
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .update({
            storage_op: null,
            storage_lease_token: null,
            storage_lease_until: null,
            reinstate_status: "restoring",
            reinstate_started_by: mod.userId,
            reinstate_started_at: new Date(
              Date.now() - 25 * 3600 * 1000,
            ).toISOString(),
          })
          .eq("id", leaseEventId)
      ).error,
      null,
    );
    const abandoned = await admin.rpc("abandon_stale_media_reinstatement", {
      p_event_id: leaseEventId,
    });
    assert.equal(abandoned.error, null, abandoned.error?.message);
    assert.equal(
      abandoned.data,
      true,
      "abandon_stale_media_reinstatement reports abandoned",
    );
    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .select("reinstate_status")
          .eq("id", leaseEventId)
          .single()
      ).data?.reinstate_status,
      "idle",
    );

    // Legacy already-gone: realign false + both absent → complete.
    const goneOriginal = `${photo.userId}/2026/${randomUUID()}-legacy-gone.jpg`;
    const goneBytes = Buffer.from("hero19-legacy-gone");
    assert.equal(
      (
        await admin.storage
          .from("media-private")
          .upload(goneOriginal, goneBytes, {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    const goneRevoked = await admin.rpc("seed_legacy_revoked_metadata_fixture", {
      p_bucket: "media-private",
      p_original_name: goneOriginal,
      p_age_days: 40,
    });
    assert.equal(goneRevoked.error, null, goneRevoked.error?.message);
    await reconcileLegacyRevokedMetadata(admin, { limit: 20, dryRun: true });
    const cleanupRow = await admin
      .from("legacy_revoked_object_cleanups")
      .select("id, revoked_name")
      .eq("original_name", goneOriginal)
      .maybeSingle();
    assert.ok(cleanupRow.data?.id);
    await admin.storage
      .from("media-private")
      .remove([goneOriginal, cleanupRow.data!.revoked_name]);
    assert.equal(
      (
        await admin
          .from("legacy_revoked_object_cleanups")
          .update({ eligible_at: new Date(Date.now() - 1000).toISOString() })
          .eq("id", cleanupRow.data!.id)
      ).error,
      null,
    );
    const goneResult = await reconcileLegacyRevokedMetadata(admin, {
      limit: 50,
    });
    assert.ok(
      goneResult.purged.includes(goneOriginal),
      "legacy already-gone (realign false, both absent) completes after confirm absence",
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

    await takeDownAndQuarantine(mod.client, admin, publicId, "http public");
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

    await beginAndCompleteReinstate(mod.client, admin, publicId, "http restore");
    await beginAndCompleteReinstate(
      mod.client,
      admin,
      privateId,
      "http restore private",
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
