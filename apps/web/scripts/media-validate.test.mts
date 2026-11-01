import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MEDIA_MAX_BYTES,
  assertOwnedStoragePath,
  buildPrivateMediaPath,
  storageObjectMatchesReservation,
  validateMediaFile,
} from "../src/lib/media/upload-rules.ts";


describe("media file validation", () => {
  it("accepts allowed photo and video types under the size cap", () => {
    assert.equal(
      validateMediaFile({ mimeType: "image/jpeg", sizeBytes: 1024 }).ok,
      true,
    );
    assert.equal(
      validateMediaFile({ mimeType: "video/mp4", sizeBytes: 1024 }).ok,
      true,
    );
  });

  it("rejects disallowed types and oversize files", () => {
    assert.equal(
      validateMediaFile({ mimeType: "application/pdf", sizeBytes: 1024 }).ok,
      false,
    );
    assert.equal(
      validateMediaFile({
        mimeType: "image/png",
        sizeBytes: MEDIA_MAX_BYTES + 1,
      }).ok,
      false,
    );
    assert.equal(
      validateMediaFile({ mimeType: "image/png", sizeBytes: 0 }).ok,
      false,
    );
  });
});

describe("private storage paths", () => {
  it("uses owner/year/uuid.ext and enforces ownership prefix", () => {
    const photographerId = "11111111-1111-1111-1111-111111111111";
    const mediaId = "22222222-2222-2222-2222-222222222222";
    const path = buildPrivateMediaPath({
      photographerId,
      mediaId,
      mime: "image/webp",
      uploadedAt: new Date("2026-06-15T12:00:00Z"),
    });
    assert.equal(path, `${photographerId}/2026/${mediaId}.webp`);
    assert.equal(assertOwnedStoragePath(photographerId, path), true);
    assert.equal(
      assertOwnedStoragePath(
        photographerId,
        "33333333-3333-3333-3333-333333333333/2026/x.jpg",
      ),
      false,
    );
  });
});

describe("storage finalize reservation matching", () => {
  it("rejects missing objects and size/type mismatches", () => {
    const reservation = {
      declaredByteSize: 1024,
      declaredContentType: "image/jpeg",
    };
    assert.equal(
      storageObjectMatchesReservation(null, reservation).ok,
      false,
    );
    assert.equal(
      storageObjectMatchesReservation(
        { size: 512, contentType: "image/jpeg" },
        reservation,
      ).ok,
      false,
    );
    assert.equal(
      storageObjectMatchesReservation(
        { size: 1024, contentType: "image/png" },
        reservation,
      ).ok,
      false,
    );
  });

  it("accepts an exact Storage size and MIME match", () => {
    const matched = storageObjectMatchesReservation(
      { size: 2048, contentType: "video/mp4" },
      { declaredByteSize: 2048, declaredContentType: "video/mp4" },
    );
    assert.equal(matched.ok, true);
  });
});
