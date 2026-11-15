import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

// HERO-45 lane 5: transpiles the actual report/triage TSX plus the real
// use-reliable-submit hook and connectivity store. Only React hooks, the DOM
// form/event and the server-action boundary are synthetic (stubs, not backend).
// This is not browser hydration, screen-reader or real Auth/RLS evidence.
const root = fileURLToPath(new URL('../src/', import.meta.url));
const REPORT = ['report', 'media-report-form', 'MediaReportForm'];
const TRIAGE = ['triage', 'mod/report-triage-form', 'ReportTriageForm'];
// Each harness is one mounted component instance. The useId stub mirrors React's
// contract: unique per instance, stable across that instance's re-renders.
let instances = 0;

function harness([, path, name], props) {
  const slots = []; let cursor = 0, tree; const instance = ++instances;
  const calls = [], navigator = { onLine: true }, window = new EventTarget();
  const focused = [];
  let respond = async () => ({ ok: true, message: 'Saved' });
  const hooks = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef: initial => { const i = cursor++; return slots[i] ??= { current: initial }; },
    useId: () => { const i = cursor++; return slots[i] ??= `_r_${instance}_${i}_`; },
    useMemo: fn => fn(), useCallback: fn => fn,
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  };
  const action = async (...args) => { calls.push(args); return respond(...args); };
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const exports = {}; cache.set(filename, exports);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText;
    vm.runInNewContext(compiled, {
      exports, navigator, window, console,
      FormData: class { constructor(form) { this.values = { ...form.values }; } get(key) { return this.values[key] ?? null; } },
      require(imported) {
        if (imported === 'react') return hooks;
        if (imported === 'react/jsx-runtime') return { jsx: (type, p) => ({ type, props: p }), jsxs: (type, p) => ({ type, props: p }) };
        if (imported.startsWith('@/app/actions/')) return { submitMediaReportAction: action, triageModerationReportAction: action };
        const base = imported.startsWith('@/') ? resolve(root, imported.slice(2)) : resolve(dirname(filename), imported);
        const target = [base, base + '.ts', base + '.tsx'].find(f => existsSync(f));
        assert.ok(target, imported); return load(target);
      },
    }, { filename });
    return exports;
  }
  const Component = load(resolve(root, 'components', path + '.tsx'))[name];
  function render() {
    cursor = 0; tree = Component(props);
    // Attach a synthetic focus() to any ref the component wires up.
    for (const node of all()) if (node.props?.ref && typeof node.props.ref === 'object') node.props.ref.current = { focus: () => focused.push(node.props.id) };
    return tree;
  }
  function all() {
    const out = [];
    (function walk(v) { if (!v || typeof v !== 'object') return; if (Array.isArray(v)) return v.forEach(walk); if (v.type) out.push(v); walk(v.props?.children); })(tree);
    return out;
  }
  const nodes = type => all().filter(n => n.type === type);
  const byId = id => all().find(n => n.props?.id === id);
  const text = v => (v == null || typeof v === 'boolean') ? '' : typeof v !== 'object' ? String(v) : Array.isArray(v) ? v.map(text).join('') : text(v.props?.children);
  // Form values mirror controlled fields at submit time, like the real DOM.
  function submit() {
    const values = Object.fromEntries(all().filter(n => n.props?.name).map(n => [n.props.name, n.props.value ?? '']));
    let prevented = false;
    const result = nodes('form')[0].props.onSubmit({ currentTarget: { values }, preventDefault() { prevented = true; } });
    return { result, prevented: () => prevented };
  }
  const change = (type, value) => { nodes(type)[0].props.onChange({ target: { value } }); render(); };
  render();
  return { render, all, nodes, byId, text, submit, change, calls, focused, window,
    setOnline(v) { navigator.onLine = v; }, respond(fn) { respond = fn; } };
}
const settle = () => new Promise(r => setImmediate(r));
const describedBy = node => String(node.props['aria-describedby'] ?? '').split(/\s+/).filter(Boolean);
const liveRegions = h => h.all().filter(n => n.props?.role === 'status' || n.props?.role === 'alert' || n.props?.['aria-live']);

function assertIdIntegrity(h) {
  const ids = h.all().map(n => n.props?.id).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids}`);
  for (const label of h.nodes('label')) assert.ok(ids.includes(label.props.htmlFor), `label → ${label.props.htmlFor}`);
  for (const node of h.all()) for (const ref of describedBy(node)) assert.ok(ids.includes(ref), `aria-describedby → ${ref}`);
  return ids;
}

// ---------- Media report form ----------

test('report: ids are unique per media item and every label/description reference resolves', () => {
  const a = harness(REPORT, { mediaId: 'media-a', returnTo: '/beaches/x' });
  const b = harness(REPORT, { mediaId: 'media-b', returnTo: '/beaches/x' });
  const idsA = assertIdIntegrity(a), idsB = assertIdIntegrity(b);
  assert.deepEqual(idsA.filter(id => idsB.includes(id)), [], 'two report forms on one page must not share ids');
});

test('report: reason is labelled required and explanation optional; details is linked to its privacy hint', () => {
  const h = harness(REPORT, { mediaId: 'm', returnTo: '/b' });
  const select = h.nodes('select')[0], area = h.nodes('textarea')[0];
  const label = id => h.text(h.nodes('label').find(l => l.props.htmlFor === id));
  assert.match(label(select.props.id), /required/i);
  assert.match(label(area.props.id), /optional/i);
  assert.equal(select.props.required, true); assert.notEqual(area.props.required, true);
  assert.ok(describedBy(area).some(id => /private personal data/i.test(h.text(h.byId(id)))));
  assert.equal(select.props.name, 'reason'); assert.equal(area.props.name, 'details'); assert.equal(area.props.maxLength, 2000);
});

test('report: missing reason shows a linked inline error, focuses the field, makes zero calls and keeps details', async () => {
  const h = harness(REPORT, { mediaId: 'm', returnTo: '/b' });
  h.change('textarea', 'context draft');
  const s = h.submit(); await settle(); h.render();
  assert.equal(s.prevented(), true); assert.equal(h.calls.length, 0);
  const select = h.nodes('select')[0];
  assert.equal(select.props['aria-invalid'], true);
  const err = describedBy(select).map(h.byId).find(n => /reason/i.test(h.text(n)));
  assert.ok(err, 'error text referenced by aria-describedby');
  assert.ok(h.focused.includes(select.props.id), 'focus moves to the invalid field');
  assert.equal(h.nodes('textarea')[0].props.value, 'context draft');
  // Choosing a reason clears the error; the lock was never taken, so submit works.
  h.change('select', 'privacy');
  assert.notEqual(h.nodes('select')[0].props['aria-invalid'], true);
  h.submit(); await settle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0][1].get('reason'), 'privacy'); assert.equal(h.calls[0][1].get('details'), 'context draft');
  assert.equal(h.calls[0][1].get('media_id'), 'm');
});

test('report: live regions stay mounted; pending sets aria-busy, announces and blocks double submit', async () => {
  const h = harness(REPORT, { mediaId: 'm', returnTo: '/b' });
  const before = liveRegions(h).map(n => n.props.id);
  assert.ok(before.length >= 2, 'status and alert regions exist before the first submit');
  h.change('select', 'spam');
  let finish; h.respond(() => new Promise(r => { finish = r; }));
  h.submit(); h.submit(); h.render();
  assert.equal(h.calls.length, 1);
  assert.equal(h.nodes('form')[0].props['aria-busy'], true);
  assert.equal(h.nodes('button')[0].props.disabled, true);
  assert.deepEqual(liveRegions(h).map(n => n.props.id), before, 'same live regions, not re-inserted');
  assert.match(h.text(liveRegions(h).find(n => n.props.role === 'status')), /submitting/i);
  finish({ ok: false, message: 'Report could not be submitted.' }); await settle(); h.render();
  assert.equal(h.nodes('form')[0].props['aria-busy'], false);
});

test('report: server error is retained in an alert linked to the form, drafts kept; explicit retry succeeds once', async () => {
  const h = harness(REPORT, { mediaId: 'm', returnTo: '/b' });
  h.change('select', 'copyright'); h.change('textarea', 'my photo');
  h.respond(async () => ({ ok: false, message: 'Report could not be submitted.' }));
  h.submit(); await settle(); h.render();
  const alert = h.nodes('p').find(p => p.props.role === 'alert');
  assert.equal(alert.props.children, 'Report could not be submitted.');
  assert.ok(describedBy(h.nodes('form')[0]).includes(alert.props.id));
  assert.equal(h.nodes('select')[0].props.value, 'copyright'); assert.equal(h.nodes('textarea')[0].props.value, 'my photo');
  assert.equal(h.nodes('button')[0].props.disabled, false);
  h.render(); assert.equal(h.nodes('p').find(p => p.props.role === 'alert').props.children, 'Report could not be submitted.', 'error survives re-render');
  h.respond(async () => ({ ok: true, message: 'Report submitted. Moderators will review it.' }));
  h.submit(); await settle(); h.render();
  assert.equal(h.calls.length, 2);
  assert.match(h.text(h.nodes('p').find(p => p.props.role === 'status')), /Report submitted/);
  assert.equal(h.text(h.nodes('p').find(p => p.props.role === 'alert')), '');
});

test('report: after confirmed success a second submit is blocked (no duplicate reports)', async () => {
  const h = harness(REPORT, { mediaId: 'm', returnTo: '/b' });
  h.change('select', 'other');
  h.submit(); await settle(); h.render();
  assert.equal(h.calls.length, 1);
  assert.equal(h.nodes('button')[0].props.disabled, true);
  const s = h.submit(); await settle();
  assert.equal(s.prevented(), true); assert.equal(h.calls.length, 1);
});

test('report: offline and unconfirmed outcomes are alerts, keep drafts and do not latch success', async () => {
  const h = harness(REPORT, { mediaId: 'm', returnTo: '/b' });
  h.change('select', 'privacy'); h.change('textarea', 'keep me');
  h.setOnline(false); h.submit(); await settle(); h.render();
  assert.equal(h.calls.length, 0);
  assert.match(h.text(h.nodes('p').find(p => p.props.role === 'alert')), /offline/i);
  h.setOnline(true); h.respond(async () => { throw new Error('transport'); });
  h.submit(); await settle(); h.render();
  assert.match(h.text(h.nodes('p').find(p => p.props.role === 'alert')), /unconfirmed/i);
  assert.equal(h.nodes('textarea')[0].props.value, 'keep me');
  assert.equal(h.nodes('button')[0].props.disabled, false);
});

test('report: fields use 16px text on mobile to avoid iOS focus zoom', () => {
  const h = harness(REPORT, { mediaId: 'm', returnTo: '/b' });
  for (const n of [...h.nodes('select'), ...h.nodes('textarea')]) assert.match(n.props.className, /(^|\s)text-base(\s|$)/);
});

// ---------- Moderator triage form ----------

test('triage: ids unique per report; labels, hint and error references resolve', async () => {
  const a = harness(TRIAGE, { reportId: 'r1', currentStatus: 'open' });
  const b = harness(TRIAGE, { reportId: 'r2', currentStatus: 'open' });
  const idsA = assertIdIntegrity(a), idsB = assertIdIntegrity(b);
  assert.deepEqual(idsA.filter(id => idsB.includes(id)), []);
  const select = a.nodes('select')[0];
  assert.match(a.text(a.nodes('label').find(l => l.props.htmlFor === select.props.id)), /required/i);
  assert.ok(describedBy(select).some(id => /does not take down media/i.test(a.text(a.byId(id)))));
  a.respond(async () => ({ ok: false, message: 'Report is already in that status.' }));
  a.submit(); await settle(); a.render(); assertIdIntegrity(a);
  const alert = a.nodes('p').find(p => p.props.role === 'alert');
  assert.equal(alert.props.children, 'Report is already in that status.');
  assert.ok(describedBy(a.nodes('form')[0]).includes(alert.props.id));
});

test('triage: persistent live regions, pending aria-busy, single in-flight call, drafts kept after denial', async () => {
  const h = harness(TRIAGE, { reportId: 'r', currentStatus: 'open' });
  const before = liveRegions(h).map(n => n.props.id);
  assert.ok(before.length >= 2);
  h.change('select', 'dismissed'); h.change('textarea', 'internal note');
  let finish; h.respond(() => new Promise(r => { finish = r; }));
  h.submit(); h.submit(); h.render();
  assert.equal(h.calls.length, 1); assert.equal(h.nodes('form')[0].props['aria-busy'], true);
  assert.deepEqual(liveRegions(h).map(n => n.props.id), before);
  assert.match(h.text(h.nodes('p').find(p => p.props.role === 'status')), /saving/i);
  finish({ ok: false, message: 'Moderator access required.' }); await settle(); h.render();
  assert.equal(h.nodes('p').find(p => p.props.role === 'alert').props.children, 'Moderator access required.');
  assert.equal(h.nodes('select')[0].props.value, 'dismissed'); assert.equal(h.nodes('textarea')[0].props.value, 'internal note');
  assert.equal(h.calls[0][1].get('report_id'), 'r'); assert.equal(h.calls[0][1].get('status'), 'dismissed');
  // Triage is not latched: an authorized moderator may legitimately change status again.
  h.respond(async () => ({ ok: true, message: 'Report triage saved with audit log.' }));
  h.submit(); await settle(); h.render(); assert.equal(h.calls.length, 2);
  assert.equal(h.nodes('button')[0].props.disabled, false);
  assert.match(h.text(h.nodes('p').find(p => p.props.role === 'status')), /saved/i);
});

test('triage: notes stay moderator-internal and fields use 16px mobile text', () => {
  const h = harness(TRIAGE, { reportId: 'r', currentStatus: 'in_review' });
  const area = h.nodes('textarea')[0];
  assert.match(h.text(h.nodes('label').find(l => l.props.htmlFor === area.props.id)), /not shown to uploaders/i);
  assert.equal(h.nodes('select')[0].props.value, 'in_review');
  for (const n of [...h.nodes('select'), ...h.nodes('textarea')]) assert.match(n.props.className, /(^|\s)text-base(\s|$)/);
});

// ---------- Same entity rendered twice (independent review P2) ----------

const idsOf = h => h.all().map(n => n.props?.id).filter(Boolean);
for (const [entry, props] of [
  [REPORT, { mediaId: 'same-media', returnTo: '/b' }],
  [TRIAGE, { reportId: 'same-report', currentStatus: 'open' }],
]) {
  test(`${entry[0]}: two instances of an IDENTICAL entity id never share ids, through errors and re-renders`, async () => {
    const a = harness(entry, props), b = harness(entry, props);
    const before = { a: idsOf(a), b: idsOf(b) };
    assert.deepEqual(before.a.filter(id => before.b.includes(id)), [], 'identical entity ids must not collide');
    // Drive both instances into their error states.
    if (entry === REPORT) { a.submit(); b.submit(); }
    else {
      a.respond(async () => ({ ok: false, message: 'Report is already in that status.' }));
      b.respond(async () => ({ ok: false, message: 'Report is already in that status.' }));
      a.submit(); b.submit();
    }
    await settle(); a.render(); b.render();
    const errA = assertIdIntegrity(a), errB = assertIdIntegrity(b);
    assert.deepEqual(errA.filter(id => errB.includes(id)), [], 'error/live-region ids stay per instance');
    // Stable associations: every pre-error id survives unchanged after re-render.
    for (const id of before.a) assert.ok(errA.includes(id), `instance a lost id ${id}`);
    for (const id of before.b) assert.ok(errB.includes(id), `instance b lost id ${id}`);
    a.render(); assert.deepEqual(idsOf(a), errA, 'ids stable across a further re-render');
    // Entity identity stays the submitted value; it is not used for DOM ids.
    const hidden = a.nodes('input').find(n => n.props.type === 'hidden' && n.props.value === Object.values(props)[0]);
    assert.ok(hidden, 'entity id still submitted as a hidden field');
    assert.ok(!errA.some(id => id.includes(Object.values(props)[0])), 'DOM ids are not derived from entity id');
    if (entry === REPORT) {
      const sa = a.nodes('select')[0], sb = b.nodes('select')[0];
      assert.deepEqual(a.focused, [sa.props.id]); assert.deepEqual(b.focused, [sb.props.id]);
      assert.notEqual(sa.props.id, sb.props.id);
      const errNodeA = describedBy(sa).map(a.byId).find(Boolean), errNodeB = describedBy(sb).map(b.byId).find(Boolean);
      assert.match(a.text(errNodeA), /reason/i); assert.match(b.text(errNodeB), /reason/i);
      assert.equal(a.calls.length + b.calls.length, 0, 'missing reason still blocked before lock/action');
    } else {
      const alertA = a.nodes('p').find(p => p.props.role === 'alert'), alertB = b.nodes('p').find(p => p.props.role === 'alert');
      assert.ok(describedBy(a.nodes('form')[0]).includes(alertA.props.id));
      assert.ok(describedBy(b.nodes('form')[0]).includes(alertB.props.id));
      assert.notEqual(alertA.props.id, alertB.props.id);
    }
  });
}

// Negative control: the harness must detect a duplicated id if one were introduced.
test('control: id-integrity check fails on a synthetic duplicate', () => {
  const fake = { all: () => [{ props: { id: 'x' } }, { props: { id: 'x' } }], nodes: () => [] };
  assert.throws(() => assertIdIntegrity(fake), /duplicate ids/);
});
