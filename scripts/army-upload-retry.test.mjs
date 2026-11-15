// Lane 4: retain every donor assertion through the candidate's adapted suite.
// This includes source/SQL checks; these are not database execution evidence.
import '../apps/web/scripts/owner-publication-correction.test.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const src = new URL('../apps/web/src/', import.meta.url);
const input = {
  file: { name: 'synthetic.jpg', type: 'image/jpeg', size: 100 },
  beachId: 'synthetic-beach', captureLocalDate: '2026-11-13',
  captureTakenLocal: '', submitForPublic: true,
};

// Run unchanged production modules. Only action/Storage/browser boundaries are
// mocked. No real bytes, browser decoder, HTTP, Auth, SQL or Storage are exercised.
async function harness({ publish, finalize, storage, duration = 20 } = {}) {
  const events = [];
  let serial = 0;
  const context = vm.createContext({
    console, setTimeout, clearTimeout,
    URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL() {} },
    document: { createElement() {
      events.push(['probe']);
      const video = { duration, removeAttribute() {}, load() {},
        set src(_value) { queueMicrotask(() => { events.push(['metadata']); video.onloadedmetadata?.(); }); },
      };
      return video;
    } },
  });
  const actions = {
    async prepareMediaUploadAction(value) {
      const mediaId = `saved-${++serial}`;
      events.push(['prepare', mediaId, value]);
      return { ok: true, mediaId, storagePath: `owner/${mediaId}` };
    },
    async finalizeMediaUploadAction({ mediaId }) {
      events.push(['finalize', mediaId]);
      return finalize ? finalize(mediaId) : { ok: true };
    },
    async requestMediaPublicationAction(mediaId) {
      events.push(['publish', mediaId]);
      return publish ? publish(mediaId) : { ok: true };
    },
    async markMediaUploadFailedAction(mediaId) { events.push(['failed', mediaId]); },
  };
  const bindings = {
    '@/app/actions/studio': actions,
    '@/lib/supabase/client': { createClient: () => ({ storage: { from: bucket => ({
      async upload(path, file, options) {
        events.push(['upload', path, bucket, options]);
        return storage ? storage(path, file) : { error: null };
      },
    }) } }) },
  };
  async function load(path) {
    const loaded = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL(path, src), 'utf8')), { context });
    await loaded.link(async name => {
      if (name === '@/lib/media/upload-rules') return load('lib/media/upload-rules.ts');
      const values = bindings[name];
      assert.ok(values, `Unexpected production dependency: ${name}`);
      return new vm.SyntheticModule(Object.keys(values), function () {
        for (const [key, value] of Object.entries(values)) this.setExport(key, value);
      }, { context });
    });
    return loaded;
  }
  const client = await load('lib/media/upload-client.ts'); await client.evaluate();
  const queue = await load('lib/media/bulk-queue.ts'); await queue.evaluate();
  return { events, upload: client.namespace.uploadPrivateMediaFile, queue: queue.namespace.runBulkUploadJobs };
}

// Execute the same saved-state decision used by both callers, unchanged.
// Extract non-JSX production declarations, as in the inherited donor adapter.
// No safety decision is mocked or reimplemented here.
async function callerSavedState() {
  const single = readFileSync(new URL('components/studio/single-upload-form.tsx', src), 'utf8');
  const start = single.indexOf('type UploadFailure =');
  const end = single.indexOf('type UnresolvedUpload =');
  assert.ok(start >= 0 && end > start, 'single saved-state declaration boundaries');
  const context = vm.createContext({});
  const helpers = new vm.SourceTextModule(stripTypeScriptTypes(single.slice(start, end)), { context });
  await helpers.link(name => { throw Error(`Unexpected helper import: ${name}`); });
  await helpers.evaluate();
  const bulk = readFileSync(new URL('components/studio/bulk-upload-queue.tsx', src), 'utf8');
  const bulkStart = bulk.indexOf('function savedStateOf(');
  const bulkEnd = bulk.indexOf('type BulkUploadQueueProps =');
  assert.ok(bulkStart >= 0 && bulkEnd > bulkStart, 'bulk failure consumer declaration boundaries');
  const consumer = new vm.SourceTextModule(
    'import { nextSavedUploadState, savedUploadMessage } from "single-helpers";\n' +
    stripTypeScriptTypes(bulk.slice(bulkStart, bulkEnd)) + '\nexport { failedItem };', { context });
  await consumer.link(name => { assert.equal(name, 'single-helpers'); return helpers; });
  await consumer.evaluate();
  return { next: helpers.namespace.nextSavedUploadState, failedItem: consumer.namespace.failedItem };
}

async function lostTransferOutcome() {
  const h = await harness({ storage: async () => { throw Error('synthetic lost Storage acknowledgement'); } });
  let result;
  await h.queue({ jobs: [{ id: 'photo' }], concurrency: 1,
    upload: () => h.upload(input), onItemResult: (_job, value) => { result = value; },
  });
  return result;
}

function assertNoSavedByteStage(stage) {
  assert.notEqual(stage, 'finalize', 'unknown transfer must not authorize finalization');
  assert.notEqual(stage, 'publication', 'unknown transfer must not authorize publication');
}

// Deliberate behavioral RED: a mocked accepted PUT with lost acknowledgement
// currently becomes an unstructured queue failure, dropping the reserved ID.
// Do not infer actual Storage acceptance from the mock or invent a resume stage.
test('lane4 RED: bulk lost Storage acknowledgement retains reserved identity for recovery', async () => {
  const h = await harness({ storage: async () => { throw Error('synthetic lost Storage acknowledgement'); } });
  let result;
  let settled = 0;
  await h.queue({ jobs: [{ id: 'photo' }], concurrency: 1,
    upload: () => h.upload(input), onItemResult: (_job, value) => { result = value; }, onSettled: () => settled++,
  });
  assert.equal(result.ok, false);
  assert.equal(settled, 1);
  assert.equal(h.events.filter(([event]) => event === 'upload').length, 1);
  assert.equal(h.events.filter(([event]) => event === 'finalize' || event === 'publish' || event === 'failed').length, 0);
  assertNoSavedByteStage(result.stage);
  assert.equal(result.publication, undefined, 'unknown transfer has no publication outcome');
  const callers = await callerSavedState();
  assertNoSavedByteStage(callers.next(undefined, result)?.stage);
  assertNoSavedByteStage(callers.failedItem({ id: 'photo', file: input.file, status: 'uploading' }, result).savedStage);
  assert.equal(result.mediaId, 'saved-1', 'lost PUT acknowledgement must retain the reserved asset ID; outcome remains unknown');
});

for (const mode of ['returned failure', 'lost acknowledgement']) {
  test(`lane4 mixed bulk: ${mode} retries only the saved publication and preserves siblings`, async () => {
    let attempt = 0;
    const h = await harness({ publish: async id => {
      if (id === 'saved-1' && ++attempt === 1) {
        if (mode === 'lost acknowledgement') throw Error('synthetic lost publication acknowledgement');
        return { ok: false, message: 'synthetic publication refusal or transport error' };
      }
      return { ok: true };
    } });
    const results = new Map();
    let settled = 0;
    const jobs = [
      { id: 'retry', input },
      { id: 'private', input: { ...input, submitForPublic: false } },
      { id: 'invalid', input: { ...input, file: { ...input.file, type: 'text/plain' } } },
      { id: 'video', input: { ...input, file: { ...input.file, type: 'video/mp4', name: 'synthetic.mp4' } } },
    ];
    const run = jobs => h.queue({ jobs, concurrency: 2,
      upload: job => h.upload(job.input),
      onItemResult: (job, result) => results.set(job.id, result), onSettled: () => settled++,
    });
    await run(jobs);
    const retry = results.get('retry');
    assert.equal(retry.ok, false); assert.equal(retry.stage, 'publication');
    assert.equal(retry.publication, 'unknown'); assert.equal(retry.mediaId, 'saved-1');
    assert.doesNotMatch(retry.message, /saved privately|not public/i);
    assert.equal(results.get('private').publication, 'private');
    assert.equal(results.get('video').publication, 'published');
    assert.equal(results.get('invalid').stage, 'validation');
    assert.equal(results.get('invalid').mediaId, undefined);
    const siblings = ['private', 'invalid', 'video'].map(id => results.get(id));
    const before = h.events.length;
    // Poison the retry file to prove reuse bypasses MIME/size/decoder/reservation.
    await run([{ id: 'retry', input: { ...input, savedMediaId: retry.mediaId,
      file: { name: 'unreadable', type: 'text/plain', size: 0 } } }]);
    assert.equal(results.get('retry').publication, 'published');
    assert.deepEqual(h.events.slice(before), [['publish', 'saved-1']]);
    assert.deepEqual(['private', 'invalid', 'video'].map(id => results.get(id)), siblings);
    assert.equal(settled, 2);
    assert.equal(h.events.filter(([event]) => event === 'prepare').length, 3);
    assert.equal(h.events.filter(([event]) => event === 'upload').length, 3);
    assert.equal(h.events.filter(([event]) => event === 'finalize').length, 3);
    for (const [, , metadata] of h.events.filter(([event]) => event === 'prepare')) {
      assert.equal(metadata.captureTakenLocal, '');
      assert.equal(metadata.captureLocalDate, input.captureLocalDate);
      assert.equal(metadata.beachId, input.beachId);
    }
    for (const [, , bucket, options] of h.events.filter(([event]) => event === 'upload')) {
      assert.equal(bucket, 'media-private'); assert.equal(options.upsert, false);
    }
  });
}

test('lane4 preflight order: image skips decode; video decodes before reservation; oversized video never decodes', async () => {
  const photo = await harness(); await photo.upload(input);
  assert.deepEqual(photo.events.map(([event]) => event), ['prepare', 'upload', 'finalize', 'publish']);
  const video = await harness();
  const clip = { ...input, file: { name: 'synthetic.mp4', type: 'video/mp4', size: 100 } };
  assert.equal((await video.upload(clip)).ok, true);
  assert.deepEqual(video.events.map(([event]) => event), ['probe', 'metadata', 'prepare', 'upload', 'finalize', 'publish']);
  const tooLarge = await harness();
  assert.equal((await tooLarge.upload({ ...clip, file: { ...clip.file, size: 52_428_801 } })).stage, 'validation');
  assert.deepEqual(tooLarge.events, []);
  const tooLong = await harness({ duration: 20.001 });
  assert.equal((await tooLong.upload(clip)).stage, 'validation');
  assert.deepEqual(tooLong.events.map(([event]) => event), ['probe', 'metadata']);
});

// In-memory counterexample to an ID-only would-be fix. Product source is never
// patched. These remain RED when the real helper defaults absent stage to
// publication: retaining the ID alone must not satisfy the recovery contract.
for (const caller of ['single', 'bulk']) {
  test(`lane4 c1 RED: ID-only lost-transfer fixture cannot become ${caller} publication/finalize retry`, async () => {
    const result = await lostTransferOutcome();
    const before = { ...result };
    const idOnly = { ok: false, message: result.message, mediaId: 'saved-1' };
    assert.equal(idOnly.ok, false);
    assert.equal(idOnly.mediaId, 'saved-1');
    assert.equal(idOnly.stage, undefined);
    assertNoSavedByteStage(idOnly.stage);
    assert.equal(idOnly.publication, undefined);
    const callers = await callerSavedState();
    const stage = caller === 'single'
      ? callers.next(undefined, idOnly)?.stage
      : callers.failedItem({ id: 'photo', file: input.file, status: 'uploading' }, idOnly).savedStage;
    assert.deepEqual({ ...result }, before, 'counterexample must not mutate the original outcome');
    assertNoSavedByteStage(stage);
  });
}

for (const stage of ['finalize', 'publication']) {
  test(`lane4 c1 positive control: real saved ${stage} failure remains retryable in both consumers`, async () => {
    const loseAck = async () => { throw Error(`synthetic ${stage} acknowledgement loss`); };
    const h = await harness(stage === 'finalize' ? { finalize: loseAck } : { publish: loseAck });
    const result = await h.upload(input);
    assert.equal(result.ok, false);
    assert.equal(result.mediaId, 'saved-1');
    assert.equal(result.stage, stage);
    const callers = await callerSavedState();
    const single = callers.next(undefined, result);
    const bulk = callers.failedItem({ id: 'photo', file: input.file, status: 'uploading' }, result);
    assert.equal(single.mediaId, 'saved-1'); assert.equal(single.stage, stage); assert.equal(single.uncertain, true);
    assert.equal(bulk.savedMediaId, 'saved-1'); assert.equal(bulk.savedStage, stage); assert.equal(bulk.uncertain, true);
  });
}
