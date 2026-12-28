// The Round 3 camera (src/r3/scan): one sweep at a time whatever the camera does, a whole room scan with the real store,
// every way to leave it, the close-up and its answer, and "Take me there". Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CLOSE_UP, FIND, GUIDE, ROUND, SCAN, WAY } from '../src/r3/data/copy.ts';
import { createDb } from '../src/r3/data/db.ts';
import { gapsOf } from '../src/r3/data/gaps.ts';
import { replayOf } from '../src/r3/data/replay.ts';
import { newScan, next, viewOf, wayToPlace } from '../src/r3/data/scanMachine.ts';
import { answerWords, closeUpPill, createCloseUp } from '../src/r3/scan/closeUp.ts';
import * as G from '../src/r3/scan/guide.ts';
import { offersDepth } from '../src/r3/scan/depth.ts';
import * as L from '../src/r3/scan/live.ts';
import { createRoomScan, LEAVE_PLAN } from '../src/r3/scan/roomScan.ts';
import { createSweepDriver, WAIT } from '../src/r3/scan/sweepDriver.ts';
import { createTarget } from '../src/r3/scan/target.ts';
import { readyPill, roomButton, roomPill } from '../src/r3/scan/words.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const tick = () => new Promise((r) => setTimeout(r, 0));
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);
const OK = { battery: 80, charging: false, freeBytes: 5e9, torch: true, orientation: true };
const ALL = Array.from({ length: 36 }, (_, i) => i);
const ARC = [0, 1, 2, 3, 4, 5, 6, 29, 30, 31, 32, 33, 34, 35];

// ---- one sweep at a time ----

function driver() {
  const time = fakeTime();
  const log = [];
  const d = createSweepDriver({ started: () => log.push('started'), lost: (w) => log.push(`lost ${w}`) }, time.after);
  const cam = (name = '', fail = false) => ({
    start: async () => { log.push(`start${name}`); if (fail) throw new Error('E_NOT_READY'); },
    finish: async () => { log.push('finish'); },
    cancel: async () => { log.push('cancel'); },
    skipPicture: async (all) => { log.push(all ? 'no picture' : 'not sharp'); },
  });
  return { d, log, time, cam };
}

test('driver: a sweep from start to result, and results that belong to nobody are refused', () => {
  const { d, log, cam } = driver();
  assert.equal(d.complete(), false);
  d.start(cam());
  d.state('metering');
  d.state('scanning');
  d.finish();
  d.state('analysing');
  assert.equal(d.phase(), 'analysing');
  d.error(); // the camera went away: the analysis doesn't need it
  assert.equal(d.complete(), true);
  assert.equal(d.complete(), false);
  assert.deepEqual(log, ['start', 'started', 'finish']);
});

test('driver: after a cancel the next one waits, so its "cancelled" isn’t taken for the new one', () => {
  const { d, log, time, cam } = driver();
  d.start(cam(1));
  d.cancel();
  d.start(cam(2));
  assert.deepEqual(log, ['start1', 'cancel']);
  d.state('metering'); // late, of the first
  d.state('cancelled');
  assert.deepEqual(log, ['start1', 'cancel', 'start2']);
  d.state('scanning');
  assert.equal(d.phase(), 'running');
  // the native side had nothing to cancel and says nothing
  d.cancel();
  d.start(cam(3));
  time.pass(WAIT.cancel);
  assert.equal(log.at(-1), 'start3');
});

test('driver: every way a sweep can die ends in one "lost"', async () => {
  const lost = (log) => log.filter((x) => x.startsWith('lost'));
  const run = (f) => { const x = driver(); x.d.start(x.cam()); f(x); return x; };
  // the camera says so
  let x = run(({ d }) => { d.state('scanning'); d.error(); d.state('cancelled'); d.error(); });
  assert.deepEqual([lost(x.log), x.d.phase()], [['lost camera'], 'idle']);
  // stopped by itself, reason told a moment later
  x = run(({ d, time }) => { d.state('scanning'); d.state('cancelled'); time.pass(WAIT.reason); time.pass(WAIT.analyse); });
  assert.deepEqual(lost(x.log), ['lost camera']);
  // asked to finish when it had already gone
  x = run(({ d }) => { d.state('scanning'); d.state('cancelled'); d.finish(); });
  assert.deepEqual(lost(x.log), ['lost camera']);
  // asked to finish and nothing ever came
  x = run(({ d, time }) => { d.state('scanning'); d.finish(); time.pass(WAIT.finish); });
  assert.deepEqual([lost(x.log), x.log.at(-2)], [['lost failed'], 'cancel']);
  // never got ready
  x = run(({ time }) => time.pass(WAIT.open));
  assert.deepEqual(lost(x.log), ['lost failed']);
  // the analysis never ended, and its late result is refused
  x = run(({ d, time }) => { d.state('scanning'); d.state('analysing'); time.pass(WAIT.analyse); });
  assert.deepEqual([lost(x.log), x.d.complete()], [['lost failed'], false]);
  // startScan rejected
  x = driver();
  x.d.start(x.cam('', true));
  await tick();
  assert.deepEqual(lost(x.log), ['lost camera']);
  // finish with nothing there: the scan must not wait for ever
  x = driver();
  x.d.finish();
  assert.deepEqual(lost(x.log), ['lost failed']);
});

test('driver: a scan that is thrown away waits for nothing, and an older native part still gets the old call', () => {
  const { d, log, cam } = driver();
  d.drop(); // nothing there
  d.start({ ...cam(1), dropPicture: async () => { log.push('dropped'); } });
  d.state('scanning');
  d.drop();
  assert.equal(log.includes('dropped'), false, 'only while the result is worked out');
  d.state('analysing');
  d.drop();
  assert.equal(log.at(-1), 'dropped');
  const old = driver();
  old.d.start(old.cam(1));
  old.d.state('scanning');
  old.d.state('analysing');
  old.d.drop();
  assert.equal(old.log.at(-1), 'no picture');
});

test('driver: a picture that nobody waits for doesn’t hold up the result', () => {
  const { d, log, cam } = driver();
  d.skipPicture(); // nothing there
  d.start(cam(1));
  d.state('scanning');
  d.skipPicture(); // it still runs: the picture is only made after it
  assert.deepEqual(log, ['start1', 'started']);
  d.state('analysing');
  d.skipPicture();
  assert.equal(log.at(-1), 'no picture');
  // the next sweep is asked for: the room keeps its picture, but not the part that takes long
  d.start(cam(2));
  assert.equal(log.at(-1), 'not sharp');
  assert.equal(d.complete(), true);
  d.next();
  assert.equal(log.at(-1), 'start2');
  // asked for before the first one has really ended
  d.state('scanning');
  d.finish();
  d.start(cam(3));
  assert.equal(log.at(-1), 'finish');
  d.state('analysing');
  assert.equal(log.at(-1), 'not sharp');
});

// ---- small helpers ----

test('speed: steady readings, a bunch after a pause, and the sensor coming back', () => {
  const s = L.createSpeed();
  let v = null;
  for (let t = 0; t <= 1000; t += 50) v = s({ t, bearing: 350 + t * 0.09, elevation: 0 }); // 90 a second, over north
  near(v, 90, 1);
  // 400 ms of nothing, then eight readings at once: never more than it was, so nobody "lost their place"
  for (let i = 1; i <= 8; i++) assert.ok(s({ t: 1400 + i, bearing: 350 + (1000 + i * 50) * 0.09, elevation: 0 }) <= 91);
  assert.equal(s({ t: 9000, bearing: 10, elevation: 0 }), null, 'no speed from before a gap');
  const up = L.createSpeed();
  up({ t: 0, bearing: 0, elevation: 80 });
  near(up({ t: 200, bearing: 90, elevation: 80 }), L.separation(0, 80, 90, 80) * 5, 0.1, 'near the ceiling a bearing is small');
});

test('marks: only what stays strong, quietly, and gone when it is not', () => {
  const m = L.createMarks();
  const at = (id, bearing, look = true) => ({ id, bearing, elevation: 0, look });
  const seen = () => m.marks().map((x) => x.bearing);
  assert.equal(m.see([at(0, 100), at(1, 20), at(2, 5, false)]), false);
  assert.deepEqual(seen(), [], 'once says nothing');
  assert.equal(m.see([at(0, 101), at(1, 20, false), at(2, 5, false)]), true);
  assert.deepEqual(seen(), [101], 'the other one was pushed out by a stronger one');
  assert.equal(m.see([at(0, 103), at(1, 20)]), false, 'it moves with the analysis and is not new');
  assert.deepEqual(seen(), [103]);
  const [{ n }] = m.marks();
  m.see([at(0, 103, false), at(1, 20)]);
  assert.deepEqual(seen(), [20], 'no longer strong: gone, and not counted');
  m.see([]);
  assert.deepEqual(seen(), []);
  // After a pause its numbers start again, and the same thing is the same mark
  m.see([at(0, 50)]); m.see([at(0, 50)]);
  m.newSweep();
  assert.deepEqual(seen(), [50]);
  const [before] = m.marks();
  assert.ok(before.n > n);
  m.see([at(7, 52)]);
  assert.equal(m.see([at(7, 52)]), false);
  assert.deepEqual(m.marks().map((x) => [x.n, x.bearing]), [[before.n, 52]]);
  m.clear();
  assert.deepEqual(seen(), []);
});

test('marks: one stop in a round, for a point that stayed strong and is still in the picture', () => {
  const m = L.createMarks();
  const list = [1, 2, 3, 4, 5].map((id) => ({ id, bearing: id * 40, elevation: 0, look: true }));
  const here = { bearing: 82, elevation: 0 };
  for (let i = 1; i < L.POINT.stopAfter; i++) { m.see(list); assert.equal(m.next(here), null, `${i} is not enough`); }
  m.see(list);
  assert.equal(m.next({ bearing: 100, elevation: 0 }), null, 'turned past: nobody is sent back');
  assert.equal(m.next(null), null);
  assert.deepEqual(m.next(here), { bearing: 80, elevation: 0 });
  assert.deepEqual(m.candidate(), { bearing: 80, elevation: 0 });
  m.see(list);
  assert.equal(m.next({ bearing: 120, elevation: 0 }), null, 'one');
  m.newSweep(); // the same round goes on after a pause
  for (let i = 0; i < 5; i++) m.see(list);
  assert.equal(m.next(here), null);
  m.clear(); // another place
  for (let i = 0; i < 5; i++) m.see(list);
  assert.ok(m.next(here));
  m.see(list.map((x) => ({ ...x, look: false })));
  assert.equal(m.candidate(), null);
});

test('progress is only made of real counts', () => {
  const w = (o) => L.workDone({ ...L.NO_WORK, ...o }, false);
  assert.equal(w({}), null);
  assert.equal(w({ windows: [0, 0] }), 0);
  near(w({ windows: [5, 10] }), 0.425, 1e-9);
  near(w({ windows: [10, 10], wantsPicture: true }), 0.65, 1e-9);
  near(w({ windows: [10, 10], picture: [2, 4], wantsPicture: true }), 0.75, 1e-9);
  near(L.workDone({ ...L.NO_WORK, photos: [1, 4] }, true), 0.8875, 1e-9);
  assert.ok(L.betterPicture(90, null) && L.betterPicture(360, 360) && L.betterPicture(280, 360) && !L.betterPicture(100, 200));
});

test('the liquid leaves alone what a later spot doesn’t need', () => {
  const place = { state: 'todo', startedAt: null, endedAt: null, coverage: new Array(72).fill(0), heading: null };
  let m = newScan('bedroom', [{ key: 'middle', ...place }, { key: 'place2', asked: { why: 'hidden', rel: 0, metres: 1 }, ...place }, { key: 'place3', asked: { why: 'own', rel: null, metres: null }, ...place }]);
  assert.equal(L.liquidCoverage(m).filter(Boolean).length, 0);
  m = { ...m, at: 1 };
  assert.equal(L.liquidCoverage(m).filter((v) => v === 0).length, 24); // 124 degrees
  assert.equal(L.liquidCoverage({ ...m, at: 2 }).filter((v) => v === 0).length, 72, 'added by hand: all of it');
});

// ---- a room scan with the real store ----

const spot = (id, relBearing, o = {}) => ({
  id, bearing: 0, relBearing, elevation: 5, score: 0.9, band: 'look_closer', windows: 3, lookWindows: 2, features: {}, reasons: [],
  cropLit: `lit${id}`, cropUnlit: `dark${id}`, cropGx: 30, cropGy: 120, ...o,
});

/** What the first turn could see: one part that is hidden straight ahead, or a smaller one 120 to the right of it as well. */
const hides = (...rels) => ({
  floor: -1.4, ceiling: null,
  slices: Array.from({ length: 72 }, (_, i) => {
    const k = rels.findIndex((rel) => Math.abs(((i * 5 + 2.5 - rel + 540) % 360) - 180) < 25 - 5 * rels.indexOf(rel));
    return k < 0 ? { wall: 2.5, hidden: 0, behind: null, seen: 1 } : { wall: 2.5, hidden: 0.8, behind: 1.5, seen: 1 };
  }),
});
const [ONE, TWO] = [hides(0), hides(0, 120)];

/** `layout`: comes with the result of each sweep, as from a phone that worked out distances */
async function room(o = {}) {
  const time = fakeTime();
  const memory = o.memory ?? new Memory();
  let n = o.from ?? 0;
  const db = createDb(memory, { now: time.now, newId: () => `id${++n}`, after: time.after, zone: () => ({ name: 'Asia/Kolkata', offsetMin: 330 }) });
  await db.open();
  if (o.placeId) await db.load(o.placeId);
  const log = [];
  const said = [];
  const dropped = [];
  let facing = { bearing: 100, elevation: 0 };
  const kind = o.kind ?? 'bedroom';
  const target = createTarget(db, { placeId: o.placeId ?? null, roomId: o.roomId ?? null, kind });
  const heading = (bearing) => ({ bearing, session: o.session ?? 's:1' });
  const scan = createRoomScan({
    db, target, heading, after: time.after, facing: () => facing,
    camera: (picture) => ({ start: async () => { log.push(picture ? 'start+picture' : 'start'); }, finish: async () => { log.push('finish'); }, cancel: async () => { log.push('cancel'); }, skipPicture: async (all) => { log.push(all ? 'no picture' : 'not sharp'); } }),
    fx: (name) => log.push(`fx ${name}`), say: (text, about, quiet) => said.push(about === 'find' ? quiet : text),
    dropPicture: async (id) => { dropped.push(id); }, left: (how) => log.push(`left ${how}`), notSaved: () => log.push('not saved'),
    about: { appVersion: '1', phoneModel: 'test' }, ...(o.depth ? { depth: o.depth } : {}),
  }, kind, o.saved, o.missed);
  let t = 0;
  const r = {
    scan, db, memory, time, log, said, dropped, target, m: () => scan.get().machine, face: (f) => { facing = f; },
    rec: () => { const p = db.getPlaces().places[0]; return p ? db.getPlace(p.id).rec : null; },
    open(bearing = 100) { scan.onState('metering'); scan.onState('scanning'); r.start = bearing; },
    views: (bins) => bins.forEach((bin) => scan.onView({ index: 0, count: 1, target: 0, bin, startBearing: r.start }, (t += 200))),
    result(bins, x = {}) {
      scan.onState('analysing');
      scan.onComplete({ scanId: 'n', views: bins.length, reason: 'done', room: true, roomResult: {
        spots: [], views: bins.length, coverage: ALL.map((i) => bins.includes(i)), startBearing: r.start, epoch: 1, error: null, ...(o.layout ? { layout: o.layout } : {}), ...x } });
    },
    sweep(bins, x, bearing) { r.open(bearing); r.views(bins); r.result(bins, x); },
    motion(dps, ms) { for (let i = 0; i < ms; i += 50) scan.send({ type: 'motion', dps, t: (t += 50) }); },
    live: (spots) => scan.onProgress({ roomSpots: spots, roomLook: spots.length, roomWindows: [1, 2] }, (t += 10)),
  };
  return r;
}

test('a whole room scan: place, spots, finds, photos and picture are on the phone at each step', async () => {
  const r = await room({ layout: TWO });
  assert.equal(r.db.getPlaces().places.length, 0, 'nothing is made before the scan begins');
  assert.equal(r.scan.start(OK), true);
  assert.deepEqual([r.rec().place.name, r.rec().place.type, r.rec().rooms[0].name, r.rec().scans[0].state], ['New place', 'other', 'Bedroom', 'running']);
  assert.ok(r.log.includes('start+picture'));
  r.sweep(ALL, { spots: [spot(0, 40), spot(1, -90, { band: 'uncertain', score: 0.5 })], pictureId: 'roompic.a' });
  // before the second place
  assert.deepEqual(r.rec().finds.map((f) => [f.label, f.verdict]), [['Glint 1', 'unsure'], ['Glint 2', 'unsure']], 'never "likely" from a sweep');
  assert.equal(r.rec().scans[0].spots[0].state, 'done');
  assert.deepEqual(r.rec().observations[0].direction, { rel: 40, elevation: 5, heading: { bearing: 100, session: 's:1' } });
  assert.deepEqual(r.rec().observations[0].cropAt, [30, 120]);
  assert.deepEqual([r.m().phase, r.rec().scans[0].spots.map((s) => [s.key, s.state])], ['moving', [['middle', 'done'], ['place2', 'todo']]]);
  assert.equal(r.said.at(-1), 'Behind something. Turn to the arrow and take about 2 steps.');
  await r.db.flush();
  assert.deepEqual([r.rec().rooms[0].pictureId, r.rec().rooms[0].pictureFrom.spotKey], ['roompic.a', 'middle']);
  assert.equal(r.rec().photos.length, 4);

  r.scan.send({ type: 'shutter' });
  assert.equal(r.log.at(-1), 'start', 'no picture from the other places');
  r.sweep(ARC);
  r.scan.send({ type: 'skip' });
  assert.equal(r.m().phase, 'building');
  assert.equal(r.rec().scans[0].state, 'done', 'saved before building');
  await r.db.flush();
  await tick();
  await tick();
  assert.deepEqual([r.m().phase, r.m().picture, r.m().outcome], ['done', true, 'finished']);
  assert.deepEqual(r.rec().scans[0].spots.map((s) => s.state), ['done', 'done', 'skipped']);
  r.scan.send({ type: 'back' });
  assert.equal(r.log.at(-1), 'left nothing');
  assert.deepEqual(r.dropped, []);
});

test('one turn that saw everything: that was the scan, and the result comes with its picture', async () => {
  const r = await room();
  r.scan.start(OK);
  r.open();
  r.views(ALL);
  assert.ok(L.endingScan(r.m()), 'nothing says that more will come');
  r.result(ALL, { spots: [spot(0, 40)], pictureId: 'roompic.a' });
  assert.equal(r.m().phase, 'building');
  await r.db.flush(); await tick(); await tick();
  assert.deepEqual([r.m().phase, r.m().picture, r.rec().scans[0].state, r.rec().scans[0].spots.length], ['done', true, 'done', 1]);
  assert.ok(r.said.includes(SCAN.roundDone));
});

test('a missed part: again from the same place, without a second picture; its finds have the same 0', async () => {
  const r = await room();
  r.scan.start(OK);
  r.sweep(ALL, { pictureId: 'roompic.a', coverage: ALL.map((i) => i < 20 || i > 25) });
  assert.deepEqual([r.m().phase, r.m().at, r.log.at(-1)], ['scanning', 0, 'start']);
  r.sweep([0, 1, 2, 3, 4, 5, 6, 7], { spots: [spot(0, 30)] }, 290);
  assert.equal(r.m().phase, 'building');
  assert.equal(r.rec().observations[0].direction.rel, -140);
  await r.db.flush(); await tick(); await tick();
  assert.deepEqual([r.rec().rooms[0].pictureId, r.said.includes(SCAN.missed)], ['roompic.a', true]);
});

test('the arrow to the next place goes when the phone lost its sense of direction meanwhile', async () => {
  let session = 's:1';
  const r = await room({ layout: ONE, get session() { return session; } });
  r.scan.start(OK);
  r.sweep(ALL);
  assert.deepEqual(wayToPlace(r.m()), { bearing: 100, session: 's:1' });
  assert.equal(roomButton(r.m()).hint, SCAN.tapArrow);
  r.scan.interrupt('hidden');
  session = 's:2';
  r.scan.send({ type: 'shutter' });
  assert.deepEqual([r.m().phase, wayToPlace(r.m()), roomButton(r.m()).hint], ['moving', null, SCAN.tapThere]);
  assert.equal(r.said.at(-1), 'Behind something. Go to a part you couldn’t see from where you started.');
  r.scan.send({ type: 'shutter' });
  r.sweep(ARC, {}, 200);
  assert.equal(r.m().phase, 'building');
});

/** The first turn is analysed, its picture is not made yet, and the plan has come. */
async function planned(layout = ONE, o = {}) {
  const r = await room(Object.defineProperties({ layout: ONE }, Object.getOwnPropertyDescriptors(o)));
  r.scan.start(OK);
  r.open();
  r.views(ALL);
  r.scan.onState('analysing');
  r.plan = (l = layout) => r.scan.onProgress({ roomPlan: { coverage: ALL.map(() => true), startBearing: 100, epoch: 1, views: 36, layout: l } }, 9);
  r.pill = () => roomPill(r.scan.get(), 'ready').text;
  r.plan();
  return r;
}

test('the next place is shown while the picture is still made; the next turn waits for the result and its finds', async () => {
  const r = await planned();
  assert.ok(!L.endingScan(r.m()));
  assert.deepEqual([r.pill(), roomButton(r.m()).label, r.said.at(-1)], ['One more place', 'I’m there', 'Behind something. Turn to the arrow and take about 2 steps.']);
  assert.deepEqual([r.rec().scans[0].spots.length, r.rec().scans[0].spots[0].state], [1, 'todo'], 'nothing stored');
  r.scan.send({ type: 'shutter' });
  assert.deepEqual([r.pill(), r.said.at(-1), r.log.at(-1)], [SCAN.almost, `${SCAN.almost}.`, 'fx done']);
  assert.equal(r.log.filter((x) => x.startsWith('start')).length, 1);
  assert.equal(r.log.includes('not sharp'), false, 'the picture is not spoiled for it');
  r.result(ALL, { spots: [spot(0, 40)], pictureId: 'roompic.a' });
  assert.deepEqual([r.m().phase, r.m().at, r.log.at(-1), r.rec().finds.length], ['scanning', 1, 'start', 1]);
  assert.equal(r.rec().observations[0].spotKey, 'middle');
  r.sweep(ARC, { spots: [spot(0, 5)] });
  assert.equal(r.m().phase, 'building');
  await r.db.flush(); await tick(); await tick();
  assert.deepEqual([r.rec().observations.map((o) => o.spotKey), r.rec().rooms[0].pictureId], [['middle', 'place2'], 'roompic.a']);
});

test('nothing more is needed: "Building your room" at once; and without the news everything is as before', async () => {
  const r = await planned(null, { layout: null });
  assert.ok(L.endingScan(r.m()));
  r.result(ALL);
  assert.equal(r.m().phase, 'building');
  const q = await room({ layout: ONE });
  q.scan.start(OK);
  q.sweep(ALL);
  assert.deepEqual([q.m().phase, q.m().soon], ['moving', null]);
});

test('"Skip the picture" while they wait at the next place: the result comes and the turn begins', async () => {
  const r = await planned();
  r.scan.send({ type: 'shutter' });
  assert.equal(r.scan.get().canSkip, true);
  r.scan.skipPicture();
  assert.equal(r.log.at(-1), 'no picture');
  r.result(ALL, { pictureId: 'roompic.a' });
  assert.deepEqual([r.m().phase, r.m().at, r.log.at(-1), r.dropped], ['scanning', 1, 'start', ['roompic.a']]);
});

test('hidden, left, or no result at all, after the next place was shown', async () => {
  const h = await planned();
  h.scan.send({ type: 'shutter' });
  h.scan.interrupt('hidden');
  h.result(ALL);
  assert.deepEqual([h.m().phase, h.rec().scans[0].spots.map((s) => s.state), h.log.filter((x) => x.startsWith('start')).length], ['paused', ['done', 'todo'], 1]);
  h.scan.send({ type: 'shutter' });
  assert.equal(h.m().phase, 'moving');

  const s = await planned();
  s.scan.send({ type: 'back' });
  s.scan.send({ type: 'saveForLater' });
  assert.ok(!s.log.includes('left saved'), 'waits for the result');
  s.result(ALL, { spots: [spot(0, 40)] });
  await s.db.flush(); await tick(); await tick();
  assert.deepEqual([s.log.at(-1), s.rec().finds.length, s.rec().scans[0].spots.map((x) => x.state)], ['left saved', 1, ['done', 'todo']]);

  const n = await planned();
  n.time.pass(WAIT.analyse);
  assert.deepEqual([n.m().phase, n.m().paused.why, n.pill(), n.said.at(-1)], ['paused', 'failed', SCAN.pausedFailed, ROUND.failed]);
  n.plan(); // much too late
  assert.equal(n.m().soon, null);
});

test('the arrow that was shown early goes with the sense of direction', async () => {
  let session = 's:1';
  const r = await planned(ONE, { get session() { return session; } });
  assert.deepEqual(wayToPlace(viewOf(r.m())), { bearing: 100, session: 's:1' });
  session = 's:2';
  r.scan.interrupt('hidden');
  r.scan.send({ type: 'shutter' });
  assert.deepEqual([wayToPlace(viewOf(r.m())), r.said.at(-1)], [null, 'Behind something. Go to a part you couldn’t see from where you started.']);
});

test('"Finish now" while the turn runs: what was seen is kept, and the rest is named', async () => {
  const r = await room({ layout: ONE });
  r.scan.start(OK);
  r.open();
  r.views(ALL.slice(0, 20));
  r.scan.send({ type: 'finishNow' });
  assert.ok(L.endingScan(r.m()));
  r.result(ALL.slice(0, 20), { spots: [spot(0, 40)] });
  await r.db.flush(); await tick(); await tick();
  const rec = r.rec();
  assert.deepEqual([r.m().outcome, rec.scans[0].state, rec.finds.length], ['finished', 'done', 1]);
  assert.deepEqual(gapsOf(rec, rec.rooms[0].id).map((g) => [g.kind, g.spot, g.degrees]), [['part', 'middle', 140]]);
  const q = await room({ layout: ONE });
  q.scan.start(OK);
  q.sweep(ALL);
  q.scan.send({ type: 'finishNow' });
  await q.db.flush(); await tick(); await tick();
  const [gap] = gapsOf(q.rec(), q.rec().rooms[0].id);
  assert.deepEqual([gap.kind, gap.name, gap.why, gap.rel, gap.from, gap.spot], ['skipped', 'Behind something', 'hidden', 0, 'middle', 'place2']);
});

test('no room picture: it says so, and it is not called a picture', async () => {
  const r = await room({ kind: 'changing', layout: ONE });
  r.scan.start(OK);
  r.sweep(ALL);
  r.scan.send({ type: 'skip' });
  await r.db.flush(); await tick(); await tick();
  assert.deepEqual([r.m().phase, r.m().picture, r.said.at(-1)], ['done', false, 'Result saved without the picture']);
});

test('"Scan one spot" and "Skip the picture" while it is made: finds stay, the picture goes', async () => {
  const r = await room();
  r.scan.start({ ...OK, battery: 9 });
  assert.equal(r.m().phase, 'lowBattery');
  assert.equal(r.rec(), null, 'closing this leaves no empty place behind');
  r.scan.send({ type: 'scanOne' });
  r.open();
  r.views(ALL);
  assert.ok(L.endingScan(r.m()));
  assert.equal(r.scan.get().work, null, 'no number before there is one');
  r.scan.onState('analysing');
  r.scan.onProgress({ roomWindows: [8, 16] }, 1);
  near(r.scan.get().work, 0.325, 1e-9);
  assert.equal(r.scan.get().canSkip, true);
  r.scan.skipPicture();
  assert.equal(r.scan.get().canSkip, false);
  assert.equal(r.log.at(-1), 'no picture', 'the phone stops making it');
  r.result(ALL, { spots: [spot(0, 10)], pictureId: 'roompic.a' });
  await r.db.flush(); await tick(); await tick();
  assert.deepEqual([r.m().phase, r.m().picture, r.dropped, r.rec().rooms[0].pictureId], ['done', false, ['roompic.a'], null]);
  assert.equal(r.rec().finds.length, 1);
});

test('what shines: marked without a word, one stop at most, and the rest comes with the result', async () => {
  const r = await room();
  r.scan.start(OK);
  r.open();
  const spokenBefore = r.said.length;
  const at = (id, bearing, look = true) => ({ id, bearing, elevation: 0, look });
  const near = () => r.log.filter((x) => x === 'fx near').length;
  r.live([at(0, 150), at(1, 170)]);
  assert.deepEqual([r.scan.get().marks.length, near()], [0, 0]);
  r.live([at(0, 150), at(1, 170)]);
  r.live([at(0, 150), at(1, 170), at(2, 200)]);
  r.live([at(0, 150), at(1, 170), at(2, 200)]);
  assert.deepEqual([r.m().phase, r.scan.get().marks.map((m) => m.bearing), near(), r.said.length], ['scanning', [150, 170, 200], 1, spokenBefore], 'out of the picture: no stop, one touch');
  r.live([at(1, 170), at(2, 200)]);
  assert.deepEqual(r.scan.get().marks.map((m) => m.bearing), [170, 200]);
  r.face({ bearing: 172, elevation: 0 });
  r.live([at(1, 170), at(2, 200)]);
  assert.deepEqual([r.m().phase, r.scan.get().candidate], ['holdStill', { bearing: 170, elevation: 0 }]);
  r.motion(3, 2100);
  assert.deepEqual([r.m().phase, r.said.at(-1)], ['scanning', SCAN.shinesQuiet]);
  r.face({ bearing: 200, elevation: 0 });
  for (let i = 0; i < 4; i++) r.live([at(1, 170), at(2, 200)]);
  assert.equal(r.m().phase, 'scanning', 'not a second time');
  assert.ok(!r.log.includes('fx found'));
  r.views(ALL);
  r.scan.onState('analysing');
  r.live([at(4, 200), at(5, 200)]);
  assert.equal(r.m().phase, 'scanning');
});

test('what shines: moving on, or a point that goes, ends the stop', async () => {
  for (const end of ['move', 'gone']) {
    const r = await room();
    r.scan.start(OK);
    r.open();
    for (let i = 0; i < 3; i++) r.live([{ id: 0, bearing: 104, elevation: 0, look: true }]);
    assert.equal(r.m().phase, 'holdStill');
    if (end === 'move') r.motion(50, 600);
    else r.live([{ id: 0, bearing: 104, elevation: 0, look: false }]);
    assert.deepEqual([r.m().phase, r.m().marks, r.said.length], ['scanning', 0, 1], end);
    assert.equal(r.scan.get().marks.length, end === 'move' ? 1 : 0);
  }
});

test('a pause and carry on: the spot goes on, and the same glint is not listed twice', async () => {
  const r = await room();
  r.scan.start(OK);
  r.open(100);
  r.views(ALL.slice(0, 20));
  r.scan.send({ type: 'shutter' });
  assert.equal(r.log.at(-1), 'finish');
  r.result(ALL.slice(0, 20), { spots: [spot(0, 150)], pictureId: 'roompic.a' });
  assert.deepEqual([r.m().phase, r.rec().scans[0].state, r.rec().finds.length], ['paused', 'paused', 1]);
  await r.db.flush();
  r.scan.send({ type: 'shutter' });
  // the second part starts at 270, so 150 from the spot's 0 is -20 from here
  r.sweep(ALL.slice(0, 20), { spots: [spot(0, -21), spot(1, 60)], pictureId: 'roompic.b' }, 270);
  assert.deepEqual(r.rec().observations.map((o) => o.direction.rel), [150, -130]);
  assert.equal(r.m().phase, 'building');
  await r.db.flush();
  assert.equal(r.rec().rooms[0].pictureId, 'roompic.b');
  assert.ok(!r.memory.entries.has('roompic.a'));
});

test('a spot done over in another orientation session replaces what its first part found', async () => {
  const start = async () => {
    const r = await room();
    r.scan.start(OK);
    r.open(100);
    r.views(ALL.slice(0, 20));
    r.scan.send({ type: 'back' });
    r.scan.send({ type: 'saveForLater' });
    r.result(ALL.slice(0, 20), { spots: [spot(0, 40), spot(1, 90)] });
    await r.db.flush(); await tick(); await tick();
    const rec = r.rec();
    assert.equal(rec.finds.length, 2);
    return { r, rec };
  };
  const again = async ({ r, rec }, session, before) => {
    const a = await room({ memory: r.memory, from: 100, placeId: rec.place.id, roomId: rec.rooms[0].id, saved: rec.scans[0], session });
    before?.(a);
    a.scan.start(OK);
    return a;
  };
  const labels = (a) => a.rec().finds.map((f) => f.label);

  let a = await again(await start(), 's:2');
  a.sweep(ALL, { spots: [spot(0, 10), spot(1, 60)] }, 30);
  assert.deepEqual(labels(a), ['Glint 1', 'Glint 2'], 'not four');
  assert.ok(a.rec().observations.every((o) => o.direction.heading.session === 's:2'));
  await a.db.flush();
  assert.equal(a.memory.images.size, 4, 'and the old photos are gone');

  // in two parts: the old ones go when the spot is done, not before
  a = await again(await start(), 's:2');
  a.open(30);
  a.views(ALL.slice(0, 10));
  a.scan.send({ type: 'shutter' });
  a.result(ALL.slice(0, 10), { spots: [spot(0, 10)] });
  assert.equal(a.rec().finds.length, 3);
  a.scan.send({ type: 'shutter' });
  a.sweep(ALL, { spots: [spot(0, 10), spot(1, 60)] }, 30);
  assert.equal(a.rec().finds.length, 2);

  // the same session compares directions, and what the user decided or looked at again stays
  a = await again(await start(), 's:1');
  a.sweep(ALL, { spots: [spot(0, 40), spot(1, 90)] }, 100);
  assert.equal(a.rec().finds.length, 2);
  a = await again(await start(), 's:2', (x) => {
    const [one, two] = x.rec().finds;
    x.db.decide(x.rec().place.id, one.id, 'confirmed');
    x.db.addCloseUp(x.rec().place.id, two.id, { verdict: 'likely', score: 0.9, band: 'look_closer', direction: null, reasons: [], features: null, windows: null, photos: [] });
  });
  a.sweep(ALL, { spots: [spot(0, 10)] }, 30);
  assert.deepEqual(labels(a), ['Glint 1', 'Glint 2', 'Glint 3']);
});

test('"Save for later" while the whole spot is being read: it is done, and carrying on goes to the next', async () => {
  const r = await room({ layout: ONE });
  r.scan.start(OK);
  r.open();
  r.views(ALL);
  r.scan.send({ type: 'back' });
  r.scan.send({ type: 'saveForLater' });
  r.result(ALL);
  await r.db.flush(); await tick(); await tick();
  const rec = r.rec();
  assert.deepEqual([rec.scans[0].state, rec.scans[0].spots.map((s) => s.state)], ['paused', ['done', 'todo']]);
  const a = await room({ memory: r.memory, from: 100, placeId: rec.place.id, roomId: rec.rooms[0].id, saved: rec.scans[0] });
  a.scan.start(OK);
  assert.deepEqual([a.m().phase, a.m().at], ['moving', 1]);
});

test('"saved without the picture" is not said when nothing was saved', async () => {
  for (const end of ['built', 'skipPicture', 'back']) {
    const r = await room({ kind: 'changing', layout: ONE });
    r.memory.fail = (op) => (op === 'write' || op === 'putImage' ? 'E_VAULT_FULL' : null);
    r.scan.start(OK);
    r.sweep(ALL, { spots: [spot(0, 40)] });
    r.scan.send({ type: 'skip' });
    if (end !== 'built') r.scan.send({ type: end });
    await r.db.flush(); await tick(); await tick();
    assert.deepEqual([r.m().outcome, r.db.getPlaces().saveError, r.memory.entries.size], ['finished', 'full', 0], end);
    assert.ok(!r.said.includes('Result saved without the picture'), end);
  }
});

test('a torch that barely shows: the spot remembers, so the room is not called "Nothing found"', async () => {
  const r = await room({ kind: 'changing', layout: ONE });
  r.scan.start(OK);
  r.open();
  r.scan.onProgress({ warning: 'The torch barely changes the picture.' }, 5);
  assert.equal(r.said.at(-1), SCAN.torchWeak);
  r.views(ALL);
  r.result(ALL);
  assert.equal(r.rec().scans[0].spots[0].torchWeak, true);
  r.scan.send({ type: 'shutter' });
  r.sweep(ARC);
  assert.equal('torchWeak' in r.rec().scans[0].spots[1], false, 'each sweep measures its own');
});

test('hidden in the middle: paused, only the running sweep is lost, and nothing waits for ever', async () => {
  for (const order of ['state first', 'news first']) {
    const r = await room({ layout: ONE });
    r.scan.start(OK);
    r.sweep(ALL);
    r.scan.send({ type: 'shutter' });
    r.open();
    r.views([0, 1, 2]);
    if (order === 'state first') r.scan.onState('cancelled');
    r.scan.interrupt('call');
    if (order === 'news first') r.scan.onState('cancelled');
    r.time.pass(WAIT.finish);
    assert.deepEqual([r.m().phase, r.m().paused.why, r.m().sweep, r.scan.get().sweep], ['paused', 'call', null, 'idle'], order);
    const s = r.rec().scans[0];
    assert.deepEqual([s.state, s.pausedWhy, s.spots[0].state, s.spots[1].state, s.spots[1].coverage.some(Boolean)], ['paused', 'call', 'done', 'todo', false]);
    r.scan.send({ type: 'shutter' });
    assert.equal(r.m().phase, 'scanning');
    assert.equal(r.log.at(-1), 'start');
  }
});

test('Save for later waits for the last part; carrying on later starts at the next spot', async () => {
  const r = await room({ layout: ONE });
  r.scan.start(OK);
  r.sweep(ALL);
  r.scan.send({ type: 'shutter' });
  r.open();
  r.views([0, 1, 2, 3]);
  r.scan.send({ type: 'back' });
  assert.equal(r.m().phase, 'leaving');
  r.scan.send({ type: 'saveForLater' });
  assert.equal(r.scan.get().leaving, 'saved');
  await tick(); await tick();
  assert.ok(!r.log.includes('left saved'), 'still being analysed');
  r.result([0, 1, 2, 3], { spots: [spot(0, 12)] });
  await r.db.flush(); await tick(); await tick();
  assert.equal(r.log.at(-1), 'left saved');
  const rec = r.rec();
  assert.deepEqual([rec.scans[0].state, rec.scans[0].pausedWhy, rec.finds.length, rec.scans[0].spots[1].coverage.some(Boolean)], ['paused', 'saved', 1, true]);

  const again = await room({ memory: r.memory, from: 100, placeId: rec.place.id, roomId: rec.rooms[0].id, saved: rec.scans[0] });
  assert.equal(again.m().at, 1);
  again.scan.start(OK);
  assert.equal(again.m().phase, 'moving');
  assert.equal(again.rec().scans.length, 1, 'the same scan');
  assert.equal(again.rec().scans[0].state, 'running');
});

test('Discard: the scan, its finds, its picture and the place made for it are gone; an earlier scan keeps its picture', async () => {
  const r = await room();
  r.scan.start(OK);
  r.open();
  r.views(ALL.slice(0, 9));
  r.scan.send({ type: 'back' });
  r.scan.send({ type: 'discard' });
  assert.ok(!r.log.includes('left discarded'), 'waits, or its picture would stay');
  r.result(ALL.slice(0, 9), { spots: [spot(0, 10)], pictureId: 'roompic.a' });
  await tick(); await r.db.flush(); await tick(); await tick();
  assert.equal(r.log.at(-1), 'left discarded');
  assert.deepEqual([r.dropped, r.db.getPlaces().places.length], [['roompic.a'], 0]);
  assert.deepEqual([...r.memory.entries.keys()].filter((k) => k.startsWith('place-')), []);

  const a = await room({ layout: ONE });
  a.scan.start(OK);
  a.sweep(ALL, { spots: [spot(0, 10)], pictureId: 'roompic.old' });
  a.scan.send({ type: 'back' });
  a.scan.send({ type: 'saveForLater' });
  await a.db.flush(); await tick(); await tick();
  const rec = a.rec();
  const b = await room({ memory: a.memory, from: 100, placeId: rec.place.id, roomId: rec.rooms[0].id, layout: ONE });
  b.scan.start(OK);
  b.sweep(ALL, { spots: [spot(0, 70)], pictureId: 'roompic.new' });
  await b.db.flush();
  assert.equal(b.rec().rooms[0].pictureId, 'roompic.old', 'not replaced before the scan is kept');
  b.scan.send({ type: 'back' });
  b.scan.send({ type: 'discard' });
  await b.db.flush(); await tick(); await tick(); await tick();
  assert.deepEqual([b.dropped, b.rec().rooms[0].pictureId, b.rec().finds.length, b.rec().scans.length], [['roompic.new'], 'roompic.old', 1, 1]);
});

test('replay: a scan keeps when each direction was turned past, and the replay ends in exactly the stored coverage', async () => {
  const r = await room({ layout: TWO });
  r.scan.start(OK);
  r.open(100);
  r.views(ALL.slice(0, 20));
  r.scan.send({ type: 'shutter' });
  r.result([...ALL.slice(0, 19), 25], { spots: [spot(0, 150)] }); // 19 was not used, 25 was never told
  assert.deepEqual(r.rec().scans[0].spots[0].trail[0].views.at(-1), [18 * 200, 25]);
  r.scan.send({ type: 'shutter' });
  r.sweep(ALL.slice(0, 22), { spots: [spot(1, 60)], layout: null }, 270);
  r.scan.send({ type: 'shutter' });
  r.sweep(ARC, {}, 90); // ten to the left of the way they were sent
  r.scan.send({ type: 'skip' });
  await r.db.flush(); await tick(); await tick();
  const rec = JSON.parse(JSON.stringify(r.rec())); // as it comes back from the phone
  const [middle, bed] = rec.scans[0].spots;
  assert.deepEqual([middle.trail.length, middle.trail[1].turn, bed.trail.length], [2, 170, 1]);
  assert.equal(bed.trail[0].turn, -10);
  const play = replayOf(rec, rec.rooms[0].id);
  const last = (key) => play.steps.filter((s) => s.spot === key).at(-1).coverage;
  assert.deepEqual([last('middle'), last('place2')], [middle.coverage, bed.coverage]);
  assert.equal(play.ms, [...middle.trail, ...bed.trail].reduce((n, x) => n + x.ms, 0));
  assert.ok(play.ms > 5000);
  const at = (label) => play.finds.find((f) => f.id === rec.finds.find((x) => x.label === label).id).at;
  assert.equal(at('Glint 1'), (14 * 200) / play.ms, 'when the camera first looked there, not when the analysis was done');
});

/** A finished scan in which the third place was skipped; `r` carries on with that one. */
async function finishDesk() {
  const a = await room({ layout: TWO });
  a.scan.start(OK);
  a.sweep(ALL, { spots: [spot(0, 10)], pictureId: 'roompic.old' });
  a.scan.send({ type: 'shutter' });
  a.sweep(ARC);
  a.scan.send({ type: 'skip' });
  await a.db.flush(); await tick(); await tick();
  const was = a.rec().scans[0];
  a.time.pass(60_000);
  const r = await room({
    memory: a.memory, from: 100, placeId: a.rec().place.id, roomId: a.rec().rooms[0].id, saved: was, missed: { spot: 'place3', keep: false, was },
  });
  return { was, r };
}

test('"Scan it now" on a skipped spot: that spot joins its scan, and the rest stays as it was', async () => {
  const { was, r } = await finishDesk();
  assert.equal(r.m().at, 2);
  r.time.set(was.endedAt + 60_000);
  r.scan.start(OK);
  assert.equal(r.m().phase, 'moving', 'it says where to stand');
  r.scan.send({ type: 'shutter' });
  r.sweep(ARC, { spots: [spot(0, 5)] }, 220); // the way it was asked for
  await r.db.flush(); await tick(); await tick();
  const rec = r.rec();
  assert.deepEqual([rec.scans.length, rec.scans[0].state, rec.finds.length, rec.rooms[0].pictureId], [1, 'done', 2, 'roompic.old']);
  assert.deepEqual(rec.scans[0].spots.map((s) => s.state), ['done', 'done', 'done']);
  assert.deepEqual(rec.scans[0].spots.slice(0, 2), was.spots.slice(0, 2));
  assert.equal(rec.scans[0].spots[2].endedAt, was.endedAt + 60_000, 'when it was done, not when it was skipped');
  assert.deepEqual(gapsOf(rec, rec.rooms[0].id), []);
});

test('leaving a spot that is being finished: the scan is exactly as it was, never deleted', async () => {
  for (const part of [false, true]) {
    const { was, r } = await finishDesk();
    r.scan.start(OK);
    if (part) {
      r.scan.send({ type: 'shutter' });
      r.open();
      r.views(ARC.slice(0, 5));
      r.scan.send({ type: 'shutter' });
      r.result(ARC.slice(0, 5), { spots: [spot(0, 5)] });
      assert.equal(r.rec().finds.length, 2);
    }
    r.scan.send({ type: 'back' });
    r.scan.send({ type: 'discard' });
    await r.db.flush(); await tick(); await tick(); await tick();
    assert.equal(r.log.at(-1), 'left discarded');
    const rec = r.rec();
    assert.deepEqual(JSON.parse(JSON.stringify(rec.scans)), [JSON.parse(JSON.stringify(was))]);
    assert.deepEqual([rec.finds.length, rec.rooms[0].pictureId], [1, 'roompic.old']);
  }
});

test('"Scan it now" in the middle that brings a new place: leaving it there takes the place back too', async () => {
  const a = await room();
  a.scan.start(OK);
  a.sweep(ALL.slice(0, 20));
  a.scan.send({ type: 'finishNow' });
  a.scan.send({ type: 'shutter' });
  await a.db.flush(); await tick(); await tick();
  const rec = a.rec();
  const [was] = rec.scans;
  assert.deepEqual([was.state, was.spots.map((s) => s.state)], ['done', ['todo']]);
  const r = await room({ memory: a.memory, from: 100, placeId: rec.place.id, roomId: rec.rooms[0].id, saved: was, missed: { spot: 'middle', keep: true, was }, layout: ONE });
  r.scan.start(OK);
  r.sweep(ALL);
  assert.deepEqual([r.m().phase, r.rec().scans[0].spots.map((s) => s.state)], ['moving', ['done', 'todo']]);
  r.scan.send({ type: 'back' });
  r.scan.send({ type: 'discard' });
  await r.db.flush(); await tick(); await tick(); await tick();
  assert.deepEqual([r.rec().scans[0].state, r.rec().scans[0].spots.map((s) => [s.key, s.state])], ['done', [['middle', 'done']]]);
});

test('"Scan it now" in the middle: only the open part is left while the phone knows its directions, else all of it', async () => {
  const a = await room();
  a.scan.start(OK);
  a.open(100);
  a.views(ALL.slice(0, 20));
  a.scan.send({ type: 'back' });
  a.scan.send({ type: 'saveForLater' });
  a.result(ALL.slice(0, 20), { pictureId: 'roompic.a' });
  await a.db.flush(); await tick(); await tick();
  const rec = a.rec();
  const [was] = rec.scans;
  const [gap] = gapsOf(rec, rec.rooms[0].id);
  assert.deepEqual([gap.kind, gap.degrees, gap.rel], ['part', 140, -80]);
  const go = (keep) => room({ memory: new Memory(a.memory), from: 100, placeId: rec.place.id, roomId: rec.rooms[0].id, saved: was, missed: { spot: 'middle', keep, was } });
  const kept = await go(true);
  kept.scan.start(OK);
  assert.equal(kept.said.length, 0);
  kept.sweep(ALL.slice(0, 16), { pictureId: 'roompic.b' }, 300);
  assert.equal(kept.said[0], SCAN.again, 'not "all the way round"');
  assert.deepEqual([kept.m().at, kept.rec().scans[0].spots[0].state, kept.rec().rooms[0].pictureId], [0, 'done', 'roompic.a']);
  const over = await go(false);
  over.scan.start(OK);
  over.sweep(ALL.slice(0, 16), {}, 300);
  assert.deepEqual([over.m().at, over.rec().scans[0].spots[0].state], [0, 'todo']);
});

test('a sweep that failed stores nothing and its picture goes', async () => {
  // Two views can't be judged. We ended that sweep ourselves, so the spot is simply swept again.
  for (const [bad, phase] of [[{ error: 'took too long' }, 'paused'], [{ views: 2 }, 'scanning']]) {
    const r = await room();
    r.scan.start(OK);
    r.sweep(ALL, { spots: [spot(0, 10)], pictureId: 'roompic.a', ...bad });
    assert.deepEqual([r.m().phase, r.rec().finds.length, r.dropped], [phase, 0, ['roompic.a']]);
    assert.equal(r.rec().scans[0].spots[0].coverage.some(Boolean), false);
    assert.equal(r.log.filter((x) => x.startsWith('start')).length, phase === 'paused' ? 1 : 2);
  }
});

test('taken away without a question, the scan can be carried on', async () => {
  const r = await room();
  r.scan.start(OK);
  r.open();
  r.scan.dispose();
  assert.deepEqual([r.rec().scans[0].state, r.log.at(-1)], ['paused', 'cancel']);
  r.scan.onState('scanning'); // late events change nothing
  r.result(ALL, { pictureId: 'roompic.a' });
  assert.deepEqual(r.dropped, ['roompic.a']);
});

test('3D room: why a room has no distances is asked when the turn ends, and kept with the scan', async () => {
  // [asked at the end of the turn, and again with the result], distances came, what is kept
  for (const [why, layout, flat] of [
    [['hot', null], null, 'hot'], [['memory', null], null, 'memory'], [['failed', 'failed'], null, 'failed'],
    [[null, 'hot'], null, 'hot'], [[null, 'memory'], null, 'failed'], [[null, null], null, 'failed'],
    [[null, null], ONE, undefined], [['absent', 'absent'], null, undefined], [['unsupported', 'unsupported'], null, undefined], [['off', 'off'], null, undefined],
  ]) {
    let n = 0;
    const r = await room({ depth: () => why[Math.min(n++, 1)] });
    r.scan.start(OK);
    r.sweep(ALL, { layout });
    assert.equal(r.rec().scans[0].flat, flat, `${why} ${!!layout}`);
    assert.equal('flat' in r.rec().scans[0], flat !== undefined);
  }
  // Nobody can say
  const old = await room();
  old.scan.start(OK);
  old.sweep(ALL);
  assert.equal(old.rec().scans[0].flat, undefined);
  const skipped = await room({ depth: () => null });
  skipped.scan.start(OK);
  skipped.open();
  skipped.views(ALL);
  skipped.scan.onState('analysing');
  skipped.scan.skipPicture();
  skipped.scan.onComplete({ scanId: 'n', views: 36, reason: 'done', room: true, roomResult: { spots: [], views: 36, coverage: ALL.map(() => true), startBearing: 100, epoch: 1, error: null } });
  assert.equal(skipped.rec().scans[0].flat, 'failed', 'the picture was left out by hand, the distances were not');
});

test('3D room: "Skip the picture" leaves out the picture only, so why there are no distances is still said', async () => {
  for (const [depthWhy, layout, flat] of [['hot', null, 'hot'], ['failed', null, 'failed'], ['slow', null, 'slow'], ['absent', null, undefined], [null, ONE, undefined]]) {
    for (const early of [true, false]) {
      const r = await found({ layout, depth: () => (depthWhy === 'hot' ? 'hot' : null), finds: early ? {} : { error: 'an older native part' } });
      r.scan.skipPicture();
      if (early) r.plan(layout);
      r.end({ layout, depthWhy });
      assert.deepEqual([r.rec().scans[0].flat, r.dropped], [flat, ['roompic.a']], `${depthWhy} ${early}`);
    }
  }
});

test('3D room: the phone says itself why there are no distances', async () => {
  for (const [depthWhy, layout, flat] of [
    ['hot', null, 'hot'], ['memory', null, 'memory'], ['failed', null, 'failed'], ['slow', null, 'slow'], ['something new', null, 'failed'],
    ['absent', null, undefined], ['unsupported', null, undefined], [null, null, undefined], [null, ONE, undefined],
  ]) {
    const r = await room({ depth: () => 'hot' }); // a guess that is not needed
    r.scan.start(OK);
    r.sweep(ALL, { layout, depthWhy });
    assert.equal(r.rec().scans[0].flat, flat, `${depthWhy} ${!!layout}`);
  }
});

test('3D room: a guessed size gives no metres to a find', async () => {
  const at = { picRel: 41, picElevation: 4, metres: 2.1 };
  for (const [sure, metres] of [[false, undefined], [true, 2.1], [undefined, 2.1]]) {
    const r = await room();
    r.scan.start(OK);
    r.sweep(ALL, { layout: { ...hides(), ...(sure === undefined ? {} : { sure }) }, spots: [spot(0, 40, at)] });
    assert.deepEqual([r.rec().observations[0].onPicture.rel, r.rec().observations[0].onPicture.metres], [41, metres]);
  }
});

// ---- the finds before the picture (ProgressEvent.roomFinds) ----

/** The turn is over and its finds have come; the depth model and the picture have not. */
async function found(o = {}, bins = ALL) {
  const r = await room({ layout: ONE, depth: () => null, ...o });
  r.scan.start(OK);
  r.open();
  r.views(bins);
  if (o.stop) r.scan.send({ type: o.stop });
  r.scan.onState('analysing');
  const base = { spots: [spot(0, 40), spot(1, -90)], views: bins.length, coverage: ALL.map((i) => bins.includes(i)), startBearing: 100, epoch: 1, error: null };
  r.finds = (x = {}) => r.scan.onProgress({ roomFinds: { ...base, ...x } }, 9);
  r.plan = (layout = ONE) => r.scan.onProgress({ roomPlan: { coverage: base.coverage, startBearing: 100, epoch: 1, views: bins.length, layout } }, 9);
  r.end = (x = {}) => r.scan.onComplete({ scanId: 'n', views: bins.length, reason: o.stop ? 'user' : 'done', room: true, roomResult: { ...base, layout: ONE, depthWhy: null, pictureId: 'roompic.a', ...x } });
  r.settle = async () => { for (let i = 0; i < 4; i++) { await r.db.flush(); await tick(); } };
  r.sees = () => { const [s] = r.rec().scans; return [r.rec().finds.length, s.spots.map((v) => v.state), s.flat]; };
  r.finds(o.finds);
  return r;
}
const onPic = [spot(0, 40, { picRel: 41, picElevation: 6, metres: 2 }), spot(1, -90, { picRel: -89, picElevation: 6, metres: null })];

test('finds first: the place and its finds are stored at once, and the result completes them without doubles', async () => {
  const r = await found();
  assert.deepEqual(r.sees(), [2, ['done'], 'failed'], 'true if the app ends now');
  assert.deepEqual([r.m().phase, r.m().visits[0].state, r.m().sweep !== null], ['scanning', 'todo', true], 'the scan itself waits for the rest');
  r.finds(); // twice does nothing
  r.plan();
  assert.deepEqual([r.sees(), r.said.at(-1)], [[2, ['done'], undefined], 'Behind something. Turn to the arrow and take about 2 steps.']);
  assert.ok(r.rec().scans[0].spots[0].layout);
  r.scan.send({ type: 'shutter' });
  r.end({ spots: onPic });
  await r.settle();
  assert.deepEqual([r.sees(), r.m().phase, r.m().at, r.rec().rooms[0].pictureId, r.rec().photos.length], [[2, ['done', 'todo'], undefined], 'scanning', 1, 'roompic.a', 4]);
  assert.deepEqual(r.rec().observations.map((o) => o.onPicture), [{ rel: 41, elevation: 6, metres: 2 }, { rel: -89, elevation: 6 }]);
  assert.equal(r.rec().scans[0].spots[0].trail.length, 1, 'one sweep in the replay, not two');
  // The next sweep has its own
  r.sweep(ARC, { spots: [spot(0, 5)] });
  assert.equal(r.rec().finds.length, 3);
});

test('finds first: exactly what would be stored without the early message', async () => {
  const same = (r) => { const x = r.rec(); return [x.scans[0].spots.map(({ endedAt: _, ...v }) => v), x.scans[0].flat, x.observations.map((o) => [o.direction, o.onPicture, o.spotKey]), x.finds.map((f) => f.label), x.rooms[0].pictureId]; };
  const r = await found();
  r.end({ spots: onPic });
  const q = await room({ layout: ONE, depth: () => null });
  q.scan.start(OK);
  q.sweep(ALL, { spots: onPic, depthWhy: null, pictureId: 'roompic.a' });
  await r.settle();
  await q.db.flush(); await tick(); await tick();
  assert.deepEqual(same(r), same(q));
  const more = await found();
  more.end({ spots: [...onPic, spot(2, 150)] });
  assert.equal(more.rec().finds.length, 3, 'one that comes late after all is not lost');
});

test('finds first: the orientation session changes before the result, and nothing is listed twice', async () => {
  let session = 's:1';
  const r = await found({ get session() { return session; } });
  session = 's:2';
  r.end({ spots: onPic });
  assert.deepEqual([r.rec().finds.length, r.rec().scans[0].spots[0].heading.session], [2, 's:1']);
});

test('finds first: the app is killed, and what was found is there; the place is done, without a picture', async () => {
  for (const planned_ of [false, true]) {
    const r = await found();
    if (planned_) r.plan();
    await r.settle();
    const { place, rooms } = r.rec();
    const a = await room({ memory: r.memory, from: 100, placeId: place.id, roomId: rooms[0].id, layout: ONE });
    const [cut] = a.rec().scans;
    assert.deepEqual([cut.state, cut.pausedWhy, cut.spots[0].state, a.rec().finds.length, a.rec().rooms[0].pictureId], ['paused', 'closed', 'done', 2, null]);
    assert.equal(cut.flat, planned_ ? undefined : 'failed', 'and it says that it wasn’t measured');
    const b = await room({ memory: r.memory, from: 200, placeId: place.id, roomId: rooms[0].id, layout: ONE, saved: cut });
    b.scan.start(OK);
    assert.equal(b.m().phase, planned_ ? 'moving' : 'building', 'what was hidden is still asked for, if it was known');
    assert.ok(!b.log.some((x) => x.startsWith('start')), 'the first turn is not made again');
  }
});

test('finds first: no result comes after them, or a bad one: they stay, and the scan goes on', async () => {
  for (const [name, end] of Object.entries({
    'an error': (r) => r.end({ error: 'took too long' }), 'nothing at all': (r) => r.time.pass(WAIT.analyse),
    'too few views': (r) => r.end({ views: 1 }), 'no result': (r) => r.scan.onComplete({ scanId: 'n', views: 0, reason: 'done', room: true }),
  })) {
    const r = await found();
    r.plan();
    end(r);
    assert.deepEqual([r.sees().slice(0, 2), r.m().phase, r.m().sweep], [[2, ['done', 'todo']], 'moving', null], name);
  }
  const alone = await found();
  alone.end({ error: 'x', layout: null });
  assert.deepEqual([alone.sees(), alone.m().phase, alone.dropped], [[2, ['done'], 'failed'], 'building', ['roompic.a']]);
});

test('finds first: finds that can’t be judged are not stored early', async () => {
  for (const finds of [{ error: 'x' }, { views: 2 }, { spots: undefined }]) {
    const r = await found({ finds });
    assert.deepEqual(r.sees(), [0, ['todo'], undefined]);
  }
});

const later = (r) => { r.scan.send({ type: 'back' }); r.scan.send({ type: 'saveForLater' }); };

test('finds first: "Save for later" leaves at once, when nothing more can come', async () => {
  const half = ALL.slice(0, 20);
  for (const [name, o, bins, plan, states] of [
    ['what was hidden is known', {}, ALL, ONE, ['done', 'todo']], ['there are no distances', {}, ALL, null, ['done']],
    ['none are worked out', { depth: () => 'hot' }, ALL, undefined, ['done']], ['a half turn starts over anyway', { stop: 'shutter' }, half, undefined, ['todo']],
  ]) {
    const r = await found(o, bins);
    if (plan !== undefined) r.plan(plan);
    later(r);
    await r.settle();
    assert.deepEqual([r.log.at(-1), r.sees().slice(0, 2), r.rec().scans[0].state, r.rec().photos.length], ['left saved', [2, states], 'paused', 4], name);
    assert.ok(r.log.includes('no picture'), 'nobody waits for it');
    r.end();
    assert.deepEqual(r.dropped, ['roompic.a'], 'a picture that comes all the same is deleted');
  }
  // They leave first, and the finds come then
  const r = await found({ finds: { error: 'not yet' }, stop: 'back' });
  r.scan.send({ type: 'saveForLater' });
  await r.settle();
  assert.ok(!r.log.includes('left saved'));
  r.finds();
  r.plan();
  await r.settle();
  assert.deepEqual([r.log.at(-1), r.sees().slice(0, 2)], ['left saved', [2, ['done', 'todo']]]);
});

test('finds first: "Save for later" waits a few seconds for what a whole turn could not see, or it would never be asked for', async () => {
  for (const [name, come, states, flat] of [
    ['the plan', (r) => r.plan(), ['done', 'todo'], undefined], ['a plan without distances', (r) => r.plan(null), ['done'], 'failed'],
    ['the result', (r) => r.end(), ['done', 'todo'], undefined], ['nothing', (r) => r.time.pass(LEAVE_PLAN.go), ['done'], 'failed'],
  ]) {
    const r = await found();
    later(r);
    await r.settle();
    assert.ok(!r.log.includes('left saved') && !r.log.includes('no picture'), `${name}: not hurried at once`);
    r.time.pass(LEAVE_PLAN.hurry);
    assert.equal(r.log.at(-1), 'no picture');
    come(r);
    await r.settle();
    assert.deepEqual([r.log.at(-1), r.sees(), r.rec().scans[0].state], ['left saved', [2, states, flat], 'paused'], name);
    const n = r.log.length;
    r.time.pass(200_000);
    assert.equal(r.log.length, n, `${name}: nothing comes after it`);
    const { place, rooms, scans } = r.rec();
    const a = await room({ memory: r.memory, from: 100, placeId: place.id, roomId: rooms[0].id, saved: scans[0] });
    a.scan.start(OK);
    assert.equal(a.m().phase, states.length > 1 ? 'moving' : 'building', name);
  }
});

test('a "look closer" beside an older "not sure" is kept; the same one again, and a weak one beside a strong one, are not', async () => {
  const weak = (id, rel) => spot(id, rel, { band: 'uncertain', score: 0.5 });
  for (const [name, first, second, bands] of [
    ['strong beside weak', weak(0, 40), spot(0, 42), ['uncertain', 'look_closer']], ['weak again', weak(0, 40), weak(0, 42), ['uncertain']],
    ['strong again', spot(0, 40), spot(0, 42), ['look_closer']], ['weak beside strong', spot(0, 40), weak(0, 42), ['look_closer']],
  ]) {
    const r = await room();
    r.scan.start(OK);
    const half = ALL.slice(0, 20);
    r.open();
    r.views(half);
    r.scan.send({ type: 'shutter' });
    r.result(half, { spots: [first], reason: 'user' });
    r.scan.send({ type: 'shutter' });
    r.sweep(half, { spots: [second] });
    assert.deepEqual(r.rec().observations.map((o) => o.band), bands, name);
    r.sweep(half, { spots: [second] });
    assert.equal(r.rec().observations.length, bands.length, `${name}: and only once`);
  }
});

test('finds first: Discard takes them away again', async () => {
  const r = await found();
  r.scan.send({ type: 'back' });
  r.scan.send({ type: 'discard' });
  r.end();
  await r.settle();
  assert.deepEqual([r.log.at(-1), r.db.getPlaces().places.length, r.dropped], ['left discarded', 0, ['roompic.a']]);
});

test('finds first: a half turn, carried on: the picture is hurried, and the second part adds to the first', async () => {
  const half = ALL.slice(0, 20);
  const r = await found({ stop: 'shutter' }, half);
  assert.deepEqual([r.sees()[1], r.rec().scans[0].spots[0].coverage.filter(Boolean).length], [['todo'], 44]);
  assert.ok(!r.log.includes('not sharp'));
  r.scan.send({ type: 'shutter' });
  assert.deepEqual([r.log.at(-1), r.said.at(-1), roomPill(r.scan.get(), 'ready').text], ['not sharp', SCAN.reading, SCAN.reading]);
  r.end({ spots: onPic });
  assert.equal(r.log.at(-1), 'start+picture');
  assert.ok(!r.said.includes(SCAN.again), 'not before the camera really records');
  r.open(280);
  assert.equal(r.said.at(-1), SCAN.again);
  r.views(half);
  r.result(half, { spots: [spot(0, 100)] });
  assert.deepEqual([r.m().visits[0].state, r.rec().finds.length], ['done', 3]);
});

test('3D room: a later place makes no picture, so it changes nothing about the distances', async () => {
  let why = null;
  const r = await room({ depth: () => why, layout: ONE });
  r.scan.start(OK);
  r.sweep(ALL);
  assert.equal(r.m().phase, 'moving');
  why = 'hot';
  r.scan.send({ type: 'shutter' });
  r.sweep(ALL, { layout: null });
  assert.equal(r.rec().scans[0].spots.filter((v) => v.state === 'done').length, 2);
  assert.equal(r.rec().scans[0].flat, undefined);
});

test('3D room: offered once, only where it is missing, and never while something runs', () => {
  const ask = (o = {}) => offersDepth({ asked: false, idle: true, why: 'absent', ...o });
  assert.equal(ask(), true);
  assert.deepEqual([ask({ asked: true }), ask({ idle: false }), ...[null, 'off', 'unsupported', 'failed', 'hot', 'memory'].map((why) => ask({ why }))], new Array(8).fill(false));
});

test('the store is not open: the scan does not begin', async () => {
  const time = fakeTime();
  const db = createDb(new Memory(), { after: time.after });
  const scan = createRoomScan({ db, target: createTarget(db, { placeId: null, roomId: null, kind: 'other' }), after: time.after }, 'other');
  assert.equal(scan.start(OK), false);
  assert.equal(scan.get().machine.phase, 'ready');
});

test('machine: the first view says where bin 0 points', () => {
  let m = newScan('bedroom');
  for (const e of [{ type: 'start', device: OK }, { type: 'sweepStarted', heading: { bearing: 90, session: 's' } }, { type: 'view', bin: 0, heading: { bearing: 97, session: 's' } }, { type: 'view', bin: 1 }]) m = next(m, e).machine;
  assert.deepEqual(L.zeroOf(m), { bearing: 97, session: 's' });
});

test('the pill says what is happening: hold still while it measures, then turn, then what it waits for', async () => {
  const r = await room({ layout: ONE });
  const pill = (camera = 'ready') => roomPill(r.scan.get(), camera).text;
  assert.deepEqual([pill(), pill('starting'), pill('retrying'), pill('lost')],
    ['Press to scan the room', 'Starting the camera', 'The camera stopped. Starting it again', 'The camera stopped']);
  assert.equal(readyPill('ready', 'Fill the frame').text, 'Fill the frame');
  r.scan.start(OK);
  assert.deepEqual([pill(), r.said], [SCAN.hold, []], '"Turn slowly" waits until the phone may move');
  r.open();
  assert.deepEqual([pill(), r.said], ['Turn all the way round', [SCAN.turn]]);
  r.views(ALL);
  assert.equal(pill(), SCAN.reading);
  r.result(ALL);
  assert.deepEqual([pill(), pill('lost'), roomButton(r.m()).label], ['One more place', 'The camera stopped', 'I’m there']);
  r.scan.send({ type: 'shutter' });
  r.open();
  assert.equal(pill(), 'Turn to both sides');
  r.scan.interrupt('call');
  assert.deepEqual([pill(), roomButton(r.m()).hint], [SCAN.pausedCall, SCAN.tapCarryOn]);
  r.scan.send({ type: 'back' });
  r.scan.send({ type: 'saveForLater' });
  assert.equal(pill(), SCAN.saving);
});

// ---- the close-up ----

const analysis = (spots, o = {}) => ({ scanId: 'scan_1', enoughViews: true, spots, overview: 'wide', ...o });
const glint = (id, score, band = 'look_closer') => ({ id, x: 0, y: 0, score, band, dropped: null, reasons: [], features: {}, cropLit: 'lit', cropUnlit: 'dark' });

async function closeUp(answer, o = {}) {
  const time = fakeTime();
  let n = 0;
  const db = createDb(new Memory(), { now: time.now, newId: () => `id${++n}`, after: time.after, zone: () => ({ name: 'UTC', offsetMin: 0 }) });
  if (o.open !== false) await db.open();
  const target = createTarget(db, { placeId: null, roomId: null, kind: 'bedroom' });
  let findId = null;
  if (o.find) {
    const t = target.ensure();
    findId = db.addFinds(t.placeId, t.roomId, { scanId: null, spotKey: 'middle' }, [{ verdict: 'unsure', score: 0.9, band: 'look_closer', direction: null, reasons: [], features: null, windows: 1, photos: [] }]).findIds[0];
    if (o.find !== 'unsure') db.decide(t.placeId, findId, o.find);
  }
  const log = [];
  const scan = createCloseUp({
    db, target, findId, after: time.after, views: () => 5, analyse: async () => { if (answer instanceof Error) throw answer; return answer; },
    camera: (views) => ({ start: async () => { log.push(`start ${views}`); }, finish: async () => {}, cancel: async () => { log.push('cancel'); } }),
    drop: (id) => log.push(`drop ${id}`), fx: (name) => log.push(`fx ${name}`), say: () => {},
  });
  const rec = () => { const p = db.getPlaces().places[0]; return p ? db.getPlace(p.id).rec : null; };
  const go = async (views = 5) => {
    scan.start();
    scan.onState('metering');
    scan.onState('scanning');
    for (let i = 1; i <= views; i++) scan.onView({ index: i - 1, count: i, target: 5 });
    scan.onComplete({ scanId: 'scan_1', views, reason: 'done' });
    await tick(); await tick();
  };
  return { scan, db, rec, log, go, findId };
}

test('close-up: only the strongest spot over 0.85 is "Likely a camera", and it is stored before it is shown', async () => {
  const c = await closeUp(analysis([glint(0, 0.8), glint(1, 0.93)]));
  await c.go();
  const { phase, answer } = c.scan.get();
  assert.deepEqual([phase, answer.glint.verdict, answer.saved], ['answer', 'likely', true]);
  assert.deepEqual([c.rec().finds.length, c.rec().finds[0].verdict, c.rec().finds[0].firstSeenScanId], [1, 'likely', null]);
  assert.deepEqual(answerWords(answer, null), { title: 'Likely a camera', text: FIND.because, state: 'likely' });
  assert.ok(c.log.includes('drop scan_1'), 'frames are let go');
  const weak = await closeUp(analysis([glint(0, 0.84)]));
  await weak.go();
  assert.equal(answerWords(weak.scan.get().answer, null).title, 'Not sure');
  const none = await closeUp(analysis([]));
  await none.go();
  assert.equal(answerWords(none.scan.get().answer, null).title, 'Looks fine');
});

test('close-up: couldn’t tell, too few views, a failed analysis: nothing is stored and there is a way on', async () => {
  let c = await closeUp(analysis([glint(0, 0.99)], { enoughViews: false }));
  await c.go();
  assert.deepEqual([c.scan.get().phase, answerWords(c.scan.get().answer, null), c.rec()], ['answer', { title: FIND.couldNotTell, text: '', state: null }, null]);
  c = await closeUp(analysis([]));
  await c.go(1);
  assert.deepEqual([c.scan.get().phase, c.scan.get().hint, c.rec()], ['ready', CLOSE_UP.few, null]);
  c = await closeUp(new Error('E_NO_SCAN'));
  await c.go();
  assert.deepEqual([c.scan.get().phase, c.scan.get().hint, c.rec()], ['ready', CLOSE_UP.failed, null]);
  await c.go();
  assert.equal(c.log.filter((x) => x.startsWith('start')).length, 2, 'can be tried again');
});

test('close-up with a torch that barely shows: finding nothing is no answer, and changes nothing', async () => {
  const weak = async (c) => {
    c.scan.start();
    c.scan.onState('metering');
    c.scan.onState('scanning');
    c.scan.onProgress({ warning: 'The torch barely changes the picture.' });
    for (let i = 1; i <= 5; i++) c.scan.onView({ index: i - 1, count: i, target: 5 });
    c.scan.onComplete({ scanId: 'scan_1', views: 5, reason: 'done' });
    await tick(); await tick();
    return c.scan.get().answer;
  };
  let c = await closeUp(analysis([]), { find: 'unsure' });
  let a = await weak(c);
  assert.deepEqual(answerWords(a, c.rec().finds[0]), { title: FIND.couldNotTell, text: CLOSE_UP.torchWeak, state: null });
  assert.deepEqual([c.rec().finds[0].verdict, c.rec().observations.length], ['unsure', 1], 'not cleared by a look that saw nothing');
  c.scan.again();
  await c.go();
  assert.equal(c.scan.get().answer.glint.verdict, 'fine', 'the next try starts afresh');
  c = await closeUp(analysis([glint(0, 0.5)]));
  a = await weak(c);
  assert.equal(a.glint.verdict, 'unsure', 'what did shine back still counts');
});

test('close-up where something else shone back: it doesn’t say that nothing did', async () => {
  for (const answer of [analysis([glint(0, 0.2, 'ordinary')]), analysis([{ ...glint(0, 0.9), dropped: 'One of 6 similar reflections close together' }]), analysis([], { ignoredCount: 3 })]) {
    const c = await closeUp(answer);
    await c.go();
    assert.equal(answerWords(c.scan.get().answer, null).text, FIND.otherShine);
    assert.equal(c.rec().observations[0].otherShine, true);
  }
  const none = await closeUp(analysis([], { ignoredCount: 0 }));
  await none.go();
  assert.equal(answerWords(none.scan.get().answer, null).text, FIND.fineText);
});

test('close-up of a find: added to it, and what the user decided is what it is called', async () => {
  const c = await closeUp(analysis([glint(0, 0.95)]), { find: 'unsure' });
  await c.go();
  assert.deepEqual([c.rec().finds.length, c.rec().finds[0].verdict, c.scan.get().answer.findId], [1, 'likely', c.findId]);
  c.scan.again();
  await c.go();
  assert.deepEqual([c.rec().finds.length, c.rec().observations.length], [1, 3]);
  const fresh = await closeUp(analysis([glint(0, 0.95)]));
  await fresh.go();
  fresh.scan.again();
  await fresh.go();
  assert.equal(fresh.rec().finds.length, 1, '"Check again" is about the same thing');
  const mine = await closeUp(analysis([glint(0, 0.95)]), { find: 'mine' });
  await mine.go();
  assert.equal(answerWords(mine.scan.get().answer, mine.rec().finds[0]).title, 'Yours');
});

test('close-up: stopped while it runs or while it is analysed: no answer comes later', async () => {
  const c = await closeUp(analysis([glint(0, 0.95)]));
  c.scan.start();
  c.scan.onState('scanning');
  c.scan.stop();
  assert.deepEqual([c.scan.get().phase, c.scan.get().hint, c.log.at(-1)], ['ready', CLOSE_UP.stopped, 'cancel']);
  c.scan.onState('cancelled');
  c.scan.start();
  c.scan.onState('scanning');
  c.scan.onComplete({ scanId: 'scan_1', views: 5, reason: 'done' });
  c.scan.stop();
  await tick(); await tick();
  assert.deepEqual([c.scan.get().phase, c.rec()], ['ready', null]);
  // the store is closed: the answer is shown, and it says it wasn't saved
  const shut = await closeUp(analysis([glint(0, 0.95)]), { open: false });
  await shut.go();
  assert.deepEqual([shut.scan.get().phase, shut.scan.get().answer.saved], ['answer', false]);
});

test('close-up pill: the step, from the views that were really taken', () => {
  const s = { phase: 'moving', views: 0, total: 5, slow: false };
  assert.equal(closeUpPill(s).text, SCAN.hold);
  assert.equal(closeUpPill({ ...s, views: 2 }).text, 'Move a little to the right, 3 of 5');
  assert.deepEqual(closeUpPill({ ...s, views: 2, slow: true }), { text: SCAN.slow, warn: true });
});

// ---- take me there ----

/** Android's rotation matrix for a phone held upright whose camera looks at a bearing and elevation. */
function matrix(bearing, elevation) {
  const [b, e] = [(bearing * Math.PI) / 180, (elevation * Math.PI) / 180];
  const f = [Math.cos(e) * Math.sin(b), Math.cos(e) * Math.cos(b), Math.sin(e)];
  const x = [Math.cos(b), -Math.sin(b), 0];
  const y = [x[1] * -f[2] - x[2] * -f[1], x[2] * -f[0] - x[0] * -f[2], x[0] * -f[1] - x[1] * -f[0]].map((v) => -v);
  return [x[0], y[0], -f[0], x[1], y[1], -f[1], x[2], y[2], -f[2]];
}
const optics = { focalPx: 1000, frameW: 960, frameH: 1280 };
const stage = { w: 393, h: 852 };
const way = { rel: 30, elevation: 0, heading: { bearing: 100, session: 's:1' } };
const phone = (bearing, elevation = 0, session = 's:1') => ({ bearing, elevation, matrix: matrix(bearing, elevation), heading: { bearing, session } });

test('guide: left, right, behind, ahead, and nothing at all when the direction is gone', () => {
  const at = (b, e, was = null) => G.guideView(way, phone(b, e), null, { optics, stage }, was);
  assert.deepEqual([at(60).words, at(60).arrow, at(200).words, at(320).words], [WAY.right, true, WAY.left, WAY.behind]);
  const on = at(130);
  assert.deepEqual([on.words, on.centred, on.arrow, on.locked], [WAY.ahead, true, false, false]);
  near(on.mark.x, 196.5, 0.5);
  near(on.mark.y, 426, 0.5);
  assert.deepEqual([at(122).words, at(122).centred], [WAY.ahead, false]);
  assert.equal(at(118).words, WAY.right);
  assert.equal(at(118, 0, at(122)).words, WAY.ahead, 'words don’t flicker at the edge');
  assert.equal(G.guideView(way, phone(130, 0, 's:2'), null, { optics, stage }, null), null);
  assert.equal(G.guideView({ ...way, heading: null }, phone(130), null, { optics, stage }, null), null);
  assert.deepEqual([at(130, -40).words, at(130, 40).words, at(130, -40).centred], [GUIDE.higher, GUIDE.lower, false]);
  assert.ok(at(130).aim > at(100).aim && at(320).aim >= 0);
});

test('guide: the ring follows the picture lock, and only a good match near the direction counts', () => {
  const history = [{ t: 1000, m: matrix(125, 0) }];
  const o = { off: 5, history, optics, stage };
  const p = (x, y, over = {}) => ({ lock: { x, y, score: 0.8, margin: 0.2, scale: 1, ...over }, lockMs: 0, frameW: 960, frameH: 1280 });
  const l = G.nextLock(null, p(0.5, 0.5), 1060, o);
  const v = G.guideView(way, phone(125), l, { optics, stage }, null);
  assert.deepEqual([v.locked, v.centred], [true, true]);
  // the phone turns on: the ring stays on the thing
  assert.ok(G.guideView(way, phone(128), l, { optics, stage }, null).mark.x < v.mark.x - 20);
  for (const bad of [p(0.5, 0.5, { score: 0.5 }), p(0.5, 0.5, { margin: 0.01 }), { lock: null }]) assert.equal(G.nextLock(null, bad, 1060, o), null);
  assert.equal(G.nextLock(null, p(0.5, 0.5), 1060, { ...o, off: 40 }), null);
  assert.equal(G.nextLock(l, { lock: null }, 1500, o), l, 'kept over one bad frame');
  assert.equal(G.nextLock(l, { lock: null }, 2000, o), null);
  // no focal length yet: the place in the frame is used
  const plain = G.nextLock(null, p(0.5, 0.5), 1060, { ...o, optics: null });
  assert.equal(plain.dir, null);
  assert.equal(G.guideView(way, phone(125), plain, { optics: null, stage }, null).centred, true);
});

test('guide: the way comes from the newest look that has one', () => {
  const o = (at, direction) => ({ id: `${at}`, at, direction });
  assert.equal(G.wayOf([o(1, way), o(3, null), o(2, { ...way, rel: 5 })]).direction.rel, 5);
  assert.equal(G.wayOf([o(3, null)]), null);
  assert.ok(G.crossed(19, 21) && !G.crossed(21, 29) && !G.crossed(-179, 179));
});
