// State-machine tests for src/lib/explain/engine.ts (the request queue behind explainService), with a fake native
// module. Loaded from tools/explain.test.mjs, so `npm test` runs it too.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

import * as X from '../src/lib/explain/core.ts';
import * as E from '../src/lib/explain/engine.ts';
import * as F from './fixtures/explain.mjs';

const flush = () => new Promise((r) => setImmediate(r));

/** Every service test runs on mocked setTimeout, so guard timers of unsettled fake calls never hold the process. */
function svcTest(name, fn) {
  test(name, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try { await fn(); } finally { mock.timers.reset(); }
  });
}
const ex = (name) => X.spotTemplate(F.lookSpot, { source: 'object', objectName: name, index: 1 });

function fakeGlint({ installed = true } = {}) {
  const listeners = { onAiToken: new Set(), onAiState: new Set(), onAiDownload: new Set() };
  const g = {
    calls: [], cancelled: [], listeners,
    status: {
      supported: true, state: 'idle', modelId: null, downloading: null, stuck: false, lastError: null,
      models: [{ id: 'lfm25-350m-q8', name: 'Fast', installed, recommended: true, gpu: false, fewShot: true }],
    },
    aiStatus: () => g.status,
    aiBudget: () => ({ ok: true, reason: 'ok' }),
    aiGenerate: (req) => new Promise((resolve, reject) => g.calls.push({ req, resolve, reject })),
    aiCancel: (id) => g.cancelled.push(id),
    aiTrace: () => {},
    addListener: (name, cb) => { listeners[name].add(cb); return { remove: () => listeners[name].delete(cb) }; },
    emit: (name, e) => [...listeners[name]].forEach((cb) => cb(e)),
  };
  return g;
}

function setup(opts) {
  const glint = fakeGlint(opts);
  const app = { active: false, onActive: [] };
  let t = 1000;
  const svc = E.createExplainService({
    glint,
    core: X,
    settings: () => ({ aiExplain: true, aiModel: null, aiGpu: false }),
    onAppActive: (cb) => app.onActive.push(cb),
    isAppActive: () => app.active,
    onSessionCleared: () => {},
    now: () => (t += 1),
  });
  return { glint, app, svc };
}

/** Subscribes and records every state. */
function watch(svc, e) {
  const seen = [];
  const stop = svc.request(e, (s) => seen.push(s));
  return { seen, stop, last: () => seen[seen.length - 1] };
}

const ok = (call, text) => call.resolve({
  requestId: call.req.requestId, text, finish: 'stop', modelId: call.req.modelId, backend: 'CPU',
  firstTokenMs: 100, decodeTokPerSec: 10, outputChunks: 20,
});
const cancelled = (call) => ok({ ...call, resolve: (r) => call.resolve({ ...r, finish: 'cancelled', text: '' }) }, '');

svcTest('service: model text replaces the template after validate, and the cache answers next time', async () => {
  const { glint, svc } = setup();
  const a = ex('Desk lamp');
  const w = watch(svc, a);
  assert.equal(w.seen[0].status, 'loading');
  assert.equal(w.seen[0].text, a.text, 'the template is shown at once');
  assert.equal(glint.calls.length, 1);
  ok(glint.calls[0], a.text);
  await flush();
  assert.equal(w.last().status, 'done');
  assert.equal(w.last().source, 'model');
  const again = watch(svc, a);
  assert.equal(again.last().status, 'cached');
  assert.equal(glint.calls.length, 1, 'no second generation');
});

svcTest('service: an invalid answer falls back to the template', async () => {
  const { glint, svc } = setup();
  const a = ex('Desk lamp');
  const w = watch(svc, a);
  ok(glint.calls[0], 'The room is safe. There are no cameras. Relax.');
  await flush();
  assert.equal(w.last().status, 'fallback');
  assert.equal(w.last().text, a.text);
});

svcTest('service: two subscribers with the same facts share one job', async () => {
  const { glint, svc } = setup();
  const a = ex('Desk lamp');
  const w1 = watch(svc, a), w2 = watch(svc, ex('Desk lamp'));
  assert.equal(glint.calls.length, 1);
  ok(glint.calls[0], a.text);
  await flush();
  assert.equal(w1.last().status, 'done');
  assert.equal(w2.last().status, 'done');
  // one leaving does not cancel the other
  const w3 = watch(svc, ex('Shelf')), w4 = watch(svc, ex('Shelf'));
  w3.stop();
  assert.equal(glint.cancelled.length, 0);
  ok(glint.calls[1], ex('Shelf').text);
  await flush();
  assert.equal(w4.last().status, 'done');
});

svcTest('service: abandon while loading keeps the slot until native settles (M6), stale updates are ignored', async () => {
  const { glint, svc } = setup();
  const w = watch(svc, ex('Desk lamp'));
  const n = w.seen.length;
  w.stop();
  assert.equal(glint.cancelled.length, 1, 'the running request is cancelled');
  const b = watch(svc, ex('Shelf'));
  assert.equal(glint.calls.length, 1, 'the next one waits for the slot');
  assert.equal(b.last().status, 'queued');
  glint.emit('onAiToken', { requestId: glint.calls[0].req.requestId, text: 'This point acts like a lens. It', tokens: 8 });
  cancelled(glint.calls[0]);
  await flush();
  assert.equal(w.seen.length, n, 'no update after unsubscribe');
  assert.equal(glint.calls.length, 2, 'the pending request starts once native settled');
  assert.ok(glint.calls[1].req.prompt.includes('“Shelf”'));
});

svcTest('service: a newer request takes the pending slot; the older keeps its template', async () => {
  const { glint, svc } = setup();
  watch(svc, ex('Desk lamp'));
  const b = watch(svc, ex('Shelf'));
  const c = watch(svc, ex('Mirror'));
  assert.equal(b.last().status, 'skipped');
  assert.equal(b.last().text, ex('Shelf').text);
  assert.equal(c.last().status, 'queued');
  ok(glint.calls[0], ex('Desk lamp').text);
  await flush();
  assert.equal(glint.calls.length, 2);
  assert.ok(glint.calls[1].req.prompt.includes('“Mirror”'));
});

svcTest('service: cancelled -> paused, resumed when the app comes back (M13)', async () => {
  const { glint, app, svc } = setup();
  const w = watch(svc, ex('Desk lamp'));
  cancelled(glint.calls[0]);
  await flush();
  assert.equal(w.last().status, 'paused');
  assert.equal(glint.calls.length, 1, 'no retry while in the background');
  app.active = true;
  app.onActive.forEach((cb) => cb());
  assert.equal(glint.calls.length, 2);
  assert.equal(w.last().status, 'loading');
});

svcTest('service: a pause that settles with the app already in front retries once (fixer finding 8)', async () => {
  const { glint, app, svc } = setup();
  app.active = true;
  const w = watch(svc, ex('Desk lamp'));
  cancelled(glint.calls[0]);
  await flush();
  assert.equal(w.last().status, 'paused');
  mock.timers.tick(E.RESUME_MS);
  assert.equal(glint.calls.length, 2, 'retried without an AppState change');
  cancelled(glint.calls[1]);
  await flush();
  mock.timers.tick(E.RESUME_MS * 4);
  assert.equal(glint.calls.length, 2, 'no loop when it is cancelled again at once');
  assert.equal(w.last().status, 'paused');
});

svcTest('service: the JS guard falls back, then frees the slot if native never settles', async () => {
  const { glint, svc } = setup();
  const w = watch(svc, ex('Desk lamp'));
  const b = watch(svc, ex('Shelf'));
  mock.timers.tick(E.GUARD_MS);
  assert.equal(w.last().status, 'fallback');
  assert.equal(w.last().detail, 'timeout');
  assert.equal(glint.cancelled.length, 1);
  assert.equal(glint.calls.length, 1, 'still waiting for native');
  mock.timers.tick(E.RELEASE_MS);
  assert.equal(glint.calls.length, 2, 'the slot is released');
  assert.equal(b.last().status, 'loading');
  ok(glint.calls[0], ex('Desk lamp').text); // a late answer changes nothing
  await flush();
  assert.equal(w.last().status, 'fallback');
});

svcTest('service: a finished download asks again for cards that showed no-model (fixer finding 9)', async () => {
  const { glint, svc } = setup({ installed: false });
  const w = watch(svc, ex('Desk lamp'));
  assert.equal(w.last().status, 'no-model');
  glint.emit('onAiDownload', { modelId: 'lfm25-350m-q8', state: 'downloading', bytes: 1, total: 10 });
  assert.equal(glint.calls.length, 0);
  glint.status.models[0].installed = true;
  glint.emit('onAiDownload', { modelId: 'lfm25-350m-q8', state: 'done', bytes: 10, total: 10 });
  assert.equal(glint.calls.length, 1);
  assert.equal(w.last().status, 'loading');
  // a card that left in the meantime is not asked again
  const gone = setup({ installed: false });
  const v = watch(gone.svc, ex('Shelf'));
  v.stop();
  gone.glint.status.models[0].installed = true;
  gone.glint.emit('onAiDownload', { modelId: 'lfm25-350m-q8', state: 'done', bytes: 10, total: 10 });
  assert.equal(gone.glint.calls.length, 0);
});

svcTest('service: a warm phone skips it, and "Try again" or coming back asks again (it used to stay that way)', async () => {
  const { glint, app, svc } = setup();
  let budget = { ok: false, reason: 'thermal' };
  glint.aiBudget = () => budget;
  const w = watch(svc, ex('Desk lamp'));
  assert.deepEqual([w.last().status, w.last().detail, w.last().text], ['skipped', 'Phone is warm', ex('Desk lamp').text]);
  budget = { ok: false, reason: 'power_save' };
  svc.retry();
  assert.deepEqual([w.last().status, w.last().detail], ['skipped', 'Battery saver is on'], 'still not: it says why now');
  budget = { ok: true, reason: 'ok' };
  svc.retry();
  assert.equal(w.last().status, 'loading');
  svc.retry();
  assert.equal(glint.calls.length, 1, 'one that is running is not asked twice');
  ok(glint.calls[0], ex('Desk lamp').text);
  await flush();
  assert.equal(w.last().source, 'model');

  budget = { ok: false, reason: 'thermal' };
  const b = watch(svc, ex('Shelf'));
  const gone = watch(svc, ex('Mirror'));
  gone.stop();
  budget = { ok: true, reason: 'ok' };
  app.onActive.forEach((cb) => cb());
  assert.equal(b.last().status, 'loading', 'also when the app comes back to the front');
  assert.equal(glint.calls.length, 2, 'a card that left is not asked again');
});

svcTest('service: a failure is only tried again when the user asks', async () => {
  const { glint, app, svc } = setup();
  const w = watch(svc, ex('Desk lamp'));
  glint.calls[0].reject(Object.assign(new Error('no'), { code: 'E_AI_LOAD' }));
  await flush();
  assert.equal(w.last().status, 'error');
  app.onActive.forEach((cb) => cb());
  assert.equal(glint.calls.length, 1);
  svc.retry();
  assert.equal(glint.calls.length, 2);
  assert.equal(w.last().status, 'loading');
});
