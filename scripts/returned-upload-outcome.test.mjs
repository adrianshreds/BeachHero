import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const src = new URL('../apps/web/src/', import.meta.url);
const input = {
  file: { name: 'synthetic.jpg', type: 'image/jpeg', size: 100 },
  beachId: 'synthetic-beach', captureLocalDate: '2026-11-13',
  captureTakenLocal: '', submitForPublic: false,
};

// Minimal VM pattern from the frozen army-upload-retry suite. Production
// client, queue and validation execute unchanged; only external boundaries
// are synthetic. No SDK, backend, bytes, identity or access policy is tested.
async function harness(error = null) {
  const events = [];
  const context = vm.createContext({});
  const actions = {
    async prepareMediaUploadAction(metadata) {
      events.push(['prepare', metadata]);
      return { ok: true, mediaId: 'reserved-1', storagePath: 'owner/reserved-1' };
    },
    async finalizeMediaUploadAction({ mediaId }) {
      events.push(['finalize', mediaId]);
      return { ok: true };
    },
    async requestMediaPublicationAction(mediaId) {
      events.push(['publish', mediaId]);
      return { ok: true };
    },
    async markMediaUploadFailedAction(mediaId) {
      events.push(['markfailed', mediaId]);
    },
  };
  const bindings = {
    '@/app/actions/studio': actions,
    '@/lib/supabase/client': { createClient: () => ({ storage: {
      from: bucket => ({
        async upload(path, file, options) {
          events.push(['upload', bucket, path, file, options]);
          // Returned object, never a thrown acknowledgement fixture. The
          // upstream 500 supplies no trustworthy object-existence outcome.
          return { data: null, error };
        },
        async remove(paths) { events.push(['cleanup', paths]); return { error: null }; },
      }),
    } }) },
  };
  async function load(path) {
    const module = new vm.SourceTextModule(
      stripTypeScriptTypes(readFileSync(new URL(path, src), 'utf8')), { context });
    await module.link(name => {
      if (name === '@/lib/media/upload-rules') return load('lib/media/upload-rules.ts');
      const values = bindings[name];
      assert.ok(values, `Unexpected production dependency: ${name}`);
      return new vm.SyntheticModule(Object.keys(values), function () {
        for (const [key, value] of Object.entries(values)) this.setExport(key, value);
      }, { context });
    });
    return module;
  }
  const client = await load('lib/media/upload-client.ts');
  await client.evaluate();
  const queue = await load('lib/media/bulk-queue.ts');
  await queue.evaluate();
  return { events, async run(value) {
    const results = [];
    let settled = 0;
    await queue.namespace.runBulkUploadJobs({
      jobs: [{ id: 'synthetic-job' }], concurrency: 1,
      upload: () => client.namespace.uploadPrivateMediaFile(value),
      // Assertions stay outside callbacks: the real queue catches callback errors.
      onItemResult: (job, result) => results.push({ id: job.id, result }),
      onSettled: () => settled++,
    });
    assert.equal(settled, 1);
    assert.equal(results.length, 1);
    assert.equal(results[0].id, 'synthetic-job');
    return results[0].result;
  } };
}

function assertEligibleTransfer(events) {
  assert.deepEqual(events.slice(0, 2).map(([name]) => name), ['prepare', 'upload']);
  assert.equal(events.filter(([name]) => name === 'prepare').length, 1);
  assert.equal(events.filter(([name]) => name === 'upload').length, 1);
  assert.equal(events[0][1].beachId, input.beachId);
  assert.equal(events[0][1].captureLocalDate, input.captureLocalDate);
  assert.equal(events[0][1].captureTakenLocal, '');
  assert.equal(events[1][1], 'media-private');
  assert.equal(events[1][2], 'owner/reserved-1');
  assert.equal(events[1][3], input.file);
  assert.equal(events[1][4].upsert, false);
}

test('control: actual preflight denies unsupported MIME before reservation', async () => {
  const h = await harness();
  const result = await h.run({ ...input, file: { ...input.file, type: 'text/plain' } });
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'validation');
  assert.equal(result.mediaId, undefined);
  assert.deepEqual(h.events, []);
});

test('control: actual eligible private pipeline uploads and finalizes once', async () => {
  const h = await harness();
  const result = await h.run(input);
  assertEligibleTransfer(h.events);
  assert.equal(h.events[0][1].intendedVisibility, 'private');
  assert.deepEqual(h.events.map(([name]) => name), ['prepare', 'upload', 'finalize']);
  assert.deepEqual(h.events[2], ['finalize', 'reserved-1']);
  assert.equal(result.ok, true);
  assert.equal(result.mediaId, 'reserved-1');
  assert.equal(result.publication, 'private');
});

test('returned opaque Storage 500 retains reserved ID and unknown transfer without unsafe follow-up', async t => {
  const h = await harness({ statusCode: '500', message: 'Opaque upstream error' });
  // Even explicit publication intent cannot establish upload success.
  const result = await h.run({ ...input, submitForPublic: true });
  assertEligibleTransfer(h.events);
  assert.equal(h.events[0][1].intendedVisibility, 'public');
  t.diagnostic(JSON.stringify({ events: h.events, result }));
  // Aggregate the identity and side-effect violations so the initial failure
  // exposes both, after proving an eligible prepare + upload actually occurred.
  assert.deepEqual({
    ok: result.ok, mediaId: result.mediaId,
    operations: h.events.map(([name]) => name),
  }, {
    ok: false, mediaId: 'reserved-1', operations: ['prepare', 'upload'],
  }, 'unresolved returned error must retain reservation; no markfailed, finalize, publish, cleanup or reupload');
  // Honest uncertainty wording needs manual source/UI review, not synonym or
  // word-ban regexes. Keep a usable message and the structural outcome guards.
  assert.equal(typeof result.message, 'string');
  assert.ok(result.message.trim().length > 0, 'upload result needs a nonempty message');
  assert.notEqual(result.stage, 'validation');
  assert.notEqual(result.stage, 'finalize');
  assert.notEqual(result.stage, 'publication');
  assert.equal(result.publication, undefined);
  assert.equal(result.finalization, undefined);
});
