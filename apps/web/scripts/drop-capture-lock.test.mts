import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSurfDropCaptureLocked } from "../src/lib/media/drop-capture-lock.ts";

describe("isSurfDropCaptureLocked", () => {
  it("stays unlocked for private pending media", () => {
    assert.equal(
      isSurfDropCaptureLocked([
        {
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
        },
      ]),
      false,
    );
  });

  it("locks when any linked media is public (under review or published)", () => {
    assert.equal(
      isSurfDropCaptureLocked([
        {
          visibility: "public",
          moderation_status: "pending",
          status: "ready",
        },
      ]),
      true,
    );
  });

  it("locks when any linked media is moderation-approved", () => {
    assert.equal(
      isSurfDropCaptureLocked([
        {
          visibility: "private",
          moderation_status: "approved",
          status: "ready",
        },
      ]),
      true,
    );
  });

  it("locks the whole drop if one reviewed asset sits among private ones", () => {
    assert.equal(
      isSurfDropCaptureLocked([
        {
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
        },
        {
          visibility: "private",
          moderation_status: "approved",
          status: "ready",
        },
      ]),
      true,
    );
  });
});
