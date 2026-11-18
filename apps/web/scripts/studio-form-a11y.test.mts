import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// HERO-63 (same checks as HERO-62 form-a11y): studio drop forms name every field, link field errors, announce form-level
// success (role="status") and failure (role="alert"), and mark aria-busy while pending.

const componentsRoot = resolve(import.meta.dirname, "..", "src", "components");

const FILES = [
  "studio/create-drop-form.tsx",
  "studio/edit-drop-form.tsx",
  "studio/drop-referral-share.tsx",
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

/** Value of `name="x"` or `name={expr}` (expression text without braces). */
function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\b${name}=(?:"([^"]+)"|\\{([^}]+)\\})`));
  return m ? (m[1] ?? m[2]) : undefined;
}

for (const file of FILES) {
  const source = readFileSync(resolve(componentsRoot, file), "utf8");

  test(`${file}: every visible field has id + htmlFor or aria-label`, () => {
    for (const tag of fieldTags(source)) {
      if (/\btype="hidden"/.test(tag) || /\baria-label=/.test(tag)) continue;
      const id = attr(tag, "id");
      assert.ok(id, `field without id or aria-label:\n${tag}`);
      assert.ok(
        source.includes(`htmlFor="${id}"`) || source.includes(`htmlFor={${id}}`),
        `no label htmlFor ${id} in ${file}`,
      );
    }
  });

  test(`${file}: aria-invalid fields point at their error text`, () => {
    for (const tag of fieldTags(source)) {
      if (!/\baria-invalid=/.test(tag)) continue;
      assert.match(tag, /\baria-describedby=/, `aria-invalid without aria-describedby:\n${tag}`);
    }
  });

  test(`${file}: has a status or alert region and a busy form`, () => {
    assert.match(source, /role=(?:"(?:alert|status)"|\{[^}]*"(?:alert|status)"[^}]*\})/);
    assert.match(source, /<form\b[^>]*?aria-busy=/, "form sets aria-busy while submitting");
  });
}

test("form-level messages split success (status) from failure (alert)", () => {
  for (const file of FILES) {
    const source = readFileSync(resolve(componentsRoot, file), "utf8");
    assert.match(source, /role=\{[\w.?]+ \? "status" : "alert"\}/, `${file} announces failures politely only`);
    assert.doesNotMatch(source, /role="status"\n\s*className=\{`text-sm \$\{\w+\.ok/, `${file} still uses status for failures`);
  }
});

test("copy-link success is announced through an always-mounted status region", () => {
  const source = readFileSync(resolve(componentsRoot, "studio/drop-referral-share.tsx"), "utf8");
  assert.match(source, /<p role="status" className="sr-only">\s*\{copied \? "Link copied" : ""\}/);
});
