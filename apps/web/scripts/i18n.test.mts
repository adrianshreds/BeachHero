import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDate } from "../src/lib/beaches.ts";
import { isLocale, parseLocale } from "../src/lib/i18n/locale.ts";
import { formatDuration, formatList, messages, messageForCode, plural, translations } from "../src/lib/i18n/messages.ts";
import { mediaUrlError } from "../src/lib/media/errors.ts";

test("only an exact supported locale overrides default English", () => {
  for (const value of [undefined, null, "", "es", "es-cr", "en-US", "fr", ["es-CR"], { locale: "es-CR" }]) {
    assert.equal(isLocale(value), false);
    assert.equal(parseLocale(value), "en");
  }
  assert.equal(parseLocale("en"), "en");
  assert.equal(parseLocale("es-CR"), "es-CR");
});

test("every message has two nonempty translations with the same parameters", () => {
  for (const [key, [en, es]] of Object.entries(messages)) {
    const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    assert.ok(en.trim() && es.trim(), key);
    assert.deepEqual(parameters(en), parameters(es), key);
  }
});

test("capture dates, lists, durations and plurals follow the selected locale", () => {
  assert.equal(formatDate("2024-07-13", "en"), "Sat, Jul 13, 2024");
  assert.match(formatDate("2024-07-13", "es-CR"), /^sáb.*13.*jul.*2024$/i);
  assert.equal(formatList("en", ["Pavones", "Uvita"]), "Pavones and Uvita");
  assert.equal(formatList("es-CR", ["Pavones", "Uvita"]), "Pavones y Uvita");
  assert.deepEqual([0, 1, 2].map((n) => plural("en", n, "resultOne", "resultOther")), ["0 results", "1 result", "2 results"]);
  assert.deepEqual([0, 1, 2].map((n) => plural("es-CR", n, "shakaOne", "shakaOther")), ["0 Shakas", "1 Shaka", "2 Shakas"]);
  assert.deepEqual([0, 1, 2, 60, 90, 120].map((n) => formatDuration("es-CR", n)), [
    "0 minutos", "1 minuto", "2 minutos", "1 hora", "90 minutos", "2 horas",
  ]);
  assert.deepEqual([0, 1, 2, 60, 90, 120].map((n) => formatDuration("en", n)), [
    "0 minutes", "1 minute", "2 minutes", "1 hour", "90 minutes", "2 hours",
  ]);
});

test("only known URL error codes can select owned messages", () => {
  const en = translations("en");
  const es = translations("es-CR");
  for (const value of ["uploading", "ignored message", "constructor", "__proto__", ["deleteRetry"]]) {
    assert.equal(mediaUrlError(en, value), en("reloadTry"));
    assert.equal(mediaUrlError(es, value), es("reloadTry"));
    assert.equal(messageForCode({ sent: 1 }, value), undefined);
  }
  assert.equal(messageForCode({ sent: 1 }, "sent"), 1);
  assert.equal(mediaUrlError(es, "deleteRetry"), es("deleteRetry"));
  assert.equal(mediaUrlError(en, "clipTooLong"), "Clips must be 20 seconds or shorter.");
});
