import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkUpload,
  isBeachId,
  isReportReason,
  isUuid,
  mediaTypeInfo,
  normalizeCaption,
  parseCaptureDate,
  safeNextPath,
  storagePathFor,
  MAX_CLIP_BYTES,
  MAX_PHOTO_BYTES,
} from "../src/lib/media/rules.ts";

const today = new Date(Date.UTC(2026, 11, 1, 12));

test("capture date accepts real past dates and today+1", () => {
  assert.equal(parseCaptureDate("2026-11-20", today), "2026-11-20");
  assert.equal(parseCaptureDate("2026-12-02", today), "2026-12-02");
  assert.equal(parseCaptureDate("2000-01-01", today), "2000-01-01");
});

test("capture date refuses future, impossible and malformed dates", () => {
  for (const bad of ["2026-12-03", "2027-01-01", "2026-02-30", "1999-12-31", "2026-1-01", "", "yesterday", null, 20261201]) {
    assert.equal(parseCaptureDate(bad, today), null, String(bad));
  }
});

test("upload types map to kind and extension", () => {
  assert.deepEqual(mediaTypeInfo("image/jpeg"), { kind: "photo", ext: "jpg" });
  assert.deepEqual(mediaTypeInfo("video/quicktime"), { kind: "clip", ext: "mov" });
  assert.equal(mediaTypeInfo("image/gif"), null);
  assert.equal(mediaTypeInfo("constructor"), null);
  assert.equal(mediaTypeInfo("__proto__"), null);
});

test("upload size limits", () => {
  assert.equal(checkUpload({ type: "video/mp4", size: MAX_CLIP_BYTES }).ok, true);
  assert.equal(MAX_CLIP_BYTES, 150_000_000);
  assert.deepEqual(checkUpload({ type: "video/mp4", size: MAX_CLIP_BYTES + 1 }),
    { ok: false, message: "uploadClipSize" });
  assert.equal(checkUpload({ type: "image/jpeg", size: MAX_PHOTO_BYTES }).ok, true);
  assert.deepEqual(checkUpload({ type: "image/jpeg", size: MAX_PHOTO_BYTES + 1 }),
    { ok: false, message: "uploadPhotoSize" });
  assert.equal(checkUpload({ type: "image/png", size: 0 }).ok, false);
  assert.equal(checkUpload({ type: "application/pdf", size: 10 }).ok, false);
});

test("storage path binds owner and media id", () => {
  const owner = "11111111-1111-4111-8111-111111111111";
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  assert.equal(storagePathFor(owner, id, "jpg"), `${owner}/${id}.jpg`);
  assert.equal(isUuid(id), true);
  assert.equal(isUuid("../etc/passwd"), false);
  assert.equal(isUuid(`${id}x`), false);
});

test("beach ids, report reasons and captions", () => {
  assert.equal(isBeachId("santa-teresa"), true);
  assert.equal(isBeachId("Santa Teresa"), false);
  assert.equal(isBeachId("a"), false);
  assert.equal(isReportReason("privacy"), true);
  assert.equal(isReportReason("hide"), false);
  assert.equal(normalizeCaption("   "), null);
  assert.equal(normalizeCaption("  hi "), "hi");
  assert.equal(normalizeCaption("x".repeat(400))?.length, 280);
});

test("post-sign-in redirect stays on this site", () => {
  assert.equal(safeNextPath("/media/abc"), "/media/abc");
  for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "/\t/evil.test", "javascript:alert(1)", "/ok\r\nSet-Cookie: x", undefined]) {
    assert.equal(safeNextPath(bad), "/", String(bad));
  }
});
