import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

type Hint = "online" | "offline" | "unknown";
type Source = { events: EventTarget; readOnline: () => unknown };
type Store = {
  subscribe: (notify: () => void) => () => void;
  getSnapshot: () => Hint;
  getServerSnapshot: () => Hint;
};
type NoticeModule = {
  createConnectivityStore: (source?: () => Source | null) => Store;
  OfflineNotice: (props: { store?: Store }) => React.ReactElement;
};
function load(browser: "forbidden" | { window?: unknown; navigator?: unknown } = "forbidden"): NoticeModule {
  const source = readFileSync(new URL("../src/components/offline-notice.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  const context = { exports, require(name: string) {
    if (name === "react") return React;
    if (name === "react/jsx-runtime") return jsxRuntime;
    throw new Error(`Unexpected dependency: ${name}`);
  } };
  if (browser === "forbidden") {
    for (const name of ["window", "navigator"]) Object.defineProperty(context, name, { get() { throw new Error(`SSR accessed ${name}`); } });
  } else Object.assign(context, browser);
  vm.runInNewContext(compiled, context);
  return exports as NoticeModule;
}
class TrackedTarget extends EventTarget {
  active = new Map<string, Set<EventListenerOrEventListenerObject>>();
  override addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean) {
    if (callback) {
      if (!this.active.has(type)) this.active.set(type, new Set());
      this.active.get(type)!.add(callback);
    }
    super.addEventListener(type, callback, options);
  }
  override removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean) {
    if (callback) this.active.get(type)?.delete(callback);
    super.removeEventListener(type, callback, options);
  }
  count() { return [...this.active.values()].reduce((sum, callbacks) => sum + callbacks.size, 0); }
}
function setup(online?: unknown) {
  if (arguments.length === 0) online = true;
  const noticeModule = load();
  const events = new TrackedTarget();
  const store = noticeModule.createConnectivityStore(() => ({ events, readOnline: () => online }));
  return { ...noticeModule, events, store, set(value: unknown, type = value === false ? "offline" : "online") {
    online = value; events.dispatchEvent(new Event(type));
  } };
}

test("SSR loads and renders real component without accessing browser globals", () => {
  const { OfflineNotice } = load();
  const html = renderToStaticMarkup(React.createElement(OfflineNotice, {}));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /aria-atomic="true"/);
  assert.ok(!html.includes("appears offline"));
  assert.ok(!html.includes("<p"), "empty stable live region has no visible banner");
});

test("offline before subscription: server snapshot remains unknown, browser snapshot is offline", () => {
  const h = setup(false);
  assert.equal(h.store.getServerSnapshot(), "unknown");
  assert.equal(h.store.getSnapshot(), "offline");
  const cleanup = h.store.subscribe(() => {});
  assert.equal(h.store.getSnapshot(), "offline");
  assert.equal(h.events.count(), 2);
  cleanup(); assert.equal(h.events.count(), 0);
});

test("online/offline notifications track real snapshots and suppress repeated identical events", () => {
  const h = setup(); const snapshots: Hint[] = [];
  const cleanup = h.store.subscribe(() => snapshots.push(h.store.getSnapshot()));
  h.set(false); h.set(false); h.set(false);
  assert.deepEqual(snapshots, ["offline"]);
  h.set(true); h.set(true);
  assert.deepEqual(snapshots, ["offline", "online"]);
  h.set(undefined); h.set(undefined);
  assert.deepEqual(snapshots, ["offline", "online", "unknown"]);
  cleanup(); h.set(false);
  assert.equal(snapshots.length, 3); assert.equal(h.events.count(), 0);
});

test("shared subscriptions use one listener pair; cleanup leaves only actual subscribers", () => {
  const h = setup(); let first = 0; let second = 0;
  const offFirst = h.store.subscribe(() => { first++; });
  const offSecond = h.store.subscribe(() => { second++; });
  assert.equal(h.events.count(), 2);
  h.set(false); assert.equal(first, 1); assert.equal(second, 1);
  offFirst(); offFirst();
  h.set(true); assert.equal(first, 1); assert.equal(second, 2);
  assert.equal(h.events.count(), 2);
  offSecond(); assert.equal(h.events.count(), 0);
});

test("Strict Mode setup-cleanup-setup does not leak listeners or stale state", () => {
  const h = setup(); let changes = 0;
  const off = h.store.subscribe(() => { changes++; }); off();
  h.set(false);
  const cleanup = h.store.subscribe(() => { changes++; });
  assert.equal(h.store.getSnapshot(), "offline"); assert.equal(h.events.count(), 2);
  h.set(true); assert.equal(changes, 1);
  cleanup(); assert.equal(h.events.count(), 0);
});

test("missing navigator or nonboolean hints never invent offline state", () => {
  const { createConnectivityStore } = load({ window: new EventTarget() });
  const store = createConnectivityStore();
  assert.equal(store.getSnapshot(), "unknown");
  assert.doesNotThrow(() => store.subscribe(() => {})());
  for (const value of [undefined, null, 0, "false", {}, true]) {
    const h = setup(value);
    assert.equal(h.store.getSnapshot(), value === true ? "online" : "unknown");
  }
});

test("default browser source reads navigator.onLine and unsubscribes from window", () => {
  const events = new TrackedTarget(); const navigator = { onLine: false };
  const { createConnectivityStore } = load({ window: events, navigator });
  const store = createConnectivityStore(); let changes = 0;
  const cleanup = store.subscribe(() => { changes++; });
  assert.equal(store.getSnapshot(), "offline");
  navigator.onLine = true; events.dispatchEvent(new Event("online"));
  assert.equal(store.getSnapshot(), "online"); assert.equal(changes, 1);
  cleanup(); assert.equal(events.count(), 0);
});

test("real offline markup is a passive single notice; online and unknown remove text", () => {
  const h = setup(false);
  // Snapshot-driven SSR exercises real component markup, NOT DOM hydration.
  const store = { ...h.store, getServerSnapshot: h.store.getSnapshot };
  const render = () => renderToStaticMarkup(React.createElement(h.OfflineNotice, { store }));
  const cleanup = h.store.subscribe(() => {});
  const html = render();
  assert.equal((html.match(/Your device appears offline/g) ?? []).length, 1);
  assert.match(html, /Check your connection before saving or uploading/);
  assert.match(html, /does not confirm whether an earlier action completed/);
  assert.ok(!/<button|<form|tabindex=|autofocus=/.test(html));
  h.set(true); assert.ok(!render().includes("appears offline"));
  h.set(undefined); assert.ok(!render().includes("appears offline"));
  cleanup();
});
