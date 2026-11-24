import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

// Offline boundary tests: real actions, guards, profile, role and media helpers.
// Auth identities, query results and RPC replies are fixtures, never JWT/RLS proof.
const ID = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const SRC = new URL('../apps/web/src/', import.meta.url);
const plain = value => JSON.parse(JSON.stringify(value));
const form = values => { const f = new FormData(); for (const [k, v] of Object.entries(values)) f.set(k, v); return f; };
const input = { beachId: 'beach', mimeType: 'image/jpeg', sizeBytes: 100, captureLocalDate: '2026-10-01' };

async function harness(options = {}) {
  const calls = [];
  const media = { id: ID, photographer_id: OWNER, storage_path: `${OWNER}/2026/${ID}.jpg`, storage_bucket: 'media-private', status: 'uploading', ...options.media };
  const user = options.signedOut ? null : { id: OWNER, is_anonymous: !!options.anonymous };
  const client = {
    auth: { getUser: async () => { calls.push({ type: 'auth' }); return { data: { user }, error: null }; } },
    from(table) {
      const q = { type: 'query', table, operation: 'select', filters: [] };
      const result = () => {
        calls.push(plain(q));
        if (q.operation !== 'select') return { data: null, error: null };
        if (table === 'profiles') return { data: options.missingProfile ? null : { id: OWNER }, error: options.profileError ? { message: 'unavailable' } : null };
        if (table === 'user_roles') return { data: (options.roles ?? []).map(role => ({ role })), error: null };
        if (table === 'beaches') {
          const beach = { id: 'beach', timezone: 'UTC', name: 'Fixture beach', is_public: true };
          return { data: q.filters.every(([key, value]) => beach[key] === value) ? beach : null, error: null };
        }
        if (table === 'surf_drops') return { data: { id: ID, photographer_id: OTHER, beach_id: 'beach' }, error: null };
        if (table === 'media_assets') {
          if (options.mediaError) return { data: null, error: options.mediaError };
          // This is query-filter emulation, NOT RLS. Foreign rows are otherwise visible
          // so finalize's explicit owner check must actually reject them.
          const matches = q.filters.every(([key, value]) => media[key] === value);
          return { data: matches ? media : null, error: null };
        }
        if (table === 'owner_media_publications') return { data: null, error: null };
        throw Error(`Unexpected fixture table: ${table}`);
      };
      const chain = {
        select(columns) { q.columns = columns; return this; },
        eq(key, value) { q.filters.push([key, value]); return this; },
        insert(value) { q.operation = 'insert'; q.value = plain(value); return this; },
        delete() { q.operation = 'delete'; return this; },
        maybeSingle: async () => result(),
        then(resolve, reject) { return Promise.resolve().then(result).then(resolve, reject); },
      };
      return chain;
    },
    async rpc(name, args) {
      calls.push({ type: 'rpc', name, args: plain(args) });
      if (options.rpcReply) return options.rpcReply;
      return { data: name === 'public_media_eligible' ? false : ID, error: null };
    },
  };
  const context = vm.createContext({ console, FormData, crypto });
  const cache = new Map();
  const bindings = {
    '@/lib/supabase/server': { createClient: async () => client },
    'next/cache': { revalidatePath: path => calls.push({ type: 'revalidate', path }) },
    'next/navigation': { redirect: path => { throw new Error(`REDIRECT:${path}`); } },
    // HERO-80: the service-role client is only for video duration records;
    // these photo/ownership fixtures must never reach it.
    '@/lib/supabase/admin': { createAdminClient: () => { throw new Error('ownership fixtures must not use the service role'); } },
    // TES-3: hide moves the private file with the service role; the triage
    // and guard fixtures here never hide, so any call is a failure.
    '@/lib/media/hidden-media-storage': { secureHiddenMediaStorage: async () => { throw new Error('ownership fixtures must not secure hidden media'); } },
  };
  function moduleFor(url) {
    const key = url.href;
    if (cache.has(key)) return cache.get(key);
    const mod = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(url, 'utf8')), { context, identifier: key });
    cache.set(key, mod);
    return mod;
  }
  const linker = (specifier, parent) => {
    if (Object.hasOwn(bindings, specifier)) {
      const exports = bindings[specifier];
      return new vm.SyntheticModule(Object.keys(exports), function () { for (const [k, v] of Object.entries(exports)) this.setExport(k, v); }, { context });
    }
    if (!specifier.startsWith('@/') && !specifier.startsWith('.')) throw Error(`Unmocked external import: ${specifier}`);
    const path = specifier.startsWith('@/') ? new URL(specifier.slice(2), SRC) : new URL(specifier, parent.identifier);
    if (!path.pathname.endsWith('.ts')) path.pathname += '.ts';
    assert.ok(path.href.startsWith(SRC.href), 'loader stays inside production source');
    return moduleFor(path);
  };
  async function load(file) {
    const mod = moduleFor(new URL(file, SRC));
    if (mod.status === 'unlinked') await mod.link(linker);
    if (mod.status === 'linked') await mod.evaluate();
    return mod.namespace;
  }
  return { calls, load };
}
const rpcs = h => h.calls.filter(c => c.type === 'rpc');
const writes = h => h.calls.filter(c => c.type === 'query' && c.operation !== 'select');
const actions = {
  prepare: m => m.prepareMediaUploadAction(input),
  finalize: m => m.finalizeMediaUploadAction({ mediaId: ID }),
  publish: m => m.requestMediaPublicationAction(ID),
  retryCleanup: m => m.markMediaUploadFailedAction(ID),
  withdraw: m => m.keepMediaPrivateAction(ID),
};

for (const [name, invoke] of Object.entries(actions)) {
  for (const denied of ['signedOut', 'anonymous', 'missingProfile', 'profileError']) {
    test(`${name}: real guard refuses ${denied} before media access`, async () => {
      const h = await harness({ [denied]: true });
      const m = await h.load('app/actions/studio.ts');
      await assert.rejects(invoke(m), /REDIRECT:\/sign-in\?next=/);
      assert.equal(rpcs(h).length, 0);
      assert.equal(writes(h).length, 0);
      assert.equal(h.calls.some(c => ['media_assets', 'beaches', 'surf_drops'].includes(c.table)), false);
    });
  }
}

test('ordinary account without roles reserves private-bucket upload with optional time NULL', async () => {
  const h = await harness(); const m = await h.load('app/actions/studio.ts');
  const out = await m.prepareMediaUploadAction(input);
  assert.equal(out.ok, true);
  const row = writes(h)[0].value;
  assert.equal(row.photographer_id, OWNER);
  assert.equal(row.capture_taken_at, null);
  assert.equal(row.capture_local_date, input.captureLocalDate);
  assert.equal(row.moderation_status, 'pending');
  assert.equal(row.status, 'uploading');
  assert.equal(row.storage_bucket, 'media-private');
  assert.equal(row.visibility, 'private');
  assert.ok(row.storage_path.startsWith(`${OWNER}/`));
  assert.equal(out.storagePath, row.storage_path);
  assert.equal(rpcs(h).length, 0);
});
for (const change of [{ captureLocalDate: '' }, { beachId: '' }, { mimeType: 'text/html' }, { sizeBytes: 0 }]) {
  test(`invalid upload facts never reserve: ${JSON.stringify(change)}`, async () => {
    const h = await harness(); const m = await h.load('app/actions/studio.ts');
    assert.equal((await m.prepareMediaUploadAction({ ...input, ...change })).ok, false);
    assert.equal(writes(h).length, 0);
  });
}
test('foreign Surf Drop cannot receive own upload', async () => {
  const h = await harness(); const m = await h.load('app/actions/studio.ts');
  assert.equal((await m.prepareMediaUploadAction({ ...input, surfDropId: ID })).ok, false);
  assert.equal(writes(h).length, 0);
});
test('ordinary owner finalizes only via authoritative RPC', async () => {
  const h = await harness(); const m = await h.load('app/actions/studio.ts');
  assert.equal((await m.finalizeMediaUploadAction({ mediaId: ID })).ok, true);
  assert.deepEqual(rpcs(h), [{ type: 'rpc', name: 'finalize_media_upload', args: { p_media_id: ID } }]);
  assert.equal(writes(h).length, 0);
});
for (const media of [{ photographer_id: OTHER }, { storage_path: `${OTHER}/file.jpg` }, { storage_bucket: 'media-public' }, { status: 'ready' }, { status: 'removed' }]) {
  test(`finalize rejects incompatible reservation without RPC: ${JSON.stringify(media)}`, async () => {
    const h = await harness({ media }); const m = await h.load('app/actions/studio.ts');
    assert.equal((await m.finalizeMediaUploadAction({ mediaId: ID })).ok, false);
    assert.equal(rpcs(h).length, 0); assert.equal(writes(h).length, 0);
  });
}
test('retry cleanup carries every immutable-media guard predicate', async () => {
  const h = await harness(); const m = await h.load('app/actions/studio.ts');
  assert.equal((await m.markMediaUploadFailedAction(ID)).ok, true);
  assert.deepEqual(writes(h), [{ type: 'query', table: 'media_assets', operation: 'delete', filters: [['id', ID], ['photographer_id', OWNER], ['status', 'uploading'], ['moderation_status', 'pending'], ['storage_bucket', 'media-private']] }]);
  assert.equal(rpcs(h).length, 0);
});
for (const [action, rpc] of [['requestMediaPublicationAction', 'publish_owned_media'], ['keepMediaPrivateAction', 'withdraw_owned_media_publication']]) {
  test(`${action}: ordinary owner uses only scoped RPC`, async () => {
    const h = await harness(); const m = await h.load('app/actions/studio.ts');
    assert.equal((await m[action](ID)).ok, true);
    assert.deepEqual(rpcs(h), [{ type: 'rpc', name: rpc, args: { p_media_id: ID } }]);
    assert.equal(writes(h).length, 0);
  });
}
for (const reason of ['foreign owner', 'uploading', 'missing object', 'rejected', 'removed']) {
  test(`publication propagates simulated DB denial: ${reason}`, async () => {
    const h = await harness({ rpcReply: { data: null, error: { message: reason } } });
    const m = await h.load('app/actions/studio.ts');
    assert.equal((await m.requestMediaPublicationAction(ID)).ok, false);
    assert.equal(h.calls.some(c => c.type === 'revalidate'), false);
    assert.equal(writes(h).length, 0);
  });
}
test('publication malformed acknowledgment and invalid UUID never claim success', async () => {
  const h = await harness({ rpcReply: { data: OTHER, error: null } }); const m = await h.load('app/actions/studio.ts');
  assert.equal((await m.requestMediaPublicationAction('invalid')).ok, false);
  assert.equal(rpcs(h).length, 0);
  assert.equal((await m.requestMediaPublicationAction(ID)).ok, false);
});
for (const denied of ['signedOut', 'anonymous']) {
  test(`owner status refuses ${denied} without media query`, async () => {
    const h = await harness({ [denied]: true }); const m = await h.load('app/actions/owner-media-status.ts');
    assert.equal((await m.getOwnerMediaStatusAction(ID)).kind, 'denied');
    assert.equal(h.calls.some(c => c.type === 'query'), false); assert.equal(rpcs(h).length, 0);
  });
}
test('ordinary owner status is read-only and explicitly non-atomic', async () => {
  const h = await harness(); const m = await h.load('app/actions/owner-media-status.ts');
  const out = await m.getOwnerMediaStatusAction(ID);
  assert.deepEqual(plain(out), { kind: 'confirmed', mediaId: ID, upload: 'uploading', publication: { receipt: 'none', state: 'not_public' }, consistency: 'non_atomic' });
  assert.equal(writes(h).length, 0);
  assert.deepEqual(rpcs(h).map(c => c.name), ['public_media_eligible']);
  assert.ok(!JSON.stringify(out).includes('storage'));
});
for (const roles of [[], ['moderator']]) {
  test(`foreign owner status stays scoped with roles ${JSON.stringify(roles)}`, async () => {
    const h = await harness({ roles, media: { photographer_id: OTHER } }); const m = await h.load('app/actions/owner-media-status.ts');
    assert.equal((await m.getOwnerMediaStatusAction(ID)).kind, 'not_found');
    assert.deepEqual(h.calls.find(c => c.table === 'media_assets').filters, [['id', ID], ['photographer_id', OWNER]]);
    assert.equal(rpcs(h).length, 0);
  });
}
test('owner status propagates simulated missing-profile backend permission denial', async () => {
  const h = await harness({ missingProfile: true, mediaError: { code: '42501' } });
  const m = await h.load('app/actions/owner-media-status.ts');
  assert.equal((await m.getOwnerMediaStatusAction(ID)).kind, 'denied');
  assert.equal(rpcs(h).length, 0);
});
const reportForm = () => form({ media_id: ID, reason: 'privacy', details: 'Fixture report' });
test('ordinary report calls only submission RPC, never takedown', async () => {
  const h = await harness(); const m = await h.load('app/actions/media-report.ts');
  assert.equal((await m.submitMediaReportAction({}, reportForm())).ok, true);
  assert.deepEqual(rpcs(h), [{ type: 'rpc', name: 'submit_media_report', args: { p_media_id: ID, p_reason: 'privacy', p_details: 'Fixture report' } }]);
  assert.equal(writes(h).length, 0);
});
test('signed-out report refuses before RPC', async () => {
  const h = await harness({ signedOut: true }); const m = await h.load('app/actions/media-report.ts');
  assert.equal((await m.submitMediaReportAction({}, reportForm())).ok, false); assert.equal(rpcs(h).length, 0);
});
for (const kind of ['anonymous', 'missingProfile']) {
  test(`report propagates simulated ${kind} backend denial`, async () => {
    const h = await harness({ [kind]: true, rpcReply: { data: null, error: { message: 'authentication required' } } });
    const m = await h.load('app/actions/media-report.ts');
    assert.equal((await m.submitMediaReportAction({}, reportForm())).ok, false);
    assert.deepEqual(rpcs(h).map(c => c.name), ['submit_media_report']);
    assert.equal(writes(h).length, 0);
  });
}
for (const roles of [[], ['surfer'], ['photographer']]) {
  test(`real moderator guard denies ordinary roles ${JSON.stringify(roles)}`, async () => {
    const h = await harness({ roles }); const m = await h.load('app/actions/moderation-reports.ts');
    await assert.rejects(m.triageModerationReportAction({}, form({ report_id: ID, status: 'resolved' })), /REDIRECT:\/onboarding\/role/);
    assert.equal(rpcs(h).length, 0); assert.equal(writes(h).length, 0);
  });
}
test('moderator triage positive control calls audit RPC without takedown', async () => {
  const h = await harness({ roles: ['moderator'] }); const m = await h.load('app/actions/moderation-reports.ts');
  assert.equal((await m.triageModerationReportAction({}, form({ report_id: ID, status: 'resolved' }))).ok, true);
  assert.deepEqual(rpcs(h), [{ type: 'rpc', name: 'triage_moderation_report', args: { p_report_id: ID, p_status: 'resolved', p_notes: null } }]);
  assert.equal(writes(h).length, 0);
});
