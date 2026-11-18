// HERO-66 QA correction: capture-date defaults follow the currently selected
// beach until the person edits them; explicit dates are kept.
// Synthetic only. The clock is pinned to 2026-11-04T07:00:00Z, which is
// 2026-11-03 23:00 at Rincon (America/Los_Angeles, PST) and 2026-11-04 01:00 at
// Dominical (America/Costa_Rica), so the two beaches disagree on "today".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import vm from "node:vm";
import * as captureTime from "../src/lib/media/capture-time.ts";

const NOW = Date.parse("2026-11-04T07:00:00.000Z");
const RINCON = { id: "synthetic-rincon", name: "Rincon", timezone: "America/Los_Angeles" };
const DOMINICAL = { id: "synthetic-dominical", name: "Dominical", timezone: "America/Costa_Rica" };
const BEACHES = [RINCON, DOMINICAL];
const RINCON_TODAY = "2026-11-03";
const DOMINICAL_TODAY = "2026-11-04";
const src = new URL("../src/", import.meta.url);

beforeEach(() => mock.timers.enable({ apis: ["Date"], now: NOW }));
afterEach(() => mock.timers.reset());

const forbidden = () => {
  throw new Error("side effect not expected in a capture-date default test");
};
const STUBS: Record<string, Record<string, unknown>> = {
  "next/navigation": { useRouter: () => ({ push: forbidden, refresh: forbidden }) },
  "@/components/use-reliable-submit": {
    OFFLINE_SUBMIT_MESSAGE: "",
    UNCONFIRMED_SUBMIT_MESSAGE: "",
    useSubmissionLock: () => ({ acquire: forbidden, release: forbidden }),
  },
  "@/components/offline-notice": { getCurrentConnectivityHint: () => "online" },
  "@/components/ui-links": { primaryButtonClass: "", secondaryButtonClass: "" },
  "@/lib/media/bulk-queue": { runBulkUploadJobs: forbidden },
  "@/lib/media/upload-client": { uploadPrivateMediaFile: forbidden },
  "@/lib/media/upload-rules": { MEDIA_ALLOWED_MIME: [], MEDIA_MAX_BYTES: 1, validateMediaFile: forbidden },
  "@/app/actions/studio": { createSurfDropAction: forbidden },
  "./single-upload-form": {
    durationRefusalMessage: forbidden,
    nextSavedUploadState: forbidden,
    refusedFileKey: forbidden,
    SAME_REFUSED_FILE_MESSAGE: "synthetic refused-clip message (unused by date tests)",
    savedUploadMessage: forbidden,
  },
  "./upload-status-check": { createDefaultUploadStatusChecker: () => ({}), UploadStatusCheck: () => null },
  // The actual capture-time module, not a stub.
  "@/lib/media/capture-time": { ...captureTime },
};

/**
 * Runs the actual component body (everything before its JSX) with minimal
 * hooks, returning the named values so tests can drive real handlers.
 */
async function formRuntime(file: string, entry: string, exportsList: string) {
  const source = readFileSync(new URL(file, src), "utf8");
  const at = source.indexOf(entry);
  assert.ok(at > 0, `${file}: JSX entry not found`);
  const body = `${source.slice(0, at)}\nreturn ${exportsList};\n}`;
  let cursor = 0;
  const state: unknown[] = [];
  const hooks: Record<string, unknown> = {
    useState(initial: unknown) {
      const index = cursor++;
      if (index >= state.length) state.push(typeof initial === "function" ? (initial as () => unknown)() : initial);
      return [state[index], (value: unknown) => {
        state[index] = typeof value === "function" ? (value as (v: unknown) => unknown)(state[index]) : value;
      }];
    },
    useCallback: (fn: unknown) => fn,
    useMemo: (fn: () => unknown) => fn(),
    useTransition: () => [false, (fn: () => void) => fn()],
    useEffect: () => {},
    useActionState: (_action: unknown, initial: unknown) => [initial, forbidden, false],
  };
  hooks.useRef = (initial: unknown) => (hooks.useState as (i: unknown) => unknown[])(() => ({ current: initial }))[0];
  const context = vm.createContext({ console });
  const mod = new vm.SourceTextModule(stripTypeScriptTypes(body), { context });
  await mod.link(async (name: string) => {
    const values = name === "react" ? hooks : STUBS[name];
    assert.ok(values, `${file}: unexpected import ${name}`);
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  });
  await mod.evaluate();
  const component = Object.values(mod.namespace as Record<string, unknown>).find(
    (value) => typeof value === "function" && /^[A-Z]/.test((value as { name: string }).name),
  ) as (props: unknown) => Record<string, unknown>;
  assert.ok(component, `${file}: component export not found`);
  return (props: unknown) => {
    cursor = 0;
    return component(props);
  };
}

describe("capture-date defaults follow the selected beach (pure helpers)", () => {
  it("uses each beach's local today at 07:00Z on Nov 4", () => {
    assert.equal(captureTime.beachLocalToday(RINCON.timezone), RINCON_TODAY);
    assert.equal(captureTime.beachLocalToday(DOMINICAL.timezone), DOMINICAL_TODAY);
    assert.equal(captureTime.beachLocalToday(null), "");
    assert.equal(captureTime.beachLocalToday(undefined), "");
  });

  it("keeps explicit dates and follows the beach otherwise", () => {
    const auto = captureTime.initialCaptureDate(undefined, RINCON.timezone);
    assert.deepEqual(auto, { value: RINCON_TODAY, explicit: false });
    assert.deepEqual(captureTime.captureDateForBeach(auto, DOMINICAL.timezone), { value: DOMINICAL_TODAY, explicit: false });
    const fromDrop = captureTime.initialCaptureDate("2026-10-20", RINCON.timezone);
    assert.deepEqual(captureTime.captureDateForBeach(fromDrop, DOMINICAL.timezone), fromDrop);
    assert.deepEqual(captureTime.captureDateForBeach(auto, null), auto, "unknown zone keeps the date");
    const typed = captureTime.captureDateEdited("2026-10-30");
    assert.deepEqual(captureTime.captureDateForBeach(typed, RINCON.timezone), typed);
  });
});

describe("single upload form: actual capture-date logic", async () => {
  const render = await formRuntime(
    "components/studio/single-upload-form.tsx",
    "\n  return (\n    <form",
    "{ captureDate, selectBeach, editCaptureDate }",
  );
  const date = (props: unknown) => (render(props).captureDate as { value: string }).value;

  it("follows Rincon -> Dominical -> Rincon until edited", () => {
    const props = { beaches: BEACHES };
    assert.equal(date(props), "", "no beach selected: no zone, no guessed date");
    (render(props).selectBeach as (id: string) => void)(RINCON.id);
    assert.equal(date(props), RINCON_TODAY);
    (render(props).selectBeach as (id: string) => void)(DOMINICAL.id);
    assert.equal(date(props), DOMINICAL_TODAY);
    (render(props).selectBeach as (id: string) => void)(RINCON.id);
    assert.equal(date(props), RINCON_TODAY);
  });

  it("keeps a manually edited date across beach switches", async () => {
    const fresh = await formRuntime(
      "components/studio/single-upload-form.tsx",
      "\n  return (\n    <form",
      "{ captureDate, selectBeach, editCaptureDate }",
    );
    const props = { beaches: BEACHES, defaultBeachId: DOMINICAL.id };
    assert.equal((fresh(props).captureDate as { value: string }).value, DOMINICAL_TODAY, "preselected beach sets today");
    (fresh(props).editCaptureDate as (v: string) => void)("2026-10-30");
    (fresh(props).selectBeach as (id: string) => void)(RINCON.id);
    assert.equal((fresh(props).captureDate as { value: string }).value, "2026-10-30");
    (fresh(props).selectBeach as (id: string) => void)(DOMINICAL.id);
    assert.equal((fresh(props).captureDate as { value: string }).value, "2026-10-30");
  });

  it("keeps an explicit Surf Drop date", async () => {
    const fresh = await formRuntime(
      "components/studio/single-upload-form.tsx",
      "\n  return (\n    <form",
      "{ captureDate, selectBeach, editCaptureDate }",
    );
    const props = { beaches: BEACHES, surfDropId: "synthetic-drop", defaultBeachId: RINCON.id, defaultCaptureDate: "2026-10-20" };
    assert.equal((fresh(props).captureDate as { value: string }).value, "2026-10-20");
    (fresh(props).selectBeach as (id: string) => void)(DOMINICAL.id);
    assert.equal((fresh(props).captureDate as { value: string }).value, "2026-10-20");
  });
});

describe("bulk upload queue: actual capture-date logic", () => {
  const load = () =>
    formRuntime(
      "components/studio/bulk-upload-queue.tsx",
      "\n  return (\n    <div",
      "{ beachId, surfDropId, captureLocalDate, selectBeach, selectDrop, editCaptureDate }",
    );
  const call = (view: Record<string, unknown>, name: string, arg: string) => (view[name] as (v: string) => void)(arg);

  it("follows Rincon -> Dominical -> Rincon until edited", async () => {
    const render = await load();
    const props = { beaches: BEACHES, drops: [] };
    assert.equal(render(props).beachId, RINCON.id);
    assert.equal(render(props).captureLocalDate, RINCON_TODAY);
    call(render(props), "selectBeach", DOMINICAL.id);
    assert.equal(render(props).beachId, DOMINICAL.id);
    assert.equal(render(props).captureLocalDate, DOMINICAL_TODAY);
    call(render(props), "selectBeach", RINCON.id);
    assert.equal(render(props).captureLocalDate, RINCON_TODAY);
  });

  it("keeps a manually edited date across beach switches", async () => {
    const render = await load();
    const props = { beaches: BEACHES, drops: [] };
    call(render(props), "selectBeach", DOMINICAL.id);
    call(render(props), "editCaptureDate", "2026-10-30");
    call(render(props), "selectBeach", RINCON.id);
    assert.equal(render(props).captureLocalDate, "2026-10-30");
    call(render(props), "selectBeach", DOMINICAL.id);
    assert.equal(render(props).captureLocalDate, "2026-10-30");
  });

  it("keeps a chosen Surf Drop date when the beach changes afterwards", async () => {
    const render = await load();
    const drop = { id: "synthetic-drop", beach_id: RINCON.id, capture_local_date: "2026-10-20", title: "Synthetic" };
    const props = { beaches: BEACHES, drops: [drop] };
    call(render(props), "selectDrop", drop.id);
    assert.equal(render(props).beachId, RINCON.id);
    assert.equal(render(props).captureLocalDate, "2026-10-20");
    call(render(props), "selectBeach", DOMINICAL.id);
    assert.equal(render(props).surfDropId, "");
    assert.equal(render(props).captureLocalDate, "2026-10-20");
  });

  it("a beach whose zone is not in the committed options keeps the current date", async () => {
    const render = await load();
    const props = { beaches: BEACHES, drops: [] };
    call(render(props), "selectBeach", DOMINICAL.id);
    call(render(props), "selectBeach", "synthetic-unlisted");
    assert.equal(render(props).beachId, "synthetic-unlisted");
    assert.equal(render(props).captureLocalDate, DOMINICAL_TODAY);
  });

  it("an unchosen first-drop prefill is not explicit and follows the beach", async () => {
    const render = await load();
    const drop = { id: "synthetic-drop", beach_id: RINCON.id, capture_local_date: "2026-10-20", title: "Synthetic" };
    const props = { beaches: BEACHES, drops: [drop] };
    assert.equal(render(props).captureLocalDate, "2026-10-20", "existing prefill unchanged");
    call(render(props), "selectBeach", DOMINICAL.id);
    assert.equal(render(props).captureLocalDate, DOMINICAL_TODAY);
  });
});

describe("create Surf Drop form: actual capture-date logic", () => {
  const load = () =>
    formRuntime(
      "components/studio/create-drop-form.tsx",
      "\n  return (\n    <form",
      "{ captureDate, selectBeach, editCaptureDate }",
    );
  const date = (view: Record<string, unknown>) => (view.captureDate as { value: string }).value;

  it("follows Rincon -> Dominical -> Rincon, then keeps a manual date", async () => {
    const render = await load();
    const props = { beaches: BEACHES };
    assert.equal(date(render(props)), "");
    (render(props).selectBeach as (id: string) => void)(RINCON.id);
    assert.equal(date(render(props)), RINCON_TODAY);
    (render(props).selectBeach as (id: string) => void)(DOMINICAL.id);
    assert.equal(date(render(props)), DOMINICAL_TODAY);
    (render(props).selectBeach as (id: string) => void)(RINCON.id);
    assert.equal(date(render(props)), RINCON_TODAY);
    (render(props).editCaptureDate as (v: string) => void)("2026-10-30");
    (render(props).selectBeach as (id: string) => void)(DOMINICAL.id);
    assert.equal(date(render(props)), "2026-10-30");
  });
});

describe("rendered fields are wired to the handlers", () => {
  for (const file of ["single-upload-form.tsx", "create-drop-form.tsx"]) {
    it(file, () => {
      const text = readFileSync(new URL(`components/studio/${file}`, src), "utf8");
      assert.match(text, /onChange=\{\(event\) => selectBeach\(event\.target\.value\)\}/);
      assert.match(text, /value=\{captureDate\.value\}\s*onChange=\{\(event\) => editCaptureDate\(event\.target\.value\)\}/);
      assert.doesNotMatch(text, /defaultValue=\{[^}]*today/);
    });
  }
  it("bulk-upload-queue.tsx", () => {
    const text = readFileSync(new URL("components/studio/bulk-upload-queue.tsx", src), "utf8");
    assert.match(text, /onChange=\{\(event\) => selectBeach\(event\.target\.value\)\}/);
    assert.match(text, /onChange=\{\(event\) => selectDrop\(event\.target\.value\)\}/);
    assert.match(text, /value=\{captureLocalDate\}[\s\S]{0,80}onChange=\{\(event\) => editCaptureDate\(event\.target\.value\)\}/);
  });
});

// QA follow-up: an unrecognized nonempty zone made Intl throw RangeError in all
// three forms. It is now treated exactly like a missing zone: no guessed date,
// the current date is kept, and manual dates are preserved.
const INVALID = { id: "synthetic-invalid", name: "Synthetic invalid zone", timezone: "Unknown/Beach" };
const WITH_INVALID = [RINCON, DOMINICAL, INVALID];

describe("an unrecognized beach zone is treated like a missing zone", () => {
  it("pure helpers never throw and never guess", () => {
    assert.equal(captureTime.beachLocalToday(INVALID.timezone), "");
    assert.equal(captureTime.beachLocalToday("not a zone"), "");
    assert.deepEqual(captureTime.initialCaptureDate(undefined, INVALID.timezone), { value: "", explicit: false });
    const auto = captureTime.initialCaptureDate(undefined, DOMINICAL.timezone);
    assert.deepEqual(captureTime.captureDateForBeach(auto, INVALID.timezone), auto);
    const typed = captureTime.captureDateEdited("2026-11-03");
    assert.deepEqual(captureTime.captureDateForBeach(typed, INVALID.timezone), typed);
  });

  it("single upload: switching keeps the date, preselection gives blank, manual Nov 3 kept", async () => {
    const entry = "\n  return (\n    <form";
    const names = "{ captureDate, selectBeach, editCaptureDate }";
    const date = (view: Record<string, unknown>) => (view.captureDate as { value: string }).value;
    const call = (view: Record<string, unknown>, name: string, arg: string) => (view[name] as (v: string) => void)(arg);

    const render = await formRuntime("components/studio/single-upload-form.tsx", entry, names);
    const props = { beaches: WITH_INVALID };
    call(render(props), "selectBeach", DOMINICAL.id);
    assert.doesNotThrow(() => call(render(props), "selectBeach", INVALID.id));
    assert.equal(date(render(props)), DOMINICAL_TODAY);
    call(render(props), "selectBeach", RINCON.id);
    assert.equal(date(render(props)), RINCON_TODAY, "valid beach still updates an untouched date");

    const pre = await formRuntime("components/studio/single-upload-form.tsx", entry, names);
    const preProps = { beaches: WITH_INVALID, defaultBeachId: INVALID.id };
    assert.equal(date(pre(preProps)), "", "preselected invalid zone: blank, like a missing zone");

    const manual = await formRuntime("components/studio/single-upload-form.tsx", entry, names);
    call(manual(props), "selectBeach", RINCON.id);
    call(manual(props), "editCaptureDate", "2026-11-03");
    call(manual(props), "selectBeach", INVALID.id);
    assert.equal(date(manual(props)), "2026-11-03");
    call(manual(props), "selectBeach", DOMINICAL.id);
    assert.equal(date(manual(props)), "2026-11-03");
  });

  it("bulk upload: switching keeps the date, first-beach invalid gives blank, manual Nov 3 kept", async () => {
    const entry = "\n  return (\n    <div";
    const names = "{ beachId, surfDropId, captureLocalDate, selectBeach, selectDrop, editCaptureDate }";
    const call = (view: Record<string, unknown>, name: string, arg: string) => (view[name] as (v: string) => void)(arg);

    const render = await formRuntime("components/studio/bulk-upload-queue.tsx", entry, names);
    const props = { beaches: WITH_INVALID, drops: [] };
    call(render(props), "selectBeach", DOMINICAL.id);
    assert.doesNotThrow(() => call(render(props), "selectBeach", INVALID.id));
    assert.equal(render(props).beachId, INVALID.id);
    assert.equal(render(props).captureLocalDate, DOMINICAL_TODAY);
    call(render(props), "selectBeach", RINCON.id);
    assert.equal(render(props).captureLocalDate, RINCON_TODAY);

    const first = await formRuntime("components/studio/bulk-upload-queue.tsx", entry, names);
    const firstProps = { beaches: [INVALID, RINCON], drops: [] };
    assert.equal(first(firstProps).captureLocalDate, "", "first beach invalid: blank, like a missing zone");
    call(first(firstProps), "selectBeach", RINCON.id);
    assert.equal(first(firstProps).captureLocalDate, RINCON_TODAY);

    const manual = await formRuntime("components/studio/bulk-upload-queue.tsx", entry, names);
    call(manual(props), "editCaptureDate", "2026-11-03");
    call(manual(props), "selectBeach", INVALID.id);
    assert.equal(manual(props).captureLocalDate, "2026-11-03");
    call(manual(props), "selectBeach", DOMINICAL.id);
    assert.equal(manual(props).captureLocalDate, "2026-11-03");
  });

  it("create Surf Drop: switching keeps the date, invalid first gives blank, manual Nov 3 kept", async () => {
    const entry = "\n  return (\n    <form";
    const names = "{ captureDate, selectBeach, editCaptureDate }";
    const date = (view: Record<string, unknown>) => (view.captureDate as { value: string }).value;
    const call = (view: Record<string, unknown>, name: string, arg: string) => (view[name] as (v: string) => void)(arg);

    const render = await formRuntime("components/studio/create-drop-form.tsx", entry, names);
    const props = { beaches: WITH_INVALID };
    assert.doesNotThrow(() => call(render(props), "selectBeach", INVALID.id));
    assert.equal(date(render(props)), "", "nothing to keep yet: stays blank");
    call(render(props), "selectBeach", DOMINICAL.id);
    assert.equal(date(render(props)), DOMINICAL_TODAY);
    call(render(props), "selectBeach", INVALID.id);
    assert.equal(date(render(props)), DOMINICAL_TODAY);

    const manual = await formRuntime("components/studio/create-drop-form.tsx", entry, names);
    call(manual(props), "selectBeach", RINCON.id);
    call(manual(props), "editCaptureDate", "2026-11-03");
    call(manual(props), "selectBeach", INVALID.id);
    assert.equal(date(manual(props)), "2026-11-03");
    call(manual(props), "selectBeach", DOMINICAL.id);
    assert.equal(date(manual(props)), "2026-11-03");
  });
});
