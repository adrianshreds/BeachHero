// Run against a fresh isolated preview with app runtime and fixture operator
// environment. The CLI gets the generated backfill login, not the fixture admin.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { Pool } from "pg";
import sharp from "sharp";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { clipFixture, fixtureMediaTools } from "./lib/clip-duration-media.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";
import { fixtureDatabaseUrl, loopbackOrigin, pinnedFetch } from "./lib/integration-url-policy.mts";
import { measureClip } from "../src/lib/media/clip-duration.ts";

test("operator batch outcomes and read-only, authoritative legacy catalog coverage",
  { timeout: 90_000 }, async (t) => {
    assert.ok(fixtureMediaTools, "Install the isolated media tools");
    const origin = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
    const database = fixtureDatabaseUrl(process.env.SUPABASE_DB_URL ?? "");
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.ok(serviceKey);
    assert.notEqual(database.port, "54322");
    assert.equal(Number(new URL(origin).port) + 1, Number(database.port));
    const sql = createFixtureSql(database.href);
    assert.equal(sql("select count(*) from public.media;", {}), "0", "Use a fresh disposable project");
    const admin = createClient(origin, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(origin) },
    });
    const psql = new Pool({ connectionString: database.href });
    let createdRole = false;
    t.after(async () => {
      try {
        if (createdRole) await psql.query("drop role bh_legacy_backfill");
      } finally {
        await psql.end();
      }
    });
    const password = randomBytes(32).toString("hex");
    await psql.query(`create role bh_legacy_backfill login nobypassrls in role beachhero_legacy_backfill password '${password}'`);
    createdRole = true;
    const operatorDB = new URL(database.href);
    operatorDB.username = "bh_legacy_backfill";
    operatorDB.password = password;
    const appKeys = ["PATH", "APP_ORIGIN", "BEACHHERO_OIDC_ISSUER", "BEACHHERO_TOKEN_BRIDGE_ORIGIN",
      "BEACHHERO_AUTH_DB_URL", "BETTER_AUTH_SECRET", "BEACHHERO_TEST_SMTP_PORT", "BEACHHERO_TOKEN_BRIDGE_KEY",
      "BEACHHERO_READER_CLIENT_ID", "BEACHHERO_READER_CLIENT_SECRET", "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];
    const environment = Object.fromEntries(appKeys.map((key) => [key, process.env[key]]));
    function cli(args: string[], code: number) {
      const run = spawnSync(process.execPath, ["--import", "tsx", "scripts/backfill-public-media.mts", ...args], {
        env: {
          ...(args.includes("--apply") ? environment : { PATH: process.env.PATH }),
          BEACHHERO_BACKFILL_DB_URL: operatorDB.href,
        },
        encoding: "utf8", timeout: 30_000,
      });
      assert.equal(run.status, code, run.stderr.includes("Could not run") ? "Backfill CLI could not start" : "Unexpected backfill exit");
      const lines = run.stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
      return { items: lines.slice(0, -1), summary: lines.at(-1) };
    }

    const account = await admin.auth.admin.createUser({ email: `legacy-backfill-${randomUUID()}@example.test`, email_confirm: true });
    assert.ifError(account.error);
    assert.ok(account.data.user);
    const owner = account.data.user.id;
    t.after(() => deleteAccountAndMedia(admin, owner));
    const directory = await mkdtemp(join(tmpdir(), "beachhero-backfill-fixtures-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const marker = "private-legacy-camera-tag";
    const photo = await sharp({ create: { width: 60, height: 40, channels: 3, background: "blue" } })
      .withExif({ IFD0: { Artist: marker } }).jpeg().toBuffer();
    assert.equal(photo.includes(marker), true);
    const clip = await readFile(clipFixture(directory, { ext: "mp4", name: "prior-length-policy", seconds: 20.4 }));
    assert.deepEqual(await measureClip(clip, "video/mp4"), { ok: false, reason: "too_long" });
    const photoId = "75000000-0000-4000-8000-000000000001";
    const clipId = "75000000-0000-4000-8000-000000000002";
    const corruptId = "75000000-0000-4000-8000-000000000003";
    const hiddenId = "75000000-0000-4000-8000-000000000004";
    const deletingId = "75000000-0000-4000-8000-000000000005";
    const draftId = "75000000-0000-4000-8000-000000000006";
    async function original(
      id: string, bytes: Buffer, status: string, options: { deleting?: boolean; ownerId?: string; missing?: boolean } = {},
    ) {
      const { ownerId = owner, deleting = false, missing = false } = options;
      const isClip = id === clipId;
      const path = `${ownerId}/${id}.${isClip ? "mp4" : "jpg"}`;
      const type = isClip ? "video/mp4" : "image/jpeg";
      sql(`insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type,
                                    storage_path, status, published_at, hidden_at, hidden_reason, deleting_at, caption)
           values (:'id', :'owner', 'pavones', '2025-12-04', :'kind', :'type', :'path', :'status',
             case when :'status' <> 'draft' then '2025-12-04T12:00:00Z'::timestamptz end,
             case when :'status' = 'hidden' then now() end,
             case when :'status' = 'hidden' then 'Synthetic hide' end,
             case when :'deleting'::boolean then now() end, 'Legacy fixture');`,
      { id, owner: ownerId, kind: isClip ? "clip" : "photo", type, path, status, deleting: String(deleting) });
      if (!missing) assert.ifError((await admin.storage.from("media").upload(path, bytes, { contentType: type })).error);
      return path;
    }
    const photoPath = await original(photoId, photo, "published");
    const clipPath = await original(clipId, clip, "published");
    const corruptPath = await original(corruptId, Buffer.from("corrupt synthetic photo"), "published");
    await original(hiddenId, photo, "hidden");
    await original(deletingId, photo, "published", { deleting: true });
    await original(draftId, photo, "draft");
    const snapshot = () => sql("select json_agg(to_jsonb(m) order by m.id) from public.media m;", {});
    const before = snapshot();
    assert.equal(sql("select count(*) from beachhero_private.media_renditions;", {}), "0");
    const dry = cli(["--limit", "1"], 0);
    assert.deepEqual(dry.items, [{ mediaId: photoId, status: "queued", reason: "queued" }]);
    assert.equal(dry.summary.nextAfter, photoId);
    assert.equal(sql("select count(*) from beachhero_private.media_renditions;", {}), "0");
    const coverage = (code: 0 | 1) => cli(["--check-coverage"], code);
    assert.deepEqual(coverage(1).summary, {
      mode: "coverage", scope: "published_non_deleting_catalog",
      published: 3, ready: 0, outstanding: 3, queuedOrUnknown: 3, knownUnavailable: 0,
    });
    assert.equal(dry.summary.scope, "batch");
    assert.equal(cli(["--check-coverage", "--after", photoId], 2).summary, undefined);
    assert.equal(snapshot(), before);
    assert.equal(sql("select count(*) from beachhero_private.media_renditions;", {}), "0");

    const lease = await psql.connect();
    try {
      await lease.query("begin");
      await lease.query("select pg_advisory_xact_lock(1112032076, 1)");
      assert.deepEqual(cli(["--apply", "--limit", "1"], 1).items, [
        { mediaId: photoId, status: "failed", reason: "temporary", failureClass: "transient_or_unknown" },
      ]);
    } finally {
      await lease.query("rollback");
      lease.release();
    }

    const first = cli(["--apply", "--limit", "1"], 0);
    assert.deepEqual(first.items, [{ mediaId: photoId, status: "built", reason: "published" }]);
    assert.equal(first.summary.nextAfter, photoId);
    assert.equal(coverage(1).summary.outstanding, 2);
    const next = cli(["--apply", "--after", first.summary.nextAfter], 1);
    assert.deepEqual(next.items, [
      { mediaId: clipId, status: "built", reason: "published" },
      { mediaId: corruptId, status: "failed", reason: "photo_unreadable", failureClass: "deterministic" },
    ]);
    const copies = sql("select json_agg(to_jsonb(r) order by r.media_id) from beachhero_private.media_renditions r where r.revision is not null;", {});
    const rerun = cli(["--apply"], 1);
    assert.deepEqual([rerun.summary.skipped, rerun.summary.failed, rerun.summary.built], [2, 1, 0]);
    assert.equal(sql("select json_agg(to_jsonb(r) order by r.media_id) from beachhero_private.media_renditions r where r.revision is not null;", {}), copies);
    assert.equal(snapshot(), before);
    assert.deepEqual(coverage(1).items, [
      { mediaId: corruptId, kind: "photo", status: "queued_or_unknown", reason: "compatible_original_not_verified" },
    ]);
    for (const [id, path, bytes] of [[photoId, photoPath, photo], [clipId, clipPath, clip]] as const) {
      const source = await admin.storage.from("media").download(path);
      assert.ifError(source.error);
      assert.deepEqual(Buffer.from(await source.data!.arrayBuffer()), bytes);
      const copyPath = sql("select storage_path from public.published_media_rendition(:'id');", { id });
      assert.ok(copyPath && copyPath !== path);
      const copy = await admin.storage.from("media").download(copyPath);
      assert.ifError(copy.error);
      const output = Buffer.from(await copy.data!.arrayBuffer());
      if (id === photoId) {
        assert.equal(output.includes(marker), false);
      } else {
        assert.deepEqual(await measureClip(output, "video/mp4", undefined, true),
          { ok: true, nanoseconds: 20_400_000_000 });
      }
    }

    const inactive = await admin.auth.admin.createUser({
      email: `legacy-inactive-${randomUUID()}@example.test`, email_confirm: true,
    });
    assert.ifError(inactive.error);
    assert.ok(inactive.data.user);
    const inactiveOwner = inactive.data.user.id;
    t.after(() => deleteAccountAndMedia(admin, inactiveOwner));
    const inactiveId = "75000000-0000-4000-8000-000000000007";
    const missingId = "75000000-0000-4000-8000-000000000008";
    await original(inactiveId, photo, "published", { ownerId: inactiveOwner });
    const missingPath = await original(missingId, photo, "published", { missing: true });
    sql("insert into public.account_deletions (user_id) values (:'owner');", { owner: inactiveOwner });
    const skipped = cli(["--after", corruptId], 1);
    assert.deepEqual(skipped.items, [
      { mediaId: missingId, status: "failed", reason: "missing_original", failureClass: "deterministic" },
    ]);
    const remaining = coverage(1);
    assert.deepEqual(remaining.summary, {
      mode: "coverage", scope: "published_non_deleting_catalog",
      published: 5, ready: 2, outstanding: 3, queuedOrUnknown: 1, knownUnavailable: 2,
    });
    assert.deepEqual(remaining.items, [
      { mediaId: corruptId, kind: "photo", status: "queued_or_unknown", reason: "compatible_original_not_verified" },
      { mediaId: inactiveId, kind: "photo", status: "known_unavailable", reason: "inactive_account" },
      { mediaId: missingId, kind: "photo", status: "known_unavailable", reason: "missing_original" },
    ]);

    // Repair only synthetic inputs, then demonstrate a zero-outstanding audit.
    sql("delete from public.account_deletions where user_id = :'owner';", { owner: inactiveOwner });
    assert.ifError((await admin.storage.from("media").update(corruptPath, photo, { contentType: "image/jpeg" })).error);
    assert.ifError((await admin.storage.from("media").upload(missingPath, photo, { contentType: "image/jpeg" })).error);
    assert.equal(cli(["--apply"], 0).summary.built, 3);
    assert.deepEqual(coverage(0).summary, {
      mode: "coverage", scope: "published_non_deleting_catalog",
      published: 5, ready: 5, outstanding: 0, queuedOrUnknown: 0, knownUnavailable: 0,
    });

    // A stale private record cannot be counted as ready after its file goes away.
    const rendPath = sql("select storage_path from public.published_media_rendition(:'id');", { id: photoId });
    assert.ok(rendPath);
    assert.ifError((await admin.storage.from("media").remove([rendPath])).error);
    assert.equal(coverage(1).summary.outstanding, 1);
    assert.equal(cli(["--apply", "--limit", "1"], 0).summary.built, 1);
    assert.equal(coverage(0).summary.outstanding, 0);

    sql(`insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
      select id, :'owner', 'pavones', '2025-12-04', 'photo', 'image/jpeg', :'owner' || '/' || id::text || '.jpg', 'published', now()
      from (select ('76000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid as id
        from generate_series(1, 1002) n) fixtures;`, { owner });
    const acrossPages = coverage(1);
    assert.equal(acrossPages.summary.published, 1007);
    assert.equal(acrossPages.summary.outstanding, 1002);
    assert.equal(new Set(acrossPages.items.map(({ mediaId }) => mediaId)).size, 1002);

  });
