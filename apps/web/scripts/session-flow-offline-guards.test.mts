import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

type Props = Record<string, unknown>;
type Kind = "confirm" | "review";
function harness(snapshotMarkup = false) {
  const navigator = { onLine: true as unknown };
  const elements: Array<{ type: string; props: Props }> = [];
  const registrations: unknown[] = [];
  const dispatchers: unknown[] = [];
  const forbidden = () => { throw new Error("Unexpected server/router side effect"); };
  const actions = { confirmSurfSessionAction: forbidden, reviewSurfSessionEligibilityAction: () => forbidden() };
  const cache = new Map<string, Record<string, unknown>>();
  const jsx = (factory: typeof runtime.jsx) => (type: React.ElementType, props: Props, key?: string) => {
    if (typeof type === "string") elements.push({ type, props });
    return factory(type, props, key);
  };
  function load(path: string): Record<string, unknown> {
    if (cache.has(path)) return cache.get(path)!;
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const exports = {};
    cache.set(path, exports);
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    vm.runInNewContext(compiled, { exports, navigator, window: new EventTarget(), require(name: string) {
      if (name === "react/jsx-runtime") return { ...runtime, jsx: jsx(runtime.jsx), jsxs: jsx(runtime.jsxs) };
      if (name === "react") return { ...React,
        useSyncExternalStore: (...args: Parameters<typeof React.useSyncExternalStore>) => React.useSyncExternalStore(args[0], args[1], snapshotMarkup ? args[1] : args[2]),
        useActionState: (...args: Parameters<typeof React.useActionState>) => {
          registrations.push(args[0]); const result = React.useActionState(...args); dispatchers.push(result[1]); return result;
        },
      };
      if (name === "next/navigation") return { useRouter: () => ({ push: forbidden, refresh: forbidden }) };
      if (name === "@/app/actions/sessions" || name === "@/app/actions/moderation-sessions") return actions;
      if (name.startsWith("@/components/") || name === "@/lib/sessions/status") return load(`../src/${name.slice(2)}.${name.endsWith("offline-notice") ? "tsx" : "ts"}`);
      throw new Error(`Unexpected dependency: ${name}`);
    } });
    return exports;
  }
  function render(kind: Kind, confirmation = "yes") {
    elements.length = 0; registrations.length = 0; dispatchers.length = 0;
    const path = kind === "confirm" ? "session-confirm-form" : "mod-session-review-form";
    const name = kind === "confirm" ? "SessionConfirmForm" : "ModSessionReviewForm";
    const Component = load(`../src/components/sessions/${path}.tsx`)[name] as React.ComponentType<Props>;
    const html = renderToStaticMarkup(React.createElement(Component, {
      sessionId: "synthetic-session", beachId: "synthetic-beach", localSurfDate: "2020-01-01",
      beachTimezone: "UTC", startLocal: "07:00", endLocal: "09:00", notes: "Synthetic notes",
      durationAnomaly: true, confirmation,
    }));
    return { html, form: elements.find(e => e.type === "form")!.props };
  }
  return { render, elements, registrations, dispatchers, actions, load, setOnline(value: unknown) { navigator.onLine = value; } };
}

test("shared helper uses exact current hint without replay or side effects", () => {
  const h = harness();
  const helper = h.load("../src/components/offline-notice.tsx").preventOfflineSubmit as (event: Event) => void;
  for (const hint of [false, true, undefined, null, "false", 0]) {
    h.setOnline(hint);
    const event = new Event("submit", { cancelable: true }); helper(event);
    assert.equal(event.defaultPrevented, hint === false);
  }
});

for (const kind of ["confirm", "review"] as const) test(`${kind}: original actions, dispatchers, hidden context and all intent values retained`, () => {
  const h = harness(); const { form } = h.render(kind);
  assert.equal(h.registrations[0], kind === "confirm" ? h.actions.confirmSurfSessionAction : h.actions.reviewSurfSessionEligibilityAction);
  assert.equal(form.action, h.dispatchers[0]);
  assert.equal(form.onSubmit, h.load("../src/components/offline-notice.tsx").preventOfflineSubmit);
  const hidden = h.elements.filter(e => e.type === "input" && e.props.type === "hidden").map(e => [e.props.name, e.props.value]);
  assert.deepEqual(hidden, kind === "confirm"
    ? [["session_id", "synthetic-session"], ["beach_id", "synthetic-beach"], ["local_surf_date", "2020-01-01"]]
    : [["session_id", "synthetic-session"], ["local_surf_date", "2020-01-01"], ["beach_timezone", "UTC"]]);
  const buttons = h.elements.filter(e => e.type === "button");
  assert.deepEqual(buttons.map(e => e.props.value), kind === "confirm" ? ["yes", "no", "skipped"] : ["eligible", "rejected", "corrected", "needs_review"]);
  assert.ok(buttons.every(e => e.props.name === (kind === "confirm" ? "response" : "decision")));
  assert.equal(form["aria-describedby"], undefined, "SSR unknown has no offline association");
  const guard = form.onSubmit as (event: Event) => void;
  h.setOnline(false); const blocked = new Event("submit", { cancelable: true }); guard(blocked);
  h.setOnline(true); assert.equal(blocked.defaultPrevented, true);
  const fresh = new Event("submit", { cancelable: true }); guard(fresh); assert.equal(fresh.defaultPrevented, false);
});

test("TEST-only reconnect snapshot never enables approval without surfer confirmation", () => {
  const h = harness(true); h.setOnline(false); h.render("review", "no");
  assert.ok(h.elements.filter(e => e.type === "button").every(e => e.props.disabled));
  h.setOnline(true); h.render("review", "no");
  const buttons = h.elements.filter(e => e.type === "button");
  assert.equal(buttons[0].props.disabled, true);
  assert.ok(buttons.slice(1).every(e => e.props.disabled === false));
});

for (const kind of ["confirm", "review"] as const) test(`${kind}: TEST-only offline snapshot markup disables all decisions, keeps fields editable and associates exact reason`, () => {
  const h = harness(true); h.setOnline(false);
  const { form, html } = h.render(kind);
  const buttons = h.elements.filter(e => e.type === "button");
  assert.equal(buttons.length, kind === "confirm" ? 3 : 4);
  assert.ok(buttons.every(e => e.props.disabled === true), "every response/decision is a mutation, including skip");
  const fields = h.elements.filter(e => ["input", "textarea"].includes(e.type) && e.props.type !== "hidden");
  assert.equal(fields.length, 3); assert.ok(fields.every(e => !e.props.disabled));
  const id = form["aria-describedby"];
  assert.equal(typeof id, "string");
  const reason = h.elements.find(e => e.type === "p" && e.props.id === id);
  assert.equal(reason?.props.hidden, false);
  assert.ok(buttons.every(e => e.props["aria-describedby"] === id));
  const text = html.match(/<p id="[^"]+"[^>]*>(.*?)<\/p>/s)?.[1];
  assert.equal(text, "Your device appears offline. Check your connection before submitting.");
  assert.ok(!html.includes('role="alert"')); assert.ok(!html.includes("aria-live"));
});

test("actual review submit handler blocks current offline hint after stale online render", () => {
  const h = harness(); const { form } = h.render("review");
  h.setOnline(false);
  assert.equal(typeof form.onSubmit, "function", "review needs a synchronous submit guard");
  const event = new Event("submit", { cancelable: true });
  (form.onSubmit as (e: Event) => void)(event);
  assert.equal(event.defaultPrevented, true);
});

test("actual confirmation submit handler blocks current offline hint after stale online render", () => {
  const h = harness(); const { form } = h.render("confirm");
  h.setOnline(false);
  assert.equal(typeof form.onSubmit, "function", "confirmation needs a synchronous submit guard");
  const event = new Event("submit", { cancelable: true });
  (form.onSubmit as (e: Event) => void)(event);
  assert.equal(event.defaultPrevented, true);
});
