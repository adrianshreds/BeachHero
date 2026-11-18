// HERO-45 lane 2 correction 1: (P1) effective publish_owned_media after lane 1
// capability migration then lane 2 optional-capture-time migration; (P2) the
// actual prepareMediaUploadAction rejects present non-string capture times.
// Offline only: SQL is analysed as text (NOT executed); the server action runs
// in node:vm with real beach-time/capture-time/upload-rules and a stub DB.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const root = new URL('../../../', import.meta.url);
const migrationsDir = new URL('supabase/migrations/', root);
const LANE2 = '20261114010200_optional_capture_time.sql';

/** Lane 1 source: an integrated migration if present, else the parent-supplied immutable log. */
function lane1Source() {
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql') && f !== LANE2).sort();
  const defining = files.filter((f) => /create\s+or\s+replace\s+function\s+public\.can_manage_own_media\s*\(/i.test(readFileSync(new URL(f, migrationsDir), 'utf8')));
  if (defining.length > 0) {
    const name = defining.at(-1);
    return { name, sql: readFileSync(new URL(name, migrationsDir), 'utf8'), integrated: true };
  }
  const log = new URL('.wave10-02-lane1-capability.sql.log', root);
  assert.ok(existsSync(log), 'lane 1 capability source missing (no migration and no parent-supplied log)');
  return { name: '(lane1 log, ordered before lane 2)', sql: readFileSync(log, 'utf8'), integrated: false };
}

const stripComments = (sql) => sql.replace(/--[^\n]*/g, '');
const norm = (s) => s.replace(/\s+/g, ' ').trim();

function publishDefinitions(sql) {
  const out = [];
  const re = /create\s+(?:or\s+replace\s+)?function\s+public\.publish_owned_media\s*\(p_media_id uuid\)[\s\S]*?\bend \$\$;/gi;
  for (const m of stripComments(sql).matchAll(re)) out.push(m[0]);
  return out;
}
function publishAclStatements(sql) {
  return [...stripComments(sql).matchAll(/(revoke|grant)[^;]*function\s+public\.publish_owned_media\(uuid\)[^;]*;/gi)].map((m) => norm(m[0]));
}
/** Apply files in chronological order; last create-or-replace wins. */
function effective(ordered) {
  let body = null; const acl = [];
  for (const { sql } of ordered) {
    const defs = publishDefinitions(sql);
    if (defs.length) body = defs.at(-1);
    acl.push(...publishAclStatements(sql));
  }
  return { body, acl };
}
const gateOf = (body) => norm(/if auth\.uid\(\) is null[^;]*;[^;]*end if;/.exec(body)?.[0] ?? '');
const CAPTURE_BLOCK = /if initial_drop is not null and \(d\.status[\s\S]*?raise exception 'linked drop capture facts do not match media';/;
const withoutCapture = (body) => norm(body.replace(CAPTURE_BLOCK, '<CAPTURE>'));

test('P1: lane 1 is ordered before lane 2', () => {
  const l1 = lane1Source();
  if (l1.integrated) assert.ok(l1.name < LANE2, `${l1.name} must sort before ${LANE2}`);
  assert.ok(existsSync(new URL(LANE2, migrationsDir)));
});

test('P1: effective publish_owned_media (lane1 then lane2) keeps exact lane-1 capability gate', () => {
  const l1 = lane1Source();
  const l2 = { sql: readFileSync(new URL(LANE2, migrationsDir), 'utf8') };
  const lane1Body = publishDefinitions(l1.sql).at(-1);
  assert.ok(lane1Body, 'lane 1 defines publish_owned_media');
  const { body, acl } = effective([l1, l2]);
  assert.equal(gateOf(body), gateOf(lane1Body));
  assert.match(gateOf(body), /not public\.can_manage_own_media\(\)/);
  assert.doesNotMatch(body, /has_role\('photographer'\)/);
  // Everything except the capture predicate is byte-for-byte (whitespace-normalised) lane 1.
  assert.equal(withoutCapture(body), withoutCapture(lane1Body));
  // Lane 2 nullable-time predicate is effective.
  const capture = norm(CAPTURE_BLOCK.exec(body)[0]);
  assert.match(capture, /m\.capture_taken_at is not null and \(/);
  assert.doesNotMatch(capture, /or m\.capture_taken_at is null/);
  for (const piece of ['d.beach_id is distinct from m.beach_id', 'd.capture_local_date is distinct from m.capture_local_date', 'm.capture_taken_at<d.capture_start_at', 'm.capture_taken_at>=d.capture_end_at', 'at time zone b.timezone']) assert.ok(capture.includes(piece), piece);
  // Drop-first lock order, NOWAIT, storage validation, blocked receipts.
  const i = (s) => body.indexOf(s);
  assert.ok(i('for no key update') > 0 && i('for no key update') < i('for share nowait') && i('for share nowait') < i('insert into public.owner_media_publications'));
  assert.match(body, /finalized live object size\/MIME required/);
  assert.match(body, /where not owner_media_publications\.blocked/);
  // Final ACL: authenticated only.
  const lastGrant = acl.filter((s) => s.startsWith('grant')).at(-1);
  const lastRevoke = acl.filter((s) => s.startsWith('revoke')).at(-1);
  assert.equal(lastGrant, 'grant execute on function public.publish_owned_media(uuid) to authenticated;');
  assert.match(lastRevoke, /from public,\s*anon,\s*service_role;/);
});

test('P1 control: lane 2 applied alone over the pre-lane-1 baseline would not satisfy the gate check', () => {
  const base = { sql: readFileSync(new URL('20261111140000_owner_publication.sql', migrationsDir), 'utf8') };
  const { body } = effective([base]);
  assert.match(gateOf(body), /has_role\('photographer'\)/);
  assert.notEqual(gateOf(body), gateOf(publishDefinitions(lane1Source().sql).at(-1)));
});

// ---------------- P2: actual production server action ----------------
const src = new URL('../src/', import.meta.url);
const beachTime = { ...(await import('../src/lib/auth/beach-time.ts')) };
const captureTime = { ...(await import('../src/lib/media/capture-time.ts')) };
const uploadRules = { ...(await import('../src/lib/media/upload-rules.ts')) };
const OWNER = '22222222-2222-4222-8222-222222222222';
const BEACH = { id: 'beach-1', timezone: 'America/Los_Angeles', name: 'Test Beach' };
const DROP = { id: 'drop-1', photographer_id: OWNER, beach_id: BEACH.id, capture_local_date: '2026-07-04', capture_start_at: '2026-07-04T13:00:00.000Z', capture_end_at: '2026-07-04T16:00:00.000Z' };

async function loadAction() {
  const inserts = [];
  const supabase = {
    from(table) {
      const chain = {
        select() { return chain; }, eq() { return chain; },
        maybeSingle: async () => ({ data: table === 'beaches' ? BEACH : table === 'surf_drops' ? DROP : null }),
        insert: async (row) => { inserts.push({ table, row }); return { error: null }; },
      };
      return chain;
    },
  };
  const bindings = {
    'next/cache': { revalidatePath() {} },
    '@/lib/auth/beach-time': beachTime,
    '@/lib/auth/guards': { requireRolesOrRedirect: async () => ({ userId: OWNER }) },
    '@/lib/media/drop-capture-lock': { isSurfDropCaptureLocked() {} },
    '@/lib/media/capture-time': captureTime,
    '@/lib/media/upload-rules': uploadRules,
    '@/lib/media/video-duration': { verifyStoredVideoDuration: async () => { throw new Error('prepare must not read video bytes'); } },
    '@/lib/media/trusted-video-duration': { measureAndRecordVideoDuration: async () => { throw new Error('prepare must not read video bytes'); }, isStaleDurationError: () => false },
    '@/lib/supabase/admin': { createAdminClient: () => { throw new Error('prepare must not use the service role'); } },
    '@/lib/supabase/server': { createClient: async () => supabase },
  };
  const context = vm.createContext({ console, crypto: globalThis.crypto });
  const mod = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL('app/actions/studio.ts', src), 'utf8')), { context });
  await mod.link(async (name) => {
    const values = bindings[name]; assert.ok(values, 'unexpected import ' + name);
    return new vm.SyntheticModule(Object.keys(values), function () { for (const [k, v] of Object.entries(values)) this.setExport(k, v); }, { context });
  });
  await mod.evaluate();
  return { prepare: mod.namespace.prepareMediaUploadAction, inserts };
}
const base = { beachId: BEACH.id, mimeType: 'image/jpeg', sizeBytes: 1024, captureLocalDate: '2026-07-04' };

test('P2: omitted / null / blank time is stored as unknown (NULL)', async () => {
  const cases = [{}, { captureTakenLocal: undefined }, { captureTakenLocal: null }, { captureTakenLocal: '' }, { captureTakenLocal: '   ' }];
  for (const extra of cases) {
    const { prepare, inserts } = await loadAction();
    const out = await prepare({ ...base, ...extra });
    assert.equal(out.ok, true, JSON.stringify(extra));
    assert.equal(inserts.length, 1);
    assert.equal(inserts[0].row.capture_taken_at, null);
    assert.equal(inserts[0].row.capture_local_date, '2026-07-04');
  }
});

test('P2: present non-string time values are rejected, nothing inserted', async () => {
  for (const bad of [123, 0, true, false, {}, [], ['07:30'], { toString: () => '07:30' }]) {
    const { prepare, inserts } = await loadAction();
    const out = await prepare({ ...base, captureTakenLocal: bad });
    assert.equal(out.ok, false, String(JSON.stringify(bad)));
    assert.equal(inserts.length, 0);
  }
});

test('P2: non-string or missing date is rejected', async () => {
  for (const bad of [undefined, null, '', 20260704, {}, []]) {
    const { prepare, inserts } = await loadAction();
    const out = await prepare({ ...base, captureLocalDate: bad, captureTakenLocal: '07:30' });
    assert.equal(out.ok, false);
    assert.equal(inserts.length, 0);
  }
});

test('P2 positive control: real time, DST gap, drop date/window through the action', async () => {
  let a = await loadAction();
  assert.equal((await a.prepare({ ...base, captureTakenLocal: '07:30' })).ok, true);
  assert.equal(a.inserts[0].row.capture_taken_at, '2026-07-04T14:30:00.000Z');
  a = await loadAction();
  assert.equal((await a.prepare({ ...base, captureLocalDate: '2026-03-08', captureTakenLocal: '02:30' })).ok, false);
  a = await loadAction();
  assert.equal((await a.prepare({ ...base, surfDropId: DROP.id })).ok, true);
  assert.equal(a.inserts[0].row.capture_taken_at, null);
  a = await loadAction();
  assert.equal((await a.prepare({ ...base, surfDropId: DROP.id, captureLocalDate: '2026-07-05' })).ok, false);
  a = await loadAction();
  assert.equal((await a.prepare({ ...base, surfDropId: DROP.id, captureTakenLocal: '09:00' })).ok, false);
  assert.equal(a.inserts.length, 0);
});
