// The Round 3 camera (src/r3/scan): one sweep at a time whatever the camera does, a whole room scan with the real store,
// every way to leave it, the close-up and its answer, and "Take me there". Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { CLOSE_UP, FIND, FLOOR, GUIDE, ROUND, SCAN, WAY } from '../src/r3/data/copy.ts';
import { createDb } from '../src/r3/data/db.ts';
import { gapsOf } from '../src/r3/data/gaps.ts';
import { replayOf } from '../src/r3/data/replay.ts';
import { newScan, next, viewOf, wayToPlace } from '../src/r3/data/scanMachine.ts';
import { answerWords, askedPart, closeUpPill, cornersOn, createCloseUp } from '../src/r3/scan/closeUp.ts';
import * as G from '../src/r3/scan/guide.ts';
import { bearingOf, dirFromBearing, inCamera, projectDir, stageToDir } from '../src/lib/findRing.ts';
import { offersDepth } from '../src/r3/scan/depth.ts';
import { LAP } from '../src/r3/scan/floorLap.ts';
import * as L from '../src/r3/scan/live.ts';
import { createRoomScan, LEAVE_PLAN } from '../src/r3/scan/roomScan.ts';
import { floorOn } from '../src/r3/shell/roomLook.ts';
import { createSweepDriver, WAIT } from '../src/r3/scan/sweepDriver.ts';
import { createTarget } from '../src/r3/scan/target.ts';
import { readyPill, roomButton, roomPill } from '../src/r3/scan/words.ts';
import { AIM, arcPath, tiltOf } from '../src/r3/scan/tilt.ts';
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
  // After a floor lap only the picture is still to come: the number has further to go, and never stands still for long
  near(w({ windows: [10, 10], wantsPicture: true, lap: true }), 0.25, 1e-9);
  near(w({ windows: [10, 10], picture: [12, 24], wantsPicture: true, lap: true }), 0.55, 1e-9);
  near(w({ windows: [10, 10], picture: [24, 24], wantsPicture: true, lap: true }), 0.85, 1e-9);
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
    camera: (picture, floor) => ({ start: async () => { log.push(`${picture ? 'start+picture' : 'start'}${floor ? '+floor' : ''}`); }, finish: async () => { log.push('finish'); }, cancel: async () => { log.push('cancel'); }, skipPicture: async (all) => { log.push(all ? 'no picture' : 'not sharp'); }, startFloor: async (whole) => { log.push(`floor ${whole}`); }, skipFloor: async () => { log.push('skip floor'); } }),
    fx: (name) => log.push(`fx ${name}`), say: (text, about, quiet) => said.push(about === 'find' ? quiet : text),
    dropPicture: async (id) => { dropped.push(id); }, left: (how) => log.push(`left ${how}`), notSaved: () => log.push('not saved'),
    about: { appVersion: '1', phoneModel: 'test' }, ...(o.depth ? { depth: o.depth } : {}), ...(o.floor ? { floor: o.floor } : {}),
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

// ---- the floor lap (scan/floorLap.ts) ----

const EIGHTEEN = Array.from({ length: LAP.bins }, (_, i) => i);
/** A whole turn on a phone with the switch on, and the native side ready for a lap. Offered once its finds are stored. */
async function lapped(o = {}, bins = ALL) {
  const { native = true, ...rest } = o;
  const r = await found({ floor: () => true, ...rest, finds: { ...(native ? { floor: true } : {}), ...o.finds } }, bins);
  let t = 1000;
  r.lap = (x = {}, ms = 1000) => r.scan.onProgress({ floorLap: { step: 'turn', bins: EIGHTEEN.map((i) => i < (x.n ?? 0)), slow: false, fast: false, tilt: null, ...x, n: undefined } }, (t += ms));
  r.over = (end) => r.lap({ step: 'end', end });
  r.asked = () => r.log.filter((x) => x.startsWith('floor ') || x === 'skip floor');
  r.view = () => r.scan.get().floor;
  if (!o.wait) await r.settle();
  return r;
}
const ENDS = [FLOOR.done, FLOOR.skipped, FLOOR.enough];
const endLines = (r) => r.said.filter((x) => ENDS.includes(x));

test('floor lap: with the switch off every call to the camera is the same, in the same order', async () => {
  const run = async (o) => {
    const r = await found(o);
    r.plan();
    r.scan.send({ type: 'shutter' });
    r.end();
    await r.settle();
    r.sweep(ARC);
    await r.settle();
    return { log: r.log, said: r.said, scans: r.rec().scans, floor: [r.scan.get().floor, r.scan.get().floorNote, r.scan.get().floorEnds, r.scan.get().floorHot] };
  };
  const today = await run({});
  assert.deepEqual(await run({ floor: () => false }), today);
  assert.deepEqual(today.floor, [null, null, false, false]);
  assert.ok(!today.log.some((x) => /floor/.test(x)));
  // On, but the phone can't: nothing more than the question at the start, and the reason on the screen (here it is a later turn already)
  const on = await run({ floor: () => true });
  assert.deepEqual({ ...on, log: on.log.map((x) => x.replace('+floor', '')) }, today);
});

test('floor lap: asked for with the first turn only, offered when its finds are on the phone', async () => {
  const r = await lapped({ wait: true });
  assert.ok(r.log.includes('start+picture+floor'));
  assert.deepEqual([r.view()?.step, roomPill(r.scan.get(), 'ready').text, r.asked()], ['wait', 'One moment', []], 'not before they are stored');
  await r.settle();
  assert.deepEqual([r.asked(), r.said.at(-1), r.view().step, roomPill(r.scan.get(), 'ready')], [['floor true'], FLOOR.offer, 'tilt', { text: FLOOR.tilt, warn: false }]);
  // What was on the phone when it began: both finds and the place
  const copy = createDb(new Memory(r.memory.history.at(-1)), { now: r.time.now, newId: () => 'x', after: r.time.after, zone: () => ({ name: 'Asia/Kolkata', offsetMin: 330 }) });
  await copy.open();
  await copy.load(r.target.get().placeId);
  assert.equal(copy.getPlace(r.target.get().placeId).rec.finds.length, 2);
  r.over('done');
  r.plan();
  r.end();
  r.time.pass(LAP.lineMs);
  r.scan.send({ type: 'shutter' });
  assert.equal(r.log.at(-1), 'start', 'none from the other places');
});

test('floor lap: asked for, and it can not be: the screen says so and why, and no voice does', async () => {
  for (const [why, text] of [
    ['heat', FLOOR.noneHeat], ['memory', FLOOR.noneMemory], ['turn', FLOOR.noneTurn], ['picture', FLOOR.nonePicture], ['depth', FLOOR.noneDepth],
    ['camera', FLOOR.none], ['other', FLOOR.none], [undefined, FLOOR.none],
  ]) {
    const r = await lapped({ native: false, layout: null, finds: { floorWhy: why } });
    const s = r.scan.get();
    assert.deepEqual([s.floorNote, s.floor, s.floorHot, s.canSkip, r.asked(), r.said.includes(FLOOR.offer), endLines(r)], [text, null, why === 'heat', true, [], false, []], why);
    assert.ok(L.endingScan(r.m()), 'it stands under "Building your room"');
    r.end({ layout: null });
    assert.deepEqual([r.m().phase, r.scan.get().floorNote, r.scan.get().floorHot], ['building', text, false], 'the torch may be used again');
  }
  // The native side gave up in the second before the finds, or got no answer
  for (const wait of [true, false]) {
    const r = await room({ layout: ONE, depth: () => null, floor: () => true });
    r.scan.start(OK);
    r.open();
    r.views(ALL);
    r.scan.onState('analysing');
    if (!wait) r.scan.onProgress({ roomFinds: { floor: true, spots: [], views: 36, coverage: ALL.map(() => true), startBearing: 100, epoch: 1, error: null } }, 9);
    r.scan.onProgress({ floorLap: { step: 'end', end: 'heat', bins: [] } }, 10);
    assert.deepEqual([r.scan.get().floorNote, r.scan.get().floorHot, r.scan.get().floor, endLines(r)], [FLOOR.noneHeat, true, null, []]);
  }
  // Without the switch nobody asked, so there is nothing to say
  const off = await found({ finds: { floorWhy: 'heat' } });
  assert.equal(off.scan.get().floorNote, null);
});

test('floor lap: a store that fails, a turn that was not whole, "Finish now" halfway: no lap, and it is not spoken of', async () => {
  const bad = await lapped({ wait: true });
  bad.memory.fail = (op) => (op === 'write' ? 'E_DISK' : null);
  await bad.settle();
  assert.deepEqual([bad.asked(), bad.view(), bad.said.includes(FLOOR.offer)], [['floor false'], null, false]);
  const half = await lapped({ stop: 'finishNow' }, ALL.slice(0, 18));
  assert.deepEqual([half.asked(), half.view(), half.said.includes(FLOOR.offer)], [['floor false'], null, false]);
  const paused = await lapped({ stop: 'shutter' });
  assert.deepEqual([paused.asked(), paused.view(), paused.said.includes(FLOOR.offer)], [['floor false'], null, false]);
  // 32 parts when its time was up: no whole turn, though the native side offers it
  const near = await room({ layout: ONE, depth: () => null, floor: () => true });
  near.asked = () => near.log.filter((x) => x.startsWith('floor '));
  near.scan.start(OK);
  near.open();
  near.views(ALL.slice(0, 32));
  near.scan.onState('analysing');
  near.scan.onProgress({ roomFinds: { floor: true, spots: [], views: 32, coverage: ALL.map((i) => i < 32), startBearing: 100, epoch: 1, error: null } }, 9);
  for (let i = 0; i < 3; i++) { await near.db.flush(); await tick(); }
  assert.deepEqual([near.asked(), near.scan.get().floor], [['floor false'], null]);
  for (const [r, note] of [[bad, FLOOR.none], [half, FLOOR.noneTurn], [paused, null], [near, FLOOR.noneTurn]]) {
    r.scan.onProgress({ floorLap: { step: 'end', end: 'other', bins: [] } }, 99);
    assert.deepEqual([endLines(r), r.scan.get().floorNote], [[], note]);
  }
});

test('floor lap: either side may have ended the turn', async () => {
  const js = await lapped(); // every part was seen here first
  assert.ok(js.log.includes('finish'));
  assert.deepEqual(js.asked(), ['floor true']);
  // The native side ended it; a few of its views were never heard of here
  const r = await room({ layout: ONE, depth: () => null, floor: () => true });
  r.scan.start(OK);
  r.open();
  r.views(ALL.slice(0, 33));
  r.scan.onState('analysing');
  r.scan.onProgress({ roomFinds: { floor: true, spots: [], views: 36, coverage: ALL.map(() => true), startBearing: 100, epoch: 1, error: null } }, 9);
  for (let i = 0; i < 3; i++) { await r.db.flush(); await tick(); }
  assert.ok(!r.log.includes('finish'));
  assert.deepEqual([r.log.at(-1), r.said.at(-1)], ['floor true', FLOOR.offer]);
});

test('floor lap: every way it ends gives one result and one line', async () => {
  for (const [end, line, none] of [
    ['done', FLOOR.done, null], ['skip', FLOOR.skipped, null], ['heat', FLOOR.enough, FLOOR.noneHeat], ['memory', FLOOR.enough, FLOOR.noneMemory],
    ...['tilt', 'still', 'long', 'camera', 'other'].map((e) => [e, FLOOR.enough, FLOOR.none]),
  ]) {
    const r = await lapped({ layout: null });
    r.lap({ n: 3 });
    if (end === 'skip') r.scan.skipFloor();
    r.over(end);
    r.over(end);
    if (end === 'camera') r.time.pass(LAP.reasonMs);
    assert.deepEqual([endLines(r), r.scan.get().floorNote, r.view(), r.m().phase], [[line], line, null, 'scanning'], `${end}: seen too, for a phone whose voice is off`);
    assert.deepEqual([r.log.includes('fx done'), r.scan.get().floorHot], [end === 'done', end === 'heat'], end);
    assert.ok(L.endingScan(r.m()), 'Building your room');
    r.plan(null);
    r.end({ layout: null });
    assert.equal(r.said.at(-1), line, 'nothing cuts the line off');
    assert.equal(r.m().phase, 'scanning', 'the result waits for the line');
    r.time.pass(LAP.lineMs);
    assert.equal(r.scan.get().floorNote, none, end);
    await r.settle();
    assert.deepEqual([r.m().phase, r.m().outcome, endLines(r), r.rec().finds.length, r.rec().rooms[0].pictureId, r.dropped], ['done', 'finished', [line], 2, 'roompic.a', []], end);
  }
});

test('floor lap: what is made of the turn comes after it, and the number under "Building your room" goes on from there', async () => {
  const r = await lapped({ layout: null });
  r.scan.onProgress({ roomWindows: [16, 16] }, 10);
  r.lap({ n: 5 });
  r.over('done');
  const seen = [r.scan.get().work];
  assert.ok(L.endingScan(r.m()) && r.view() === null, 'Building your room');
  for (let k = 1; k <= 24; k++) {
    r.scan.onProgress({ roomBuild: [k, 24] }, 20 + k);
    seen.push(r.scan.get().work);
  }
  near(seen[0], 0.25, 1e-9);
  near(seen.at(-1), 0.85, 1e-9);
  assert.ok(seen.every((x, i) => i === 0 || x > seen[i - 1] + 0.02), 'every step is seen');
  // The time for that begins with the end of the lap: a slow phone may take its time
  r.time.pass(WAIT.analyse - 1_000);
  assert.equal(r.m().phase, 'scanning');
  r.end({ layout: null });
  await r.settle();
  assert.equal(r.m().outcome, 'finished');
  // Without a lap it is as it was
  const off = await found({});
  off.scan.onProgress({ roomWindows: [16, 16] }, 10);
  near(off.scan.get().work, 0.65, 1e-9);
});

test('floor lap: one touch never costs the floor (31 December: the big button was pressed at "Perfect angle")', async () => {
  const r = await lapped();
  const pill = () => roomPill(r.scan.get(), 'ready');
  r.lap({ n: 2 });
  r.scan.floorRing();
  r.scan.floorRing();
  assert.deepEqual([r.asked(), r.view().step, pill(), r.said.filter((x) => x === FLOOR.auto).length], [['floor true'], 'turn', { text: FLOOR.auto, warn: false }, 1]);
  r.time.pass(LAP.autoMs);
  assert.equal(pill().text, FLOOR.about);
  r.scan.askSkipFloor();
  assert.deepEqual([r.asked(), r.view().sure, pill()], [['floor true'], true, { text: FLOOR.sure, warn: true }]);
  r.time.pass(LAP.sureMs);
  assert.deepEqual([r.view().sure, pill().text], [false, FLOOR.about], 'forgotten');
  r.scan.askSkipFloor();
  assert.deepEqual(r.asked(), ['floor true'], 'that was the first one again');
  r.scan.askSkipFloor();
  assert.deepEqual([r.asked(), r.view()], [['floor true', 'skip floor'], null]);
  // A call in the middle of it: they see why there is no floor
  const cut = await lapped();
  cut.lap({ n: 5 });
  cut.scan.interrupt('call');
  assert.equal(cut.scan.get().floorNote, FLOOR.noneCut);
});

test('floor lap: Skip and the news of it, or no news at all; it never pauses the scan', async () => {
  const r = await lapped();
  r.lap({ n: 2 });
  r.scan.skipFloor();
  r.scan.skipFloor();
  assert.deepEqual([r.asked(), r.view(), endLines(r), r.m().phase], [['floor true', 'skip floor'], null, [], 'scanning'], 'gone from the screen at once');
  r.time.pass(LAP.skipMs);
  assert.deepEqual(endLines(r), [FLOOR.skipped]);
  r.over('skip');
  assert.deepEqual([endLines(r), r.m().phase], [[FLOOR.skipped], 'scanning']);
  // The native side is silent for ever
  const s = await lapped();
  s.time.pass(LAP.lostMs);
  assert.deepEqual([endLines(s), s.view()], [[FLOOR.enough], null]);
  // The result comes without a word about the lap
  const q = await lapped({ layout: null });
  q.end({ layout: null });
  q.time.pass(LAP.lineMs);
  assert.deepEqual([endLines(q), q.m().phase], [[FLOOR.enough], 'building']);
});

test('floor lap: a second tap on "Skip the floor" does nothing, and neither does one that comes as the lap ends', async () => {
  for (const [name, end] of [['skip', (r) => r.scan.skipFloor()], ['done', (r) => r.over('done')], ['heat', (r) => r.over('heat')]]) {
    const r = await lapped({ layout: null });
    assert.equal(r.scan.get().floorEnds, false);
    r.lap({ n: 3 });
    end(r);
    const nothingToPress = () => { const s = r.scan.get(); return [s.floor, s.canSkip, s.floorEnds]; };
    assert.deepEqual(nothingToPress(), [null, false, true], name);
    r.scan.skipPicture(); // the tap that was on its way
    if (name === 'skip') r.over('skip');
    r.time.pass(LAP.lineMs - 1);
    assert.deepEqual(nothingToPress(), [null, false, true], name);
    r.scan.skipPicture();
    r.time.pass(1);
    assert.deepEqual([nothingToPress(), r.log.includes('no picture')], [[null, true, false], false], `${name}: then it may be left out`);
    r.end({ layout: null });
    await r.settle();
    assert.deepEqual([r.rec().rooms[0].pictureId, r.dropped, r.m().visits.length], ['roompic.a', [], 1], name);
  }
});

test('floor lap: the camera went away because the app was hidden: not a word into the background', async () => {
  const r = await lapped();
  r.over('camera');
  assert.deepEqual([r.view(), endLines(r)], [null, []]);
  r.time.pass(LAP.reasonMs - 1);
  r.scan.interrupt('hidden');
  r.time.pass(LAP.lineMs);
  assert.deepEqual([r.m().phase, endLines(r)], ['paused', []]);
  // The result can't overtake it either
  const q = await lapped({ layout: null });
  q.over('camera');
  q.end({ layout: null });
  assert.deepEqual([endLines(q), q.m().phase], [[FLOOR.enough], 'scanning']);
  q.time.pass(LAP.lineMs);
  assert.deepEqual([endLines(q), q.m().phase], [[FLOOR.enough], 'building']);
});

test('floor lap: when the native side ended the turn, lowering the phone fast is no "Lost my place"', async () => {
  const start = async (floor) => {
    const r = await room({ layout: ONE, depth: () => null, floor: () => floor });
    r.scan.start(OK);
    r.open();
    r.views(ALL.slice(0, 33));
    r.scan.onState('analysing');
    r.fast = () => { r.motion(260, 600); return r.m().phase; };
    return r;
  };
  const r = await start(true);
  assert.equal(r.fast(), 'scanning', 'before the finds');
  r.scan.onProgress({ roomFinds: { floor: true, spots: [], views: 36, coverage: ALL.map(() => true), startBearing: 100, epoch: 1, error: null } }, 9);
  for (let i = 0; i < 3; i++) { await r.db.flush(); await tick(); }
  assert.deepEqual([r.said.at(-1), r.fast()], [FLOOR.offer, 'scanning'], 'in the lap');
  r.scan.onProgress({ floorLap: { step: 'end', end: 'done', bins: [] } }, 10);
  assert.deepEqual([r.fast(), r.said.at(-1)], ['scanning', FLOOR.done], 'and after it');
  assert.equal((await start(false)).fast(), 'lost', 'as today without the switch');
});

test('floor lap: an answer of the store for an older turn begins nothing', async () => {
  const r = await lapped({ wait: true });
  r.scan.send({ type: 'back' });
  r.scan.send({ type: 'keepGoing' });
  await r.settle();
  assert.ok(!r.asked().includes('floor true'));
  assert.ok(!r.said.includes(FLOOR.offer));
});

test('floor lap: the screen, the camera and the switch', () => {
  const read = (f) => readFileSync(new URL(`../src/r3/${f}`, import.meta.url), 'utf8');
  const screen = read('screens/CameraScreen.tsx');
  const body = (from, to) => { const i = screen.indexOf(from); assert.ok(i >= 0, from); return screen.slice(i, screen.indexOf(to, i)); };
  const before = (text, a, b) => assert.ok(text.indexOf(a) >= 0 && text.indexOf(a) < text.indexOf(b), `${a} before ${b}`);
  // The big button only answers, and Back asks once more: neither may cost the floor with one touch. They never pause a turn that is over, nor ask whether to leave
  const press = body('const press = () => {', '\n  };');
  before(press, 'if (lap) return room.floorRing();', "room.send({ type: 'shutter' })");
  before(press, 'if (scan.floorEnds) return;', "room.send({ type: 'shutter' })");
  before(body('const back = () => {', '\n  };'), "if (lap && lap.step !== 'wait') return room.askSkipFloor();", "room.send({ type: 'back' })");
  assert.match(screen, /const lap = isRoom \? scan\.floor : null;/);
  assert.match(screen, /const building = isRoom && !lap && /, '"Building your room" does not cover it');
  assert.match(screen, /button=\{lap \? \(\s*<LapRing lap=\{lap\} onPress=\{press\} \/>/);
  assert.doesNotMatch(screen, /room\.skipFloor/, 'nothing on the screen skips it with one tap');
  assert.match(screen, /\{granted && isRoom && !over && !lap \? <Liquid /);
  assert.match(screen, /onAdd=\{canAddPlace\(m\) && !scan\.floorEnds \?/);
  assert.match(screen, /scan\.floorNote \? <Txt [^>]*accessibilityLiveRegion="polite">\{scan\.floorNote\}/);
  // The lap has the torch itself, and a phone that is too warm for it gets a rest
  assert.match(screen, /const rests = lap !== null \|\| \(isRoom && scan\.floorHot\);/);
  assert.match(screen, /previewTorch=\{[^}]*!rests/);
  const session = read('screens/camera/session.ts');
  assert.match(session, /floor: \(\) => floorOn\(\{ get: \(key\) => Glint\.getPref\(key\) \}\)/);
  assert.match(session, /\.\.\.\(floor \? \{ floor: true \} : \{\}\)/);
  assert.match(session, /startFloor: async \(whole\) => \(await view\(\)\)\.startFloor\(whole\)/);
  assert.match(session, /skipFloor: async \(\) => \(await view\(\)\)\.skipFloor\(\)/);
  assert.deepEqual([null, undefined, 'off', 'on'].map((v) => floorOn({ get: () => v })), [false, false, false, true]);
  assert.equal(floorOn({ get: () => { throw new Error('old build'); } }), false);
});

test('floor lap: the distances are stored while it runs, and said after it', async () => {
  const r = await lapped();
  r.plan();
  assert.ok(r.rec().scans[0].spots[0].layout, 'stored at once');
  assert.deepEqual([r.sees()[2], r.said.at(-1), r.m().soon], [undefined, FLOOR.offer, null]);
  assert.ok(r.view(), 'and the lap is what is shown');
  r.over('done');
  assert.equal(r.said.at(-1), FLOOR.done);
  r.time.pass(LAP.lineMs);
  assert.equal(r.said.at(-1), 'Behind something. Turn to the arrow and take about 2 steps.');
  r.end();
  assert.equal(r.m().phase, 'moving');
  // The same before it has begun, and while the native side is still to say that it was skipped
  for (const skip of [false, true]) {
    const q = await lapped({ wait: !skip });
    if (skip) q.scan.skipFloor();
    q.plan();
    assert.deepEqual([q.m().soon, q.said.filter((x) => /Turn to the arrow/.test(x))], [null, []], `skip ${skip}`);
    await q.settle();
    if (!skip) assert.deepEqual([q.view().step, q.m().soon], ['tilt', null]);
    q.over(skip ? 'skip' : 'done');
    q.time.pass(LAP.lineMs);
    assert.match(q.said.at(-1), /Turn to the arrow/);
  }
});

test('floor lap: what the pill and the voice say, and how often', async () => {
  const r = await lapped();
  const pill = () => roomPill(r.scan.get(), 'ready');
  const from = r.said.length;
  r.lap({ step: 'tilt', tilt: 'high' });
  assert.deepEqual([pill(), r.said.length], [{ text: FLOOR.tilt, warn: false }, from], 'the offer is still being said');
  r.lap({ step: 'tilt', tilt: 'low' }, LAP.offerMs);
  assert.deepEqual([pill(), r.said.at(-1)], [{ text: FLOOR.higher, warn: true }, FLOOR.higher]);
  r.lap({ n: 1 });
  assert.deepEqual([pill(), r.view().bins], [{ text: FLOOR.about, warn: false }, EIGHTEEN.map((i) => (i < 1 ? 1 : 0))]);
  r.lap({ n: 2, fast: true });
  assert.deepEqual([pill(), r.said.at(-1)], [{ text: SCAN.slow, warn: true }, FLOOR.higher], 'not twice within 4 s');
  r.lap({ n: 2, fast: true }, LAP.hintMs);
  assert.equal(r.said.at(-1), SCAN.slow);
  r.lap({ n: 3, slow: true }, LAP.hintMs);
  r.lap({ n: 3, slow: true }, LAP.hintMs);
  assert.deepEqual([pill().text, r.said.filter((x) => x === FLOOR.faster).length], [FLOOR.faster, 1]);
  r.lap({ n: 9 });
  r.lap({ n: 10 });
  assert.equal(r.said.filter((x) => x === FLOOR.half).length, 1);
  // Turning fast is no reason to say it to the scan
  r.motion(120, 3000);
  assert.deepEqual([r.m().phase, pill().text], ['scanning', FLOOR.about]);
});

test('floor lap: the tilt guide asks for the angle that leaves no hole under the feet', async () => {
  const r = await lapped();
  assert.deepEqual(r.view().aim, AIM, 'before the native side has said it');
  r.lap({ step: 'tilt', tilt: 'high', aim: [54, 65] });
  assert.deepEqual(r.view().aim, [54, 65]);
  // elevation of the camera -> degrees still to go: over 0 = further down
  for (const [elevation, missing] of [[10, 56], [0, 56], [-13.2, 43], [-46, 10], [-55.4, 1], [-56, 0], [-60, 0], [-67, 0], [-70.5, -4], [-95, -23]]) {
    assert.equal(tiltOf(elevation, AIM).missing, missing, `${elevation}`);
  }
  assert.deepEqual([tiltOf(12, AIM).down, tiltOf(-95, AIM).down], [0, 90]);
  assert.deepEqual([FLOOR.down(10), FLOOR.up(4)], ['Tilt down 10°', 'Tilt up 4°']);
  assert.equal(arcPath(0, 0, 10, 0, 90), 'M 10.00 0.00 A 10 10 0 0 1 0.00 10.00');
  // the native side works the same angle out of the lens: 56 on the A52s, whose picture ends 35.3 degrees below its middle
  const kt = readFileSync(new URL('../modules/glint/android/src/main/java/expo/modules/glint/FloorLap.kt', import.meta.url), 'utf8');
  const [, sum] = kt.match(/fun steep\(half: Double\) = \(([\d.]+) - half\)/);
  assert.equal(Number(sum) - 35.3, AIM[0]);
  assert.match(kt, new RegExp(`DOWN_MORE = ${AIM[1] - AIM[0]}\\.0`));
});

test('floor lap: hidden, too warm, left, thrown away or taken from the screen: it ends without a line', async () => {
  for (const [name, stop, phase] of [
    ['hidden', (r) => r.scan.interrupt('hidden'), 'paused'], ['hot', (r) => r.scan.send({ type: 'heat', thermal: 5 }), 'paused'], ['left', (r) => r.scan.send({ type: 'back' }), 'leaving'],
  ]) {
    const r = await lapped();
    stop(r);
    assert.deepEqual([r.m().phase, r.view(), r.asked().at(-1)], [phase, null, 'skip floor'], name);
    r.over('camera');
    r.end();
    await r.settle();
    assert.deepEqual([endLines(r), r.rec().finds.length, r.m().sweep], [[], 2, null], name);
  }
  const later_ = await lapped();
  later_.plan();
  later(later_);
  await later_.settle();
  assert.deepEqual([later_.log.at(-1), later_.sees().slice(0, 2), endLines(later_)], ['left saved', [2, ['done', 'todo']], []]);
  // Gone while the result waited for the last line: its picture belongs to nobody
  const gone = await lapped();
  gone.over('done');
  gone.end();
  gone.scan.dispose();
  assert.deepEqual(gone.dropped, ['roompic.a']);
});

test('floor lap: the wait for the result begins again when it is over', async () => {
  const r = await lapped();
  r.time.pass(70_000);
  r.over('done');
  r.time.pass(LAP.lineMs);
  r.time.pass(WAIT.analyse - LAP.lineMs - 1);
  assert.equal(r.scan.get().sweep, 'analysing');
  r.time.pass(1);
  assert.notEqual(r.scan.get().sweep, 'analysing');
  assert.equal(r.rec().finds.length, 2);
  // Also when they leave the app late in the lap: the picture is made only after it, and is not thrown away for coming then
  const h = await lapped({ layout: null });
  h.time.pass(120_000);
  h.scan.interrupt('hidden');
  h.over('camera');
  h.time.pass(60_000);
  assert.deepEqual([h.m().phase, h.scan.get().sweep], ['paused', 'analysing']);
  h.end({ layout: null });
  await h.settle();
  assert.deepEqual([h.dropped, h.rec().rooms[0].pictureId, endLines(h)], [[], 'roompic.a', []]);
});

test('floor lap: its words are about the floor and nothing else', () => {
  for (const s of Object.values(FLOOR)) assert.doesNotMatch(typeof s === 'function' ? s(9) : s, /lens|camera|find|check|look|safe|hidden|scan/i);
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

const analysis = (spots, o = {}) => ({ scanId: 'scan_1', enoughViews: true, spots, overview: 'wide', width: 960, height: 1280, ...o });
const STAGE = { w: 411, h: 914 };
/** In the middle of the corners. */
const glint = (id, score, band = 'look_closer') => ({ id, x: 480, y: 640, score, band, dropped: null, reasons: [], features: {}, cropLit: 'lit', cropUnlit: 'dark' });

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
    db, target, findId, after: time.after, views: () => 5, stage: () => STAGE, kept: o.kept, analyse: async () => { if (answer instanceof Error) throw answer; return answer; },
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
  assert.equal(answerWords(none.scan.get().answer, null).title, 'No lens seen');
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

test('close-up: the inside of the corners, in px of the first view', () => {
  const p = askedPart(STAGE, { width: 960, height: 1280 });
  assert.deepEqual(Object.values(p).map(Math.round), [236, 374, 724, 933]);
  // On a wide window the picture is cut above and below, not at the sides
  const wide = askedPart({ w: 800, h: 900 }, { width: 960, height: 1280 });
  assert.deepEqual([Math.round(wide.x0), Math.round(wide.x1)], [37, 923]);
  assert.ok(wide.y0 > 374 && wide.y1 < 933);
  assert.equal(askedPart({ w: 0, h: 0 }, { width: 960, height: 1280 }), null, 'not laid out yet');
  const screen = readFileSync(new URL('../src/r3/screens/CameraScreen.tsx', import.meta.url), 'utf8');
  assert.match(screen, /<ObjectFrame [^\n]*cornersOn\(stage\)/, 'the corners on the screen are the ones that count');
  assert.equal(cornersOn(STAGE).left, 31);
  const session = readFileSync(new URL('../src/r3/screens/camera/session.ts', import.meta.url), 'utf8');
  assert.match(session, /stage: \(\) => hooks\.stage,/, 'and the close-up is told how big the screen is');
});

const at = (id, score, x, y) => ({ ...glint(id, score), x, y });

test('close-up of a find: a shine outside the corners is not its answer, and changes nothing', async () => {
  // Also with a faint one inside: a clear one beside it means that the thing was not held in the corners
  const faint = { ...at(1, 0.71, 405, 900), band: 'uncertain' };
  for (const [find, more] of [['unsure', []], ['confirmed', []], ['unsure', [faint]]]) {
    const c = await closeUp(analysis([at(0, 0.95, 900, 640), ...more]), { find });
    await c.go();
    const { answer } = c.scan.get();
    const [f] = c.rec().finds;
    assert.deepEqual([f.verdict, f.userVerdict], ['unsure', find === 'unsure' ? 'none' : 'confirmed']);
    assert.deepEqual([answer.glint.elsewhere, answer.glint.photos.map((p) => p.kind)], ['beside', ['closeUp']], 'the whole picture, not the cut-out of the other thing');
    assert.deepEqual(answerWords(answer, f).text, CLOSE_UP.elsewhere.beside, 'also when it is confirmed already');
    assert.deepEqual([c.rec().observations.length, c.rec().observations[1].elsewhere, c.rec().observations[1].band], [2, 'beside', 'none']);
    assert.ok(!c.log.includes('fx found'));
  }
});

test('close-up of a find: two things inside the corners shone back, so neither is taken for it', async () => {
  const c = await closeUp(analysis([at(0, 0.91, 620, 500), at(1, 0.81, 660, 790)]), { find: 'unsure' });
  await c.go();
  const { answer } = c.scan.get();
  assert.deepEqual([answer.glint.elsewhere, c.rec().finds[0].verdict, answer.glint.photos.length], ['several', 'unsure', 1]);
  assert.equal(answerWords(answer, c.rec().finds[0]).text, CLOSE_UP.elsewhere.several);
  // Two marks on one thing are one, and what is outside doesn't count against it
  const one = await closeUp(analysis([at(0, 0.95, 500, 600), at(1, 0.8, 520, 625), at(2, 0.9, 900, 300)]), { find: 'unsure' });
  await one.go();
  assert.deepEqual([one.scan.get().answer.glint.elsewhere, one.rec().finds[0].verdict], [undefined, 'likely']);
  // Neither does a weak one beside a clear one; of two weak ones nobody can tell
  const faint = async (score, band) => {
    const x = await closeUp(analysis([{ ...at(0, score, 500, 600), band }, { ...at(1, 0.4, 660, 790), band: 'uncertain' }]), { find: 'unsure' });
    await x.go();
    return x.scan.get().answer.glint.elsewhere;
  };
  assert.deepEqual([await faint(0.95, 'look_closer'), await faint(0.5, 'uncertain')], [undefined, 'several']);
  // The strongest of the picture is outside: the measured rule for "Likely" was only ever about the strongest
  const second = await closeUp(analysis([at(0, 0.9, 500, 600), at(1, 0.95, 900, 300)]), { find: 'unsure' });
  await second.go();
  assert.equal(second.rec().finds[0].verdict, 'unsure');
});

test('close-up of a find: a lens in its barrel goes before other shines inside the corners', async () => {
  const lens = (x) => ({ ...x, features: { barrelPx: 40 } });
  const go = async (spots) => {
    const c = await closeUp(analysis(spots), { find: 'unsure' });
    await c.go();
    return [c.scan.get().answer.glint.elsewhere, c.rec().finds[0].verdict];
  };
  const can = at(1, 0.91, 614, 507);
  assert.deepEqual(await go([lens(at(0, 0.97, 646, 627)), can]), [undefined, 'likely']);
  assert.deepEqual(await go([lens(at(0, 0.9, 646, 627)), { ...can, score: 0.95 }]), ['several', 'unsure'], 'only when it is the strongest too');
  assert.deepEqual(await go([lens(at(0, 0.97, 646, 627)), lens(can)]), ['several', 'unsure'], 'two of them');
});

test('close-up of a find: told to the way back only when it has an answer', async () => {
  for (const [x, kept] of [[480, 1], [900, 0]]) {
    const calls = [];
    const c = await closeUp(analysis([at(0, 0.95, x, 640)]), { find: 'unsure', kept: (_, id) => calls.push(id) });
    await c.go();
    assert.equal(calls.length, kept);
  }
});

test('close-up of something new: it has no place yet, so the strongest shine is it, wherever it is', async () => {
  const c = await closeUp(analysis([at(0, 0.95, 900, 300), at(1, 0.8, 480, 640)]));
  await c.go();
  assert.deepEqual([c.scan.get().answer.glint.verdict, c.rec().finds[0].verdict], ['likely', 'likely']);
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
const optics = { focalPx: 905, frameW: 960, frameH: 1280 };
const stage = { w: 393, h: 852 };
const shown = { optics, stage };
const way = { rel: 30, elevation: 0, heading: { bearing: 100, session: 's:1' } };
const look = (over = {}) => ({ id: 'o', findId: 'f', scanId: 'scan1', spotKey: 'middle', at: 1, direction: way, torchOnPhotoId: null, ...over });
/** The picture's 0 is 10 degrees to the left of the find's: the find is at 40 on it */
const ROOM_PICTURE = { pictureId: 'pic', pictureFrom: { scanId: 'scan1', spotKey: 'middle', heading: { bearing: 90, session: 's:1' } } };
const NO_PICTURE = { pictureId: null };
const goal = (room = ROOM_PICTURE, over) => G.goalOf([look(over)], room);

/** Take me there, with a clock: at(ms, bearing, elevation) moves the phone there, 20 readings a second. */
function guiding({ to = goal(), session = 's:1', by = shown } = {}) {
  let [t, lead, pose, s] = [0, G.newLead(), null, session];
  const step = (b, e) => {
    t += 50;
    pose = [b, e];
    lead = G.moved(lead, { t, bearing: ((b % 360) + 360) % 360, elevation: e, matrix: matrix(b, e), heading: s === null ? null : { bearing: ((b % 360) + 360) % 360, session: s } }, to, by);
    return lead.view;
  };
  const g = {
    get t() { return t; }, get lead() { return lead; }, get view() { return lead.view; },
    session: (next) => { s = next; },
    /** holds the phone there for this long */
    at: (b, e = 0, ms = 50) => {
      for (let i = 0; i < ms / 50; i++) step(b, e);
      return lead.view;
    },
    /** an answer about the frame of 100 ms ago; the phone was still */
    answer: (p) => { lead = G.answered(lead, { lockMs: 40, frameW: 960, frameH: 1280, ...p }, t, to, by); },
    /** recognised in a world direction */
    lock: (b, e = 0, over = {}) => {
      const [r, u, f] = inCamera(matrix(...pose), dirFromBearing(b, e));
      g.answer({ lock: { x: 0.5 + (905 * r) / f / 960, y: 0.5 - (905 * u) / f / 1280, score: 0.9, margin: 0.3, scale: 1, by: 'scene', sure: true, ...over } });
    },
    /** the picture says the camera looks this way, in the picture's directions */
    facing: (bearing, elevation = pose[1], over = {}) => g.answer({ lock: null, facing: { bearing, elevation, matches: 60, ...over } }),
  };
  return g;
}
const CLAIMS = [WAY.walk, WAY.ahead, WAY.here, GUIDE.seen];

test('guide: only a direction. It leads there, and then says "about here" with a wide circle, never "there"', () => {
  const g = guiding({ to: goal(NO_PICTURE) });
  assert.deepEqual([g.at(60).words, g.view.arrow, g.at(200).words, g.at(320).words], [WAY.right, true, WAY.left, WAY.behind]);
  const on = g.at(130);
  assert.deepEqual([on.state, on.words, on.say, on.reached, on.arrow], ['rough', GUIDE.about, GUIDE.sayAbout, true, false]);
  near(on.mark.x, 196.5, 0.5);
  near(on.mark.y, 426, 0.5);
  // the circle is as large as 15 degrees are in this picture
  near(on.mark.radius, projectDir(matrix(130, 0), dirFromBearing(145, 0), optics, stage, -400).x - 196.5, 0.5);
  // its edges don't flicker
  assert.equal(guiding({ to: goal(NO_PICTURE) }).at(113).words, WAY.right);
  assert.equal(g.at(113).words, GUIDE.about);
  assert.equal(g.at(109).words, WAY.right);
  for (let b = 0; b < 360; b += 3) for (const e of [-40, -10, 20]) assert.ok(!CLAIMS.some((w) => g.at(b, e).words === w || g.view.say === w));
});

test('guide: up and down from the scan only beyond what a metre of walking explains, from a lock at once', () => {
  const g = guiding();
  assert.deepEqual([g.at(130, -24).words, g.at(130, 24).words], [GUIDE.about, GUIDE.about]);
  assert.deepEqual([g.at(130, -40).words, g.view.reached, g.at(130, 40).words], [GUIDE.higher, false, GUIDE.lower]);
  // seen, and below the picture
  g.at(130, 0, 200);
  g.lock(132, -45);
  g.at(130, 0, 400);
  g.lock(132, -45);
  const v = g.at(130, 0);
  assert.deepEqual([v.state, v.words, v.mark, v.arrow], ['seen', GUIDE.lower, null, false]);
  assert.ok(v.point > 150, 'the small arrow points down');
});

test('guide: recognised, tight ring and "Walk towards it"; the ring stays on the thing, then it is kept, then rough again', () => {
  const g = guiding();
  g.at(125, 0, 300);
  g.lock(135, -5);
  let v = g.at(125);
  assert.deepEqual([v.state, v.words, v.say, v.mark.radius < 40, v.reached], ['seen', GUIDE.seen, WAY.walk, true, true]);
  const x = v.mark.x;
  assert.ok(g.at(130).mark.x < x - 40, 'the phone turns on, the ring stays on the thing');
  near(g.at(135, -5).mark.x, 196.5, 1);
  // then a circle that grows until it is the rough one: walking, the place is soon beside the thing
  let last = 0;
  const states = [];
  for (let i = 0; i < 160; i++) {
    v = g.at(135, -5);
    if (states.at(-1) !== v.state) states.push(v.state);
    assert.ok(v.mark.radius >= last && (v.state !== 'seen' || v.mark.radius === 30), `${v.state} ${v.mark.radius}`);
    if (v.state !== 'seen') assert.notEqual(v.say, WAY.walk);
    if (v.state === 'held') assert.ok(v.words === GUIDE.held ? v.say === GUIDE.sayHeld : v.say === null);
    last = v.mark.radius;
  }
  assert.deepEqual(states, ['seen', 'held', 'rough']);
  assert.deepEqual([v.words, v.mark.radius > 100], [GUIDE.about, true]);
});

test('guide: an answer is as old as its frame, not as its arrival', () => {
  for (const [lockMs, seenMs] of [[40, 1400], [940, 500]]) {
    const g = guiding();
    g.at(130, 0, 2000);
    g.lock(132);
    g.answer({ lockMs, lock: { x: 0.5, y: 0.5, score: 1, margin: 1, scale: 1, by: 'scene', sure: true } });
    const f = guiding();
    f.at(130, 0, 2000);
    f.answer({ lockMs, lock: { x: 0.5, y: 0.5, score: 1, margin: 1, scale: 1, by: 'scene', sure: true } });
    let ms = 0;
    while (f.at(130).state === 'seen') ms += 50;
    near(ms, seenMs, 60);
  }
  // so old that it is only a memory: never "there"
  const g = guiding();
  g.at(130, 0, 3000);
  g.answer({ lockMs: 2000, lock: { x: 0.5, y: 0.5, score: 1, margin: 1, scale: 1, by: 'scene', sure: true } });
  assert.deepEqual([g.at(130).state, g.view.say], ['held', GUIDE.sayHeld]);
});

test('guide: slow answers that agree keep the ring a little longer, answers that move do not', () => {
  const lasts = (step) => {
    const g = guiding();
    g.at(130, 0, 500);
    for (let i = 0; i < 5; i++) { g.lock(130 + i * step); g.at(130, 0, 1200); }
    g.lock(130 + 5 * step);
    let ms = 0;
    while (g.at(130).state === 'seen') ms += 50;
    return ms;
  };
  near(lasts(0), 2400, 60);
  near(lasts(7), 1400, 60);
});

test('guide: after it was recognised twice the place it had then leads, not the one from the scan', () => {
  const g = guiding();
  g.at(150, 0, 300);
  for (let i = 0; i < 3; i++) { g.lock(165); g.at(150, 0, 400); }
  assert.deepEqual([g.at(130, 0, 8000).state, g.view.words], ['rough', WAY.right]);
  assert.equal(g.at(165).words, GUIDE.about);
});

test('guide: recognised outside the picture, the arrow points there and beats the direction from the scan', () => {
  const g = guiding();
  g.at(130, 0, 300);
  assert.equal(g.view.words, GUIDE.about);
  g.lock(95);
  g.at(130, 0, 400);
  assert.equal(g.view.state, 'rough', 'far from where it should be: one answer is not enough');
  g.lock(95);
  const v = g.at(130);
  assert.deepEqual([v.state, v.words, v.arrow, v.mark, v.reached], ['seen', WAY.left, true, null, false]);
  near(v.turn, -35, 1);
});

test('guide: what is not checked by geometry, or is broken, changes nothing', () => {
  const g = guiding();
  g.at(130, 0, 300);
  for (const over of [{ sure: false }, { sure: undefined }, { by: 'thing', sure: undefined, score: 0.99 }, { x: NaN }]) {
    for (let i = 0; i < 4; i++) { g.lock(130, 0, over); g.at(130, 0, 400); }
    assert.equal(g.view.state, 'rough');
  }
  g.lock(130, 0, { by: 'thing' });
  assert.equal(g.at(130).state, 'seen');
  // a frame from before the readings that are kept: nobody knows how the phone was held
  const late = guiding();
  late.at(130, 0, 300);
  late.answer({ lockMs: 3000, lock: { x: 0.5, y: 0.5, score: 1, margin: 1, scale: 1, by: 'scene', sure: true } });
  assert.equal(late.at(130).state, 'rough');
  // the picture was made from another place than the find was seen from: the scene can't say where it is
  const other = goal(ROOM_PICTURE, { spotKey: 'place2' });
  assert.equal(other.scene.own, false);
  const o = guiding({ to: other });
  o.at(130, 0, 300);
  for (let i = 0; i < 4; i++) { o.lock(130); o.at(130, 0, 400); }
  assert.equal(o.view.state, 'rough');
});

test('guide: one wrong lock moves nothing, also between right ones', () => {
  const g = guiding();
  g.at(130, 0, 300);
  g.lock(132);
  g.at(130, 0, 400);
  for (let i = 0; i < 6; i++) {
    g.lock(i % 2 ? 132 : 110 + i);
    const v = g.at(130, 0, 400);
    near(v.turn, 2, 1);
    // while the newest answer says somewhere else the ring opens, and the words wait
    assert.deepEqual([v.state, v.words, v.mark.radius > 100], i % 2 ? ['seen', GUIDE.seen, false] : ['held', GUIDE.seen, true]);
  }
});

test('guide: standing still and well aimed, the title is steady, also with slow answers', () => {
  // ms from one answer to the next, how old each is, and every how many-th is missed: title changes allowed in the minute
  for (const [every, lockMs, miss, most] of [[350, 300, 3, 0], [800, 700, 5, 0], [800, 700, 2, 0], [1300, 1200, 99, 0], [1300, 1200, 4, 24]]) {
    const g = guiding();
    g.at(130, 0, 2000);
    let changes = -1;
    let words;
    let since = -Infinity;
    for (let t = 0; t < 60_000; t += 50) {
      if (t % every === 0 && (t / every) % miss !== miss - 1) g.answer({ lockMs, lock: { x: 0.52, y: 0.5, score: 1, margin: 1, scale: 1, by: 'scene', sure: true } });
      const v = g.at(130);
      if (v.words === words) continue;
      if (words === GUIDE.held) assert.ok(g.t - since >= 1950, 'it can be read before it changes');
      if (t > 8000 || changes < 0) changes++; // it learns first how often they come
      [words, since] = [v.words, g.t];
    }
    assert.ok(changes <= most, `an answer every ${every} ms, one in ${miss} missed: ${changes} changes a minute`);
  }
});

test('guide: an answer now and then doesn’t make the words flicker or be said again and again', () => {
  const g = guiding();
  const say = G.createSpeaker();
  const said = [];
  const words = [];
  g.at(130, 0, 300);
  for (let i = 0; i < 400; i++) { // 20 s, recognised every 1.9 s
    if (i % 38 === 0) g.lock(133);
    const v = g.at(130 + Math.sin(i / 3));
    if (words.at(-1) !== v.words) words.push(v.words);
    const line = say(v.say, g.t);
    if (line) said.push([g.t, line]);
  }
  assert.ok(said.length <= 6, `${said.length} lines in 20 s`);
  for (const [t, line] of said) assert.equal(said.filter(([u, l]) => l === line && Math.abs(u - t) < 8000).length, 1);
  assert.ok(words.every((w) => w === GUIDE.seen || w === GUIDE.held));
  // words that are there for a moment only are not said
  const quick = G.createSpeaker();
  assert.deepEqual([quick('a', 0), quick('b', 200), quick('a', 400), quick('a', 700), quick('a', 800), quick('a', 9000)], [null, null, null, null, 'a', null]);
});

test('guide: what the camera recognises corrects the gyro, smoothly and only after two answers that agree', () => {
  const g = guiding();
  g.at(130, 0, 300);
  near(g.view.turn, 0, 0.1);
  // the gyro is 12 degrees off: the picture says 28 where the gyro says 40
  g.facing(28);
  near(g.at(130, 0, 400).turn, 0, 0.1);
  g.facing(28.5);
  let last = g.view.turn;
  for (let i = 0; i < 60; i++) {
    const { turn } = g.at(130);
    assert.ok(turn >= last - 0.01 && turn - last <= 2.01, 'no jump');
    last = turn;
  }
  near(last, 11.75, 0.5);
});

test('guide: the gyro drifts after the place was recognised: the place turns with the correction, smoothly', () => {
  const g = guiding();
  g.at(130, 0, 300);
  for (let i = 0; i < 4; i++) { g.lock(135); g.facing(40); g.at(130, 0, 400); }
  near(g.view.turn, 5, 0.5);
  // the gyro says 142 now where it said 130
  g.at(142, 0, 5000);
  near(g.view.turn, -7, 0.5);
  let last = g.view.turn;
  for (let i = 0; i < 5; i++) {
    g.facing(40);
    for (let k = 0; k < 8; k++) {
      const { turn } = g.at(142);
      assert.ok(turn >= last - 0.01 && turn - last <= 2.01, 'no jump');
      last = turn;
    }
  }
  near(g.at(142, 0, 2000).turn, 5, 0.5);
  // the 0 was wrong before it was recognised, and nothing had checked it: the place was seen where it is, and stays
  const n = guiding();
  n.at(130, 0, 300);
  for (let i = 0; i < 3; i++) { n.lock(135); n.at(130, 0, 400); }
  for (let i = 0; i < 5; i++) { n.facing(30); n.at(130, 0, 400); }
  near(n.at(130, 0, 5000).turn, 5, 0.5);
});

test('guide: where the camera looks corrects a gyro that still holds only near the find; after a restart from anywhere', () => {
  // from another place the shift from walking is in it: 18 degrees, looking away from the find
  const g = guiding();
  g.at(220, 0, 300);
  for (let i = 0; i < 6; i++) { g.facing(112); g.at(220, 0, 400); }
  near(g.at(220).turn, -90, 0.1);
  g.at(150, 0, 300);
  for (let i = 0; i < 3; i++) { g.facing(50); g.at(150, 0, 400); }
  near(g.at(150, 0, 3000).turn, -10, 0.5);
  // the camera doesn't know where the person stands: no reason to move a gyro that still holds, but after a restart better than nothing
  const weak = guiding();
  weak.at(150, 0, 300);
  for (let i = 0; i < 6; i++) { weak.facing(50, 0, { placed: false }); weak.at(150, 0, 400); }
  near(weak.at(150, 0, 3000).turn, -20, 0.5);
  const lost = guiding({ session: 'new:1' });
  lost.at(220, 0, 300);
  for (let i = 0; i < 2; i++) { lost.facing(130, 0, { placed: false }); lost.at(220, 0, 400); }
  near(lost.at(220).turn, -90, 1);
  const again = guiding({ session: 'new:1' });
  again.at(220, 0, 300);
  for (let i = 0; i < 2; i++) { again.facing(130); again.at(220, 0, 400); }
  near(again.at(220).turn, -90, 1);
});

test('guide: one wrong answer about where the camera looks turns nothing, two wrong ones not to the other side', () => {
  const g = guiding();
  g.at(130, 0, 300);
  for (const wrong of [220, 100, -60, 220]) { g.facing(wrong); near(g.at(130, 0, 500).turn, 0, 0.1); }
  g.facing(221);
  near(g.at(130, 0, 500).turn, 0, 0.1);
  // steeply down, or another elevation than gravity says
  for (let i = 0; i < 4; i++) { g.facing(20, 25); g.at(130, 0, 500); }
  near(g.view.turn, 0, 0.1);
  g.at(130, -75);
  for (let i = 0; i < 4; i++) { g.facing(20); g.at(130, -75, 500); }
  near(g.at(130).turn, 0, 0.1);
  // a big one that stays: three answers over a second
  for (let i = 0; i < 4; i++) { g.facing(0); g.at(130, 0, 500); }
  near(g.at(130, 0, 4000).turn, 40, 1);
});

test('guide: the app was started again. It asks to turn slowly, knows the room by its picture, and leads', () => {
  const g = guiding({ session: 'new:1', by: { optics: null, stage } });
  let v = g.at(10, 0, 1000);
  assert.deepEqual([v.state, v.words, v.say, v.arrow, v.mark, v.stuck], ['look', GUIDE.look, GUIDE.sayLook, false, null, false]);
  g.facing(200);
  assert.equal(g.at(10, 0, 400).state, 'look');
  g.facing(-130);
  assert.equal(g.at(10, 0, 400).state, 'look', 'two that don’t agree');
  g.facing(-131);
  v = g.at(10);
  assert.equal(v.state, 'rough');
  near(v.turn, 170.5, 1); // 40 on the picture, seen from -130.5
  // or by the place itself, before anything else is known
  const l = guiding({ session: 'new:1' });
  l.at(10, 0, 300);
  l.lock(15);
  assert.equal(l.at(10, 0, 400).state, 'look');
  l.lock(15);
  assert.equal(l.at(10).state, 'seen');
  // it never knows the room: say so after a while, and go on looking
  const s = guiding({ session: 'new:1' });
  assert.deepEqual([s.at(0, 0, 24000).stuck, s.at(0, 0, 2000).stuck], [false, true]);
  s.facing(40); s.at(0, 0, 400); s.facing(40);
  assert.deepEqual([s.at(0).state, s.view.stuck], ['rough', false]);
});

test('guide: the sensor’s session ends on the way: nothing old is used', () => {
  const g = guiding();
  g.at(130, 0, 300);
  for (let i = 0; i < 3; i++) { g.lock(130); g.at(130, 0, 400); }
  assert.equal(g.view.state, 'seen');
  g.session('s:2');
  assert.deepEqual([g.at(130).state, g.view.mark], ['look', null]);
  assert.equal(g.lead.sight, null);
  // without a picture that is the end
  const n = guiding({ to: goal(NO_PICTURE) });
  assert.equal(n.at(130).state, 'rough');
  n.session('s:2');
  assert.equal(n.at(130), null);
});

test('guide: the dead ends: no picture and no direction, or no sensor', () => {
  assert.equal(guiding({ to: goal(NO_PICTURE), session: 'new:1' }).at(130), null);
  assert.equal(guiding({ session: null }).at(130), null);
  assert.deepEqual([G.canLead(goal(), false), G.canLead(goal(NO_PICTURE), false), G.canLead(goal(NO_PICTURE), true), G.canLead(null, true)], [true, false, true, false]);
  const end = (goal, known, noGyro) => G.deadEnd({ goal, known, noGyro });
  assert.deepEqual([end(goal(), true, false), end(goal(), false, false), end(null, true, false), end(goal(), true, true)], [null, 'noDirection', 'noDirection', 'noGyro']);
});

test('guide: what to look for in the room picture: its place there if there is one, in the picture’s own directions', () => {
  assert.deepEqual(goal().scene, { find: { pictureId: 'pic', bearing: 40, elevation: 0 }, shift: 10, own: true });
  assert.deepEqual(goal(ROOM_PICTURE, { onPicture: { rel: 33, elevation: -4 } }).scene.find, { pictureId: 'pic', bearing: 43, elevation: -4 });
  // moved to where the photos of the floor show it: the level turn's picture is still searched at its own place
  assert.deepEqual(goal(ROOM_PICTURE, { onPicture: { rel: 35, elevation: -5, band: { rel: 33, elevation: -4 } } }).scene.find, { pictureId: 'pic', bearing: 43, elevation: -4 });
  // still the direction the phone saw it in
  assert.equal(goal(ROOM_PICTURE, { onPicture: { rel: 33, elevation: -4 } }).direction.rel, 30);
  for (const room of [NO_PICTURE, { pictureId: 'pic' }, { pictureId: 'pic', pictureFrom: { scanId: 'scan1', spotKey: 'middle', heading: { bearing: 0, session: 's:9' } } }]) {
    assert.equal(goal(room).scene, null);
  }
  // the look from where the picture was made is used, also when there is a newer one from elsewhere
  assert.equal(G.goalOf([look(), look({ id: 'n', at: 5, spotKey: 'place2' })], ROOM_PICTURE).observation.id, 'o');
  assert.equal(goal(NO_PICTURE, { direction: null }), null);
});

// 28 December 2026, 22:48: the person stood 0.8 m nearer to the bed than during the scan, the find 1.6 m from there, and the app
// said "There. Walk towards it." with the green ring beside it.
const EYE = 1.45;
const from = (p, q) => {
  const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const n = Math.hypot(...d);
  return bearingOf(d.map((v) => v / n));
};
const apart = (a, b) => (Math.acos(Math.min(1, dirFromBearing(a.bearing, a.elevation).reduce((s, v, i) => s + v * dirFromBearing(b.bearing, b.elevation)[i], 0))) * 180) / Math.PI;

test('guide, the real case: 0.8 m from where the scan was, a find at 1.6 m, no lock: it never says that it is there', () => {
  // measured on the screenshot of 22:48:59, 300 wide: the ring and the thing itself
  const seen = (x, y) => stageToDir(matrix(0, 0), { x, y }, optics, { w: 300, h: 667 });
  const beside = apart(bearingOf(seen(163, 300)), bearingOf(seen(15, 443)));
  assert.ok(beside > 20 && beside < 30, `${beside} degrees`);
  const find = [0, 1.6 * Math.cos(0.58), EYE - 1.6 * Math.sin(0.58)];
  const scan = from([0, 0, EYE], find);
  near(scan.elevation, -33.2, 0.1);
  let worst = 0;
  for (let way = 0; way < 360; way += 45) {
    const here = [0.8 * Math.sin((way * Math.PI) / 180), 0.8 * Math.cos((way * Math.PI) / 180), EYE];
    const really = from(here, find);
    worst = Math.max(worst, apart(scan, really));
    const to = goal(ROOM_PICTURE, { direction: { rel: scan.bearing - 100, elevation: scan.elevation, heading: { bearing: 100, session: 's:1' } } });
    const g = guiding({ to });
    for (let b = -180; b < 180; b += 6) for (const e of [-60, -45, -33, -15, 0]) {
      const v = g.at(b, e);
      if (b % 12 === 0) g.answer({ lock: null, facing: null });
      if (b % 18 === 0) g.lock(b + 5, e, { by: 'thing', sure: false }); // the cut-out matches something, unchecked
      assert.equal(v.state, 'rough');
      assert.ok(!CLAIMS.includes(v.words) && !CLAIMS.includes(v.say));
      assert.ok(!v.mark || v.mark.radius > 100, 'never the tight ring');
    }
    // facing where the scan saw it
    assert.equal(g.at(scan.bearing, scan.elevation).words, GUIDE.about);
    // once the room is recognised the ring is on the thing, wherever they went
    const start = [really.bearing + 8, Math.max(-60, really.elevation + 10)];
    g.at(...start, 300);
    for (let i = 0; i < 2; i++) { g.lock(really.bearing, really.elevation); g.at(...start, 400); }
    assert.deepEqual([g.view.state, g.view.say], ['seen', WAY.walk]);
    const on = projectDir(matrix(...start), dirFromBearing(really.bearing, really.elevation), optics, stage);
    assert.ok(Math.hypot(g.view.mark.x - on.x, g.view.mark.y - on.y) < 2);
  }
  assert.ok(worst > 25, `the direction of the scan was ${worst} degrees wrong at most`);
});

test('guide: the large photo leaves room for the words and the buttons, also with large text', () => {
  for (const [width, height] of [[360, 640], [360, 800], [393, 852], [412, 915]]) for (const scale of [1, 1.3, 2]) {
    const size = G.photoSize({ width, height }, scale);
    assert.ok(size >= 96 && size <= width - 72, `${size}`);
    assert.ok(size + 52 + 42 * scale + 150 + 122 * scale <= height || size === 96, `${width}x${height} at ${scale}: ${size}`);
  }
});

test('guide: the room picture is asked for only where it can say the right thing', () => {
  const own = goal();
  const other = goal(ROOM_PICTURE, { spotKey: 'place2' });
  assert.deepEqual([null, true, false].map((same) => G.sceneFor(own, same)), [own.scene.find, own.scene.find, own.scene.find]);
  // seen from elsewhere: its direction there would be wrong, so its own photo is used alone, as long as the gyro still leads
  assert.deepEqual([null, true, false].map((same) => G.sceneFor(other, same)), [null, null, other.scene.find]);
  assert.deepEqual([G.sceneFor(goal(NO_PICTURE), false), G.sceneFor(null, false)], [null, null]);
  const g = guiding({ to: other });
  g.at(130);
  assert.equal(g.lead.sameSession, true);
  g.session('s:2');
  assert.deepEqual([g.at(130).state, g.lead.sameSession], ['look', false]);
  // it stays asked for once it leads again
  g.facing(40); g.at(130, 0, 400); g.facing(40);
  assert.deepEqual([g.at(130).state, g.lead.sameSession], ['rough', false]);
});

test('guide: the way comes from the newest look that has one', () => {
  const o = (at, direction) => ({ id: `${at}`, at, direction });
  assert.equal(G.wayOf([o(1, way), o(3, null), o(2, { ...way, rel: 5 })]).direction.rel, 5);
  assert.equal(G.wayOf([o(3, null)]), null);
  assert.ok(G.crossed(19, 21) && !G.crossed(21, 29) && !G.crossed(-179, 179));
});
