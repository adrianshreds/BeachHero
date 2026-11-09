import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

type Props = Record<string, unknown>;
type ElementRecord = { type: string; props: Props };
function harness(initialOnline: unknown = true, snapshotDrivenMarkup = false) {
  const navigator = { onLine: initialOnline };
  const window = new EventTarget();
  const elements: ElementRecord[] = [];
  const registered: unknown[] = [];
  const dispatchers: unknown[] = [];
  const subscriptions: Array<Parameters<typeof React.useSyncExternalStore>> = [];
  const forbidden = () => { throw new Error("Unexpected server/router side effect"); };
  const actions = { createSurfSessionAction: forbidden, updateSurfSessionAction: () => forbidden(), deleteSurfSessionDraftAction: () => forbidden() };
  const cache = new Map<string, Record<string, unknown>>();
  const jsx = (factory: typeof runtime.jsx) => (type: React.ElementType, props: Props, key?: string) => {
    if (typeof type === "string") elements.push({ type, props });
    return factory(type, props, key);
  };
  function load(path: string): Record<string, unknown> {
    if (cache.has(path)) return cache.get(path)!;
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText;
    const exports = {};
    cache.set(path, exports);
    vm.runInNewContext(compiled, { exports, window, navigator, require(name: string) {
      if (name === "react/jsx-runtime") return { ...runtime, jsx: jsx(runtime.jsx), jsxs: jsx(runtime.jsxs) };
      if (name === "react") return { ...React, useSyncExternalStore: (...args: Parameters<typeof React.useSyncExternalStore>) => {
        subscriptions.push(args);
        // TEST ONLY: snapshot-driven markup is not production SSR/hydration.
        // Retain real hooks; supply the real current snapshot as this test's
        // server snapshot only when explicitly requested by the copy test.
        return React.useSyncExternalStore(args[0], args[1], snapshotDrivenMarkup ? args[1] : args[2]);
      }, useActionState: (...args: Parameters<typeof React.useActionState>) => {
        // Observe real hook registration/return values without replacing its behavior.
        registered.push(args[0]); const result = React.useActionState(...args); dispatchers.push(result[1]); return result;
      } };
      if (name === "next/navigation") return { useRouter: () => ({ push: forbidden, refresh: forbidden }) };
      if (name === "@/app/actions/sessions") return actions;
      if (name === "@/components/offline-notice") return load("../src/components/offline-notice.tsx");
      if (name === "@/components/ui-links") return load("../src/components/ui-links.ts");
      if (name === "@/lib/sessions/status") return load("../src/lib/sessions/status.ts");
      throw new Error(`Unexpected dependency: ${name}`);
    } });
    return exports;
  }
  function render(mode: "create" | "edit" = "edit", editable = true) {
    elements.length = 0; registered.length = 0; dispatchers.length = 0;
    const Component = load("../src/components/sessions/session-form.tsx").SessionForm as React.ComponentType<Props>;
    const html = renderToStaticMarkup(React.createElement(Component, {
      mode, editable, status: "draft", sessionId: mode === "edit" ? "synthetic-session" : undefined,
      beaches: [{ id: "synthetic-beach", name: "Synthetic beach", timezone: "UTC" }],
      defaults: { beachId: "synthetic-beach", localSurfDate: "2020-01-01", startLocal: "07:00", endLocal: "09:00", notes: "Synthetic unsaved notes" },
    }));
    return { html, forms: elements.filter(e => e.type === "form") };
  }
  return { render, elements, registered, dispatchers, subscriptions, actions, load, setOnline(value: unknown) { navigator.onLine = value; } };
}

test("TEST-only offline snapshot markup: editing promise respects locked fields", (t) => {
  const h = harness(false, true);
  const editable = h.render("edit", true);
  const locked = h.render("edit", false);
  // Inspect actual rendered paragraph text, not the TSX source. Normalization
  // collapses existing whitespace only; it must not invent missing spaces.
  const reasonText = (html: string) => (html.match(/<p id="[^"]+"[^>]*>(.*?)<\/p>/s)?.[1] ?? "")
    .replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  const editableText = reasonText(editable.html);
  const lockedText = reasonText(locked.html);
  t.diagnostic(JSON.stringify({ editableText, lockedText }));
  assert.equal(editableText, "Save, submit and delete are unavailable while your device appears offline. You can keep editing these fields. Check your connection before trying again.");
  assert.equal(lockedText, "Save, submit and delete are unavailable while your device appears offline. Check your connection before trying again.");
  assert.ok(editable.html.includes("You can keep editing these fields."));
  assert.ok(!locked.html.includes("You can keep editing these fields."), "locked offline session must not promise editing");
  assert.ok(locked.html.includes("Check your connection before trying again."));
  const reason = h.elements.find(e => e.type === "p" && e.props.id);
  assert.equal(reason?.props.hidden, false);
  assert.equal(locked.forms[0].props["aria-describedby"], reason?.props.id);
  const fields = h.elements.filter(e => ["input", "select", "textarea"].includes(e.type) && e.props.type !== "hidden");
  assert.equal(fields.length, 5);
  assert.ok(fields.every(e => e.props.disabled === true));
  assert.equal(locked.forms.length, 1, "locked session still has no delete form");
  assert.equal(h.elements.filter(e => e.type === "button").length, 0);
});

test("banner and session form subscribe through the same actual store; synchronous reader does not cache old hints", () => {
  const h = harness();
  h.render();
  const notice = h.load("../src/components/offline-notice.tsx");
  const Notice = notice.OfflineNotice as React.ComponentType;
  renderToStaticMarkup(React.createElement(Notice));
  assert.equal(h.subscriptions.length, 2, "session form must also observe connectivity");
  assert.equal(h.subscriptions[0][0], h.subscriptions[1][0]);
  assert.equal(h.subscriptions[0][1], h.subscriptions[1][1]);
  const current = notice.getCurrentConnectivityHint as () => string;
  assert.equal(current(), "online"); h.setOnline(false); assert.equal(current(), "offline");
  h.setOnline(undefined); assert.equal(current(), "unknown");
});

test("online and unknown permit a new explicit event; reconnect does not replay an earlier blocked event", () => {
  const h = harness(); const { forms } = h.render();
  for (const form of forms) {
    const guard = form.props.onSubmit as (e: Event) => void;
    h.setOnline(false);
    const blocked = new Event("submit", { cancelable: true }); guard(blocked); assert.equal(blocked.defaultPrevented, true);
    for (const hint of [true, undefined, null, "false"]) {
      h.setOnline(hint);
      const fresh = new Event("submit", { cancelable: true }); guard(fresh); assert.equal(fresh.defaultPrevented, false);
      assert.equal(blocked.defaultPrevented, true, "reconnect does not revive a cancelled event");
    }
  }
});

test("original action registrations, dispatchers and submitter intents remain intact", () => {
  for (const mode of ["create", "edit"] as const) {
    const h = harness(); const { forms } = h.render(mode);
    assert.equal(h.registered[0], mode === "create" ? h.actions.createSurfSessionAction : h.actions.updateSurfSessionAction);
    assert.equal(h.registered[1], h.actions.deleteSurfSessionDraftAction);
    assert.equal(forms[0].props.action, h.dispatchers[0]);
    if (mode === "edit") assert.equal(forms[1].props.action, h.dispatchers[1]);
    assert.deepEqual(h.elements.filter(e => e.type === "button" && e.props.name === "intent").map(e => e.props.value), ["draft", "submit"]);
  }
});

test("SSR unknown does not disable ordinary editable fields or unlock protected sessions", () => {
  const h = harness(false); h.render("edit", true);
  const fields = h.elements.filter(e => ["input", "select", "textarea"].includes(e.type) && e.props.type !== "hidden");
  assert.equal(fields.length, 5); assert.ok(fields.every(e => e.props.disabled === false));
  assert.equal(fields.find(e => e.props.name === "surfer_notes")?.props.defaultValue, "Synthetic unsaved notes");
  h.render("edit", false);
  assert.ok(h.elements.filter(e => ["select", "textarea"].includes(e.type)).every(e => e.props.disabled === true));
  assert.equal(h.elements.filter(e => e.type === "button").length, 0);
  assert.equal(h.elements.filter(e => e.type === "form").length, 1, "locked session has no delete form");
});

test("both actual SessionForm submit entrypoints synchronously prevent known-offline events even after online SSR", () => {
  const h = harness();
  const { forms } = h.render();
  assert.equal(forms.length, 2);
  h.setOnline(false); // No offline event or React render: stale enabled controls.
  for (const form of forms) {
    assert.equal(typeof form.props.onSubmit, "function", "actual form needs a submit-time offline guard");
    const event = new Event("submit", { cancelable: true });
    (form.props.onSubmit as (e: Event) => void)(event);
    assert.equal(event.defaultPrevented, true);
  }
});
