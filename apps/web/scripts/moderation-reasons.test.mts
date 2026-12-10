import assert from "node:assert/strict";
import { test } from "node:test";
import { translations } from "../src/lib/i18n/messages.ts";
import { displayHiddenReason, hiddenNotice, HIDE_REASON_NOT_SURF, UNHIDE_REASON_DEFAULT, validReason } from "../src/lib/media/moderation-reasons.ts";

const en = translations("en");
const es = translations("es-CR");

test("the stored automated reason displays in the reader's language; any other reason verbatim", () => {
  assert.equal(displayHiddenReason(en, HIDE_REASON_NOT_SURF), "Not surfing related.");
  assert.equal(displayHiddenReason(es, HIDE_REASON_NOT_SURF), "No está relacionada con el surf.");
  assert.equal(displayHiddenReason(es, ` ${HIDE_REASON_NOT_SURF} `), "No está relacionada con el surf.");
  assert.equal(displayHiddenReason(es, "Spam link in caption"), "Spam link in caption");
  const hostile = "<img src=x onerror=alert(1)> {reason}";
  assert.equal(displayHiddenReason(es, hostile), hostile, "kept as text; React escapes it");
});

test("the owner notice and the 24-hour promise, in both languages", () => {
  assert.equal(hiddenNotice(en, HIDE_REASON_NOT_SURF), "This capture is hidden: Not surfing related.");
  assert.equal(hiddenNotice(es, HIDE_REASON_NOT_SURF), "Esta captura está oculta: No está relacionada con el surf.");
  assert.equal(hiddenNotice(en, null), "This capture is hidden.");
  assert.equal(hiddenNotice(es, ""), "Esta captura está oculta.");
  assert.equal(en("hiddenReviewPromise"), "If this was a false flag, it will be reviewed and unhidden within the next 24 hours.");
  assert.equal(es("hiddenReviewPromise"), "Si fue un error, la revisaremos y volverá a ser visible en las próximas 24 horas.");
  assert.equal(en("publishHidden"), "This item is hidden and can't be published.");
  assert.ok(!en("hiddenWithReason", { reason: "x" }).includes("moderator"));
  assert.equal(en("unhideItem", { item: "Photo, Dec 1" }), "Unhide Photo, Dec 1");
  assert.equal(es("unhide"), "Volver a mostrar");
});

test("reasons are 3 to 500 characters after trimming, counted as characters", () => {
  assert.ok(validReason(UNHIDE_REASON_DEFAULT));
  assert.ok(!validReason("  ab  "));
  assert.ok(validReason("abc"));
  assert.ok(validReason("🌊".repeat(500)));
  assert.ok(!validReason("🌊".repeat(501)));
});
