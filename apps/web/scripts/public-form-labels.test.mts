import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// HERO-61: the public beach search and beach date filter stay labelled and keyboard
// operable: native GET forms with a submit button (Enter submits from the input),
// native <select>/<input> (Tab + arrow keys), nothing removed from the tab order.

const appRoot = resolve(import.meta.dirname, "..", "src", "app");

const PAGES: Array<{ page: string; fields: string[] }> = [
  { page: "beaches/page.tsx", fields: ["search-beach", "search-capture-date"] },
  { page: "beaches/[slug]/page.tsx", fields: ["capture-date"] },
];

/** Opening JSX tags for input/select/textarea, scanning past `>` inside `{…}` expressions. */
function fieldTags(source: string): string[] {
  const tags: string[] = [];
  const opener = /<(input|select|textarea)\b/g;
  for (let match = opener.exec(source); match; match = opener.exec(source)) {
    let depth = 0;
    let end = match.index;
    for (; end < source.length; end++) {
      const ch = source[end];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0) break;
    }
    tags.push(source.slice(match.index, end + 1));
  }
  return tags;
}

for (const { page, fields } of PAGES) {
  const source = readFileSync(resolve(appRoot, page), "utf8");

  test(`${page}: every visible field has a label`, () => {
    const visible = fieldTags(source).filter((tag) => !/\btype="hidden"/.test(tag));
    assert.deepEqual(
      visible.map((tag) => tag.match(/\bid="([^"]+)"/)?.[1] ?? "(no id)"),
      fields,
    );
    for (const id of fields) {
      assert.ok(source.includes(`htmlFor="${id}"`), `<label htmlFor="${id}">`);
      assert.equal(source.split(`id="${id}"`).length - 1, 1, `id "${id}" is unique`);
    }
  });

  test(`${page}: search is a native keyboard-operable GET form`, () => {
    const form = source.slice(source.indexOf("<form"), source.indexOf("</form>"));
    assert.match(form, /method="get"/, "native GET form");
    assert.match(form, /<button type="submit"/, "submit button lets Enter submit from the input");
    assert.doesNotMatch(form, /tabIndex=\{?-1/, "no field removed from the tab order");
    assert.doesNotMatch(form, /onKey(Down|Up|Press)=/, "no key handler intercepts Enter or arrows");
    assert.doesNotMatch(form, /onSubmit=/, "submission is not intercepted");
  });
}
