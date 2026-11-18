import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// Every visible form field on the sign-in and onboarding pages has an accessible name:
// an id matched by a htmlFor in the same file, or an aria-label.

const appRoot = resolve(import.meta.dirname, "..", "src", "app");

const PAGES = [
  "sign-in/page.tsx",
  "sign-in/verify/page.tsx",
  "onboarding/role/page.tsx",
  "onboarding/find-footage/page.tsx",
  "onboarding/find-footage/beach/page.tsx",
  "onboarding/find-footage/when/page.tsx",
  "onboarding/find-footage/confirm/page.tsx",
  "onboarding/find-footage/results/page.tsx",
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

for (const page of PAGES) {
  test(`${page}: every visible field has a label`, () => {
    const source = readFileSync(resolve(appRoot, page), "utf8");
    for (const tag of fieldTags(source)) {
      if (/\btype="hidden"/.test(tag)) continue;
      if (/\baria-label=/.test(tag)) continue;
      const id = tag.match(/\bid="([^"]+)"/)?.[1];
      assert.ok(id, `${page}: field has no id or aria-label:\n${tag}`);
      assert.ok(source.includes(`htmlFor="${id}"`), `${page}: no <label htmlFor="${id}">`);
      assert.equal(source.split(`id="${id}"`).length - 1, 1, `${page}: id "${id}" is unique in the file`);
    }
  });
}

test("the scanner sees the known fields", () => {
  const when = readFileSync(resolve(appRoot, "onboarding/find-footage/when/page.tsx"), "utf8");
  assert.equal(fieldTags(when).filter((tag) => !/type="hidden"/.test(tag)).length, 3);
  const confirm = readFileSync(resolve(appRoot, "onboarding/find-footage/confirm/page.tsx"), "utf8");
  assert.equal(fieldTags(confirm).filter((tag) => /type="checkbox"/.test(tag)).length, 2);
});
