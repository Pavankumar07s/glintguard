// Round 3 scan state machine (src/r3/data/scanMachine.ts): the whole path, every interruption in every state, and random
// event storms against rules that must always hold. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SCAN, SPOTS } from '../src/r3/data/copy.ts';
import * as M from '../src/r3/data/scanMachine.ts';

const OK = { battery: 80, charging: false, freeBytes: 5e9, torch: true, orientation: true };
const at = (bearing, session = 's:1') => ({ bearing, session });
const all36 = new Array(36).fill(true);
const ARC = [0, 1, 2, 3, 4, 5, 30, 31, 32, 33, 34, 35];
const bins = (list) => all36.map((_, i) => list.includes(i));

/** Feeds events to a machine and remembers every effect. */
class Run {
  constructor(m = M.newScan('bedroom')) { this.m = m; this.log = []; this.t = 0; }
  do(...events) {
    this.last = [];
    for (const e of events) {
      const { machine, effects } = M.next(this.m, typeof e === 'string' ? { type: e } : e);
      this.m = machine;
      this.last.push(...effects);
    }
    this.log.push(...this.last);
    return this;
  }
  get kinds() { return this.last.map((e) => e.type); }
  get said() { return this.last.filter((e) => e.type === 'say').map((e) => e.text); }
  start(device = {}) { return this.do({ type: 'start', device: { ...OK, ...device } }); }
  began(heading = at(100)) { return this.do({ type: 'sweepStarted', heading }); }
  views(list) { return this.do(...list.map((bin) => ({ type: 'view', bin }))); }
  result(list, o = {}) { return this.do({ type: 'sweepDone', ok: true, views: list.length, bins: bins(list), heading: at(100), reason: 'user', ...o }); }
  sweep(list, heading = at(100)) { return this.began(heading).views(list).result(list, { heading }); }
  motion(dps, ms, step = 20) {
    const events = [];
    for (let i = 0; i < ms / step; i++) events.push({ type: 'motion', dps, t: (this.t += step) });
    return this.do(...events);
  }
}
const FULL = all36.map((_, i) => i);

test('the whole path: three spots, building, done', () => {
  const r = new Run().start();
  assert.equal(r.m.phase, 'scanning');
  assert.deepEqual(r.kinds, ['fx', 'saveScan', 'say', 'startSweep']);
  assert.deepEqual(M.pillOf(r.m), { text: 'Spot 1 of 3', warn: false });
  r.began().views(FULL);
  assert.equal(r.kinds.filter((k) => k === 'finishSweep').length, 1, 'finished once every direction was seen');
  assert.equal(r.m.phase, 'scanning', 'not done before the result is in');
  assert.equal(M.spotsDone(r.m), 0);
  r.result(FULL, { reason: 'done' });
  assert.equal(r.m.phase, 'moving');
  assert.deepEqual(r.said, ['Now stand beside the bed.']);
  r.do('shutter');
  assert.deepEqual([r.m.phase, r.said, r.kinds.at(-1)], ['scanning', ['Good. Look back at the room from here.'], 'startSweep']);
  r.sweep(ARC);
  assert.deepEqual([r.m.phase, r.m.at], ['moving', 2]);
  r.do('shutter').sweep(ARC);
  assert.equal(r.m.phase, 'building');
  const k = r.kinds;
  assert.ok(k.indexOf('saveScan') < k.indexOf('buildPicture'), 'saved before the picture');
  assert.deepEqual(r.last.find((e) => e.type === 'saveScan'), { type: 'saveScan', state: 'done', why: null });
  r.do({ type: 'buildProgress', progress: 0.6 }, { type: 'buildProgress', progress: 0.4 });
  assert.equal(r.m.buildProgress, 0.6, 'never runs backwards');
  r.do({ type: 'built', picture: true });
  assert.deepEqual([r.m.phase, r.m.outcome, r.m.picture, M.spotsDone(r.m)], ['done', 'finished', true, 3]);
});

test('spots of every kind of room', () => {
  const keys = (k) => M.newScan(k).spots.map((s) => s.key);
  assert.deepEqual(keys('bedroom'), ['middle', 'bed', 'desk']);
  assert.deepEqual(keys('bathroom'), ['middle', 'shower', 'toilet']);
  assert.deepEqual(keys('changing'), ['middle', 'bench']);
  for (const k of ['living', 'kitchen', 'other']) assert.deepEqual(keys(k), ['middle', 'people']);
});

test('coverage: 36 bins are 72 slices, and the other spots need 124 degrees', () => {
  assert.deepEqual(M.toSlices(bins([0])).flatMap((v, i) => (v ? [i] : [])), [0, 1]);
  assert.deepEqual(M.toSlices(bins([35])).flatMap((v, i) => (v ? [i] : [])), [70, 71]);
  assert.deepEqual(M.toSlices(bins([0]), 20).flatMap((v, i) => (v ? [i] : [])), [4, 5]);
  assert.deepEqual(M.toSlices(bins([0]), -10).flatMap((v, i) => (v ? [i] : [])), [70, 71]);
  assert.equal(M.toSlices(all36, 137).filter(Boolean).length, 72);
  assert.equal(M.neededSlices(0).filter(Boolean).length, 72);
  assert.deepEqual(M.neededSlices(1).flatMap((v, i) => (v ? [i] : [])), [...FULL.slice(0, 12), ...FULL.slice(0, 12).map((i) => i + 60)]);
  assert.equal(M.degreesOf(M.toSlices(bins([0, 1, 2]))), 30);

  assert.deepEqual(M.lookedAt(bins([0])).flatMap((v, i) => (v ? [i] : [])), [0, 1, 35], 'a picture also sees the directions beside it');
  const r = new Run().start().sweep(FULL).do('shutter').began().views(ARC.filter((b) => b !== 4 && b !== 5));
  assert.ok(!r.kinds.includes('finishSweep'));
  assert.ok(M.progressOf(r.m) > 0.9 && M.progressOf(r.m) < 1);
  r.views([20]);
  assert.ok(!r.kinds.includes('finishSweep'), 'behind them doesn’t count');
  r.views([5]);
  assert.ok(r.kinds.includes('finishSweep'));
});

test('a slice that was turned past too fast does not keep a finished circle open, a real gap does', () => {
  const missed = FULL.filter((b) => b !== 7 && b !== 20 && b !== 33);
  assert.ok(new Run().start().began().views(missed).kinds.includes('finishSweep'), 'three single slices missed');
  const r = new Run().start().began().views(FULL.filter((b) => b < 20 || b > 23));
  assert.ok(!r.kinds.includes('finishSweep'), '40 degrees missed');
  assert.equal(M.openPart(r.m, 0), 220, 'and the arrow points to the middle of it');
  assert.ok(r.views([21, 22]).kinds.includes('finishSweep'));
  assert.equal(M.openPart(new Run().start().began().views([0, 1]).m, 0), null, 'too much open to point at one place');
});

test('a sweep that is only starting shows what was there before', () => {
  const r = new Run().start().began().views(FULL.slice(0, 18)).do('shutter').result(FULL.slice(0, 18)).do('shutter');
  assert.equal(r.m.sweep.state, 'starting');
  assert.equal(M.degreesOf(M.liveCoverage(r.m)), 200);
});

test('"Nearly there" is said once per spot', () => {
  const r = new Run().start().began().views(FULL.slice(0, 33));
  assert.deepEqual(r.said, [SCAN.nearly]);
});

test('a pause ends the sweep; carrying on adds to the same spot, turned by where it starts', () => {
  const r = new Run().start().began(at(100)).views(FULL.slice(0, 18));
  r.do('shutter');
  assert.deepEqual([r.m.phase, r.m.paused], ['paused', { from: 'scanning', why: 'user' }]);
  assert.deepEqual(r.kinds, ['saveScan', 'finishSweep']);
  r.result(FULL.slice(0, 18));
  assert.deepEqual([r.m.phase, r.m.sweep, r.kinds], ['paused', null, ['saveSpot']]);
  assert.equal(M.degreesOf(r.m.visits[0].coverage), 200, '180 turned, and 10 seen beyond each end');
  r.do('shutter');
  assert.deepEqual([r.m.phase, r.kinds], ['scanning', ['saveScan', 'say', 'startSweep']]);
  // starts at 270: that is 170 degrees to the right of the spot's 0, so 18 to 35 are its first bins, one later
  r.began(at(270)).views(FULL.slice(1, 19));
  assert.ok(r.kinds.includes('finishSweep'));
  r.result(FULL.slice(1, 19), { heading: at(270) });
  assert.equal(r.m.phase, 'moving');
});

test('carrying on in another orientation session starts the spot over: old directions mean nothing', () => {
  const r = new Run().start().began().views(FULL.slice(0, 30)).do('shutter').result(FULL.slice(0, 30)).do('shutter');
  r.began(at(5, 's:2')).views([0, 1]);
  assert.equal(M.degreesOf(M.liveCoverage(r.m)), 40);
  r.do('shutter').result([0, 1, 2], { heading: at(5, 's:2') });
  assert.deepEqual([M.degreesOf(r.m.visits[0].coverage), r.m.visits[0].heading], [50, at(5, 's:2')]);
});

test('carrying on before the last sweep is analysed waits for it: never two sweeps at once', () => {
  const r = new Run().start().began().views([0, 1, 2, 3]).do('shutter', 'shutter');
  assert.equal(r.m.phase, 'scanning');
  assert.ok(!r.kinds.includes('startSweep'));
  r.result([0, 1, 2, 3]);
  assert.ok(r.kinds.includes('startSweep'));
  // so few views that there is nothing to judge: no failure, just go on
  const q = new Run().start().began().views([0]).do('shutter', 'shutter').result([0]);
  assert.deepEqual([q.m.phase, q.kinds], ['scanning', ['startSweep']]);
  assert.equal(M.degreesOf(q.m.visits[0].coverage), 0);
});

test('a sweep that failed or was cancelled has checked nothing', () => {
  for (const e of [
    { type: 'sweepLost', why: 'failed' }, { type: 'sweepLost', why: 'camera' },
    { type: 'sweepDone', ok: false, views: 40, bins: all36, heading: at(100), reason: 'done' },
    { type: 'sweepDone', ok: true, views: 2, bins: bins([0, 1]), heading: at(100), reason: 'timeout' },
  ]) {
    const r = new Run().start().began().views(FULL.slice(0, 30)).do(e);
    assert.equal(r.m.phase, 'paused');
    assert.equal(r.m.paused.why, e.why ?? 'failed');
    assert.equal(M.degreesOf(M.liveCoverage(r.m)), 0);
    assert.equal(M.spotsDone(r.m), 0);
    assert.ok(M.pillOf(r.m).warn);
    r.do('shutter');
    assert.ok(r.kinds.includes('startSweep'), 'and can be tried again');
  }
});

test('a sweep that runs out of time keeps what it has and waits', () => {
  const r = new Run().start().began().views(FULL.slice(0, 9)).result(FULL.slice(0, 9), { reason: 'timeout' });
  assert.deepEqual([r.m.phase, r.m.paused.why, M.degreesOf(r.m.visits[0].coverage)], ['paused', 'tooLong', 110]);
});

test('too fast over 95, clear under 60', () => {
  const r = new Run().start().began().motion(95, 100);
  assert.equal(r.m.tooFast, false);
  r.motion(96, 20);
  assert.deepEqual([r.m.tooFast, M.pillOf(r.m), r.last], [true, { text: 'Slow down a little', warn: true }, [{ type: 'fx', name: 'slow', about: 'other' }]]);
  r.motion(60, 100);
  assert.equal(r.m.tooFast, true);
  assert.deepEqual(r.last, [], 'warned once');
  r.motion(59, 20);
  assert.equal(r.m.tooFast, false);
});

test('slow but unsteady: says so too, because no picture is being taken', () => {
  const r = new Run().start().began();
  r.do({ type: 'steady', steady: false, t: 0 }, { type: 'steady', steady: false, t: 1400 });
  assert.equal(r.m.slow, false);
  r.do({ type: 'steady', steady: false, t: 1500 });
  assert.equal(M.pillOf(r.m).text, SCAN.slow);
  r.views([1]);
  assert.equal(r.m.slow, false);
});

test('lost over 210 for 0.12 s, found under 26 and at least 1.5 s later', () => {
  const r = new Run().start().began().motion(211, 100).motion(200, 20).motion(211, 100);
  assert.equal(r.m.phase, 'scanning', 'never 0.12 s in one go');
  r.motion(211, 60);
  assert.deepEqual([r.m.phase, M.pillOf(r.m).text], ['lost', 'Lost my place. Point back at where you started']);
  r.motion(10, 1400);
  assert.equal(r.m.phase, 'lost');
  r.motion(26, 300);
  assert.equal(r.m.phase, 'lost');
  r.motion(25, 20);
  assert.deepEqual([r.m.phase, r.said], ['scanning', ['Got it. Carry on from there.']]);
  assert.ok(!r.kinds.includes('startSweep'), 'the sweep went on');
});

test('hold still: a mark after 1.9 s, none when moving away or when it goes', () => {
  const hold = () => { const r = new Run().start().began().motion(5, 20); return r.do({ type: 'candidate', t: r.t }); };
  const r = hold();
  assert.deepEqual([r.m.phase, M.pillOf(r.m)], ['holdStill', { text: 'Hold still', warn: true }]);
  r.motion(3, 1880);
  assert.deepEqual([r.m.phase, r.m.marks], ['holdStill', 0]);
  r.motion(3, 20);
  assert.deepEqual([r.m.phase, r.m.marks], ['scanning', 1]);
  assert.ok(r.last.every((e) => e.about === 'find'), 'about a find, so it stays quiet unless allowed');
  assert.equal(r.last.find((e) => e.type === 'say').quiet, SCAN.foundQuiet);
  const away = hold().motion(40, 400);
  assert.deepEqual([away.m.phase, away.m.marks], ['scanning', 0]);
  const gone = hold().do('candidateGone');
  assert.deepEqual([gone.m.phase, gone.m.marks, gone.last], ['scanning', 0, []]);
  const two = hold();
  assert.equal(two.do({ type: 'candidate', t: 5000 }).m.hold.since, 20, 'one at a time');
});

test('a result that comes while holding still or lost waits, then the spot goes on', () => {
  for (const [enter, leave] of [
    [(r) => r.do({ type: 'candidate', t: r.t }), (r) => r.do('candidateGone')],
    [(r) => r.motion(250, 200), (r) => r.motion(5, 1600)],
  ]) {
    const r = new Run().start().began().motion(5, 20).views(FULL);
    enter(r);
    const phase = r.m.phase;
    r.result(FULL, { reason: 'done' });
    assert.equal(r.m.phase, phase);
    assert.equal(leave(r).m.phase, 'moving');
  }
});

test('low battery or space: the panel first', () => {
  for (const [device, issues] of [
    [{ battery: 15 }, ['battery']], [{ freeBytes: 99e6 }, ['space']], [{ battery: 9, freeBytes: 6e7 }, ['battery', 'space']], [{ battery: 0 }, ['battery']],
  ]) {
    const r = new Run().start(device);
    assert.deepEqual([r.m.phase, r.m.issues, r.last], ['lowBattery', issues, []]);
    assert.equal(r.do('closePanel').m.phase, 'ready');
    assert.equal(new Run().start(device).do('back').m.phase, 'ready');
    assert.equal(new Run().start(device).do('scanAll').m.phase, 'scanning');
  }
  for (const device of [{ battery: 16 }, { battery: 5, charging: true }, { battery: -1 }]) assert.equal(new Run().start(device).m.phase, 'scanning');
  for (const device of [{ torch: false }, { orientation: false }]) {
    const r = new Run().start(device).do('scanAll', 'scanOne');
    assert.equal(r.m.phase, 'lowBattery', 'can’t be started at all');
    assert.ok(M.blocked(r.m.issues));
  }
});

test('"Scan one spot" ends after the first; the others are not called checked', () => {
  const r = new Run().start({ battery: 9 }).do('scanOne').sweep(FULL);
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state)], ['building', ['done', 'skipped', 'skipped']]);
  assert.deepEqual(r.last.filter((e) => e.type === 'saveSpot').map((e) => [e.index, e.visit.state]), [[0, 'todo'], [0, 'done'], [1, 'skipped'], [2, 'skipped']], 'first what was analysed, then that it is done');
});

test('skip: not stood at, and the last skip goes on to building', () => {
  const r = new Run().start().sweep(FULL).do('skip');
  assert.deepEqual([r.m.phase, r.m.at, r.said], ['moving', 2, ['Last one. Go to the desk.']]);
  r.do('skip');
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state), M.spotsDone(r.m)], ['building', ['done', 'skipped', 'skipped'], 1]);
});

test('another spot can be added, during a scan or to a finished one', () => {
  const r = new Run().start().do('addSpot', 'addSpot');
  assert.equal(r.m.spots.length, 4);
  assert.equal(M.pillOf(r.m).text, 'Spot 1 of 4');
  r.sweep(FULL).do('skip').do('skip');
  assert.deepEqual([r.m.phase, r.said], ['moving', ['One more. Go round the corner.']]);
  const saved = new Run().start().sweep(FULL).do('skip', 'skip').m.visits;
  const again = new Run(M.newScan('bedroom', saved)).do('addSpot').start();
  assert.deepEqual([again.m.phase, again.m.at], ['moving', 3]);
  assert.deepEqual(again.m.visits.map((v) => v.state), ['done', 'skipped', 'skipped', 'todo']);
});

test('save for later, then carry on at the next spot', () => {
  const r = new Run().start().sweep(FULL).do('shutter').began().views([0, 1, 2]).do('back');
  assert.deepEqual([r.m.phase, r.m.leavingFrom, r.kinds], ['leaving', 'scanning', ['saveScan', 'finishSweep']]);
  r.do('saveForLater');
  assert.deepEqual([r.m.outcome, r.last], ['saved', [{ type: 'saveScan', state: 'paused', why: 'saved' }, { type: 'exit' }]]);
  assert.notEqual(r.m.sweep, null, 'still being analysed');
  r.result([0, 1, 2]);
  assert.deepEqual([r.m.sweep, r.kinds, r.m.phase], [null, ['saveSpot'], 'done']);

  const n = new Run(M.newScan('bedroom', r.m.visits));
  assert.deepEqual([n.m.at, M.degreesOf(n.m.visits[1].coverage)], [1, 0], 'spot 2 starts over');
  n.start();
  assert.deepEqual([n.m.phase, n.said, n.kinds.includes('startSweep')], ['moving', ['Now stand beside the bed.'], false]);
  n.do('shutter').sweep(ARC).do('shutter').sweep(ARC);
  assert.deepEqual([n.m.phase, M.spotsDone(n.m)], ['building', 3]);

  const first = new Run(M.newScan('bedroom', M.newScan('bedroom').visits)).start();
  assert.equal(first.m.phase, 'scanning', 'nothing done yet: begins at once');
});

test('a spot whose result comes after the scan was left is done, and carrying on goes to the next one', () => {
  const leave = {
    paused: (r) => r.do('shutter'), leaving: (r) => r.do('back'), saved: (r) => r.do('back', 'saveForLater'), hidden: (r) => r.do({ type: 'interrupt', why: 'hidden' }),
    lost: (r) => r.motion(300, 200),
  };
  for (const [name, go] of Object.entries(leave)) {
    const r = go(new Run().start().began().views(FULL)).result(FULL, { reason: 'done' });
    assert.deepEqual([r.kinds, r.last[0].visit.state, M.spotsDone(r.m)], [['saveSpot'], 'done', 1], name);
    assert.notEqual(r.m.phase, 'moving', `${name}: it doesn’t go on by itself`);
    assert.equal(M.newScan('bedroom', r.m.visits).at, 1, name);
  }
  const p = leave.paused(new Run().start().began().views(FULL)).result(FULL).do('shutter');
  assert.deepEqual([p.m.phase, p.m.at], ['moving', 1]);
  // a part of the spot is still only a part
  assert.equal(new Run().start().began().views([0, 1, 2]).do('shutter').result([0, 1, 2]).m.visits[0].state, 'todo');
});

test('carrying on with no spot left to do goes straight to building, whatever the battery', () => {
  const r = new Run().start().sweep(FULL).do('skip', 'shutter').began().views(ARC).do('back', 'saveForLater').result(ARC);
  assert.deepEqual(r.m.visits.map((v) => v.state), ['done', 'skipped', 'done']);
  const n = new Run(M.newScan('bedroom', r.m.visits)).start({ battery: 5 });
  assert.deepEqual([n.m.phase, n.m.visits.map((v) => v.state)], ['building', ['done', 'skipped', 'done']]);
  assert.deepEqual(n.last.filter((e) => e.type === 'saveScan').map((e) => e.state), ['running', 'done']);
  assert.ok(!n.kinds.includes('startSweep'));
});

test('"That’s every spot" only when they stood at every one', () => {
  assert.deepEqual(new Run().start().sweep(FULL).do('shutter').sweep(ARC).do('shutter').sweep(ARC).said, [SCAN.spotDone]);
  assert.ok(!new Run().start({ battery: 9 }).do('scanOne').sweep(FULL).said.includes(SCAN.spotDone));
  assert.ok(!new Run().start().sweep(FULL).do('skip', 'skip').said.includes(SCAN.spotDone));
});

test('a torch that barely shows is kept with the spot, until the spot is started over', () => {
  const weak = { torchWeak: true };
  const r = new Run().start().began().views([0, 1, 2]).do('shutter').result([0, 1, 2], weak);
  assert.equal(r.m.visits[0].torchWeak, true);
  r.do('shutter').sweep(FULL);
  assert.deepEqual([r.m.visits[0].state, r.m.visits[0].torchWeak], ['done', true], 'part of it was not really looked at');
  const other = at(5, 's:2');
  const q = new Run().start().began().views([0, 1, 2]).do('shutter').result([0, 1, 2], weak).do('shutter').sweep(FULL, other);
  assert.deepEqual([q.m.visits[0].state, 'torchWeak' in q.m.visits[0]], ['done', false]);
});

test('unsteady again and again changes nothing, so nothing is drawn; coverage keeps its identity', () => {
  const r = new Run().start().began().views([3]);
  const unsteady = (t) => r.do({ type: 'steady', steady: false, t }).m;
  const first = unsteady(0);
  for (let t = 250; t < 1500; t += 250) assert.equal(unsteady(t), first);
  const slow = unsteady(1500);
  assert.deepEqual([slow === first, slow.slow], [false, true]);
  assert.equal(unsteady(1750), slow);
  assert.ok(slow.visits === first.visits && slow.sweep === first.sweep, 'what the coverage is worked out from is the same object');
});

test('discard: nothing of it is kept, not even a result that comes late', () => {
  const r = new Run().start().began().views([0, 1, 2]).do('back', 'discard');
  assert.deepEqual([r.m.outcome, r.kinds.slice(-3)], ['discarded', ['cancelSweep', 'discardScan', 'exit']]);
  r.result([0, 1, 2]);
  assert.deepEqual(r.last, []);
});

test('building: skip, back and failure all keep the result', () => {
  const building = () => new Run().start().sweep(FULL).do('skip', 'skip');
  for (const e of ['skipPicture', 'back']) {
    const r = building().do(e);
    assert.deepEqual([r.m.phase, r.m.outcome, r.m.picture], ['done', 'finished', false]);
    assert.deepEqual([r.kinds[0], r.said], ['stopPicture', ['Result saved without the picture']]);
  }
  const f = building().do({ type: 'built', picture: false });
  assert.deepEqual([f.m.picture, f.said, f.kinds.includes('stopPicture')], [false, ['Result saved without the picture'], false]);
});

// ---- interruptions in every state ----

const STATES = {
  ready: () => new Run(),
  lowBattery: () => new Run().start({ battery: 5 }),
  starting: () => new Run().start(),
  scanning: () => new Run().start().began().views([0, 1, 2]),
  finishing: () => new Run().start().began().views(FULL),
  holdStill: () => new Run().start().began().views([0, 1, 2]).do({ type: 'candidate', t: 0 }),
  lost: () => new Run().start().began().views([0, 1, 2]).motion(300, 200),
  moving: () => new Run().start().sweep(FULL),
  paused: () => new Run().start().began().views([0, 1, 2]).do('shutter'),
  pausedMoving: () => new Run().start().sweep(FULL).do({ type: 'interrupt', why: 'call' }),
  leaving: () => new Run().start().began().views([0, 1, 2]).do('back'),
  leavingPaused: () => new Run().start().began().views([0, 1, 2]).do('shutter', 'back'),
  building: () => new Run().start().sweep(FULL).do('skip', 'skip'),
  done: () => new Run().start().sweep(FULL).do('skip', 'skip', 'skipPicture'),
};

test('a call, the app hidden, the screen off and the camera taken, in every state', () => {
  const pausesFrom = { starting: 'scanning', scanning: 'scanning', finishing: 'scanning', holdStill: 'scanning', lost: 'lost', moving: 'moving' };
  for (const [name, make] of Object.entries(STATES)) {
    for (const why of ['call', 'hidden', 'screenOff', 'camera']) {
      const r = make();
      const before = r.m;
      r.do({ type: 'interrupt', why });
      const label = `${why} in ${name}`;
      if (!(name in pausesFrom)) {
        assert.equal(r.m, before, `${label}: changes nothing`);
        assert.deepEqual(r.last, [], label);
        continue;
      }
      assert.deepEqual([r.m.phase, r.m.paused], ['paused', { from: pausesFrom[name], why }], label);
      assert.deepEqual(r.last[0], { type: 'saveScan', state: 'paused', why }, `${label}: saved first`);
      assert.equal(r.m.hold, null, label);
      const second = r.m;
      r.do({ type: 'interrupt', why: 'hidden' });
      assert.equal(r.m, second, `${label}: the first reason stays`);
      if (r.m.sweep) r.result([0, 1, 2]);
      r.do('shutter');
      assert.equal(r.m.phase, pausesFrom[name], `${label}: carries on where it was`);
      if (pausesFrom[name] === 'scanning') assert.equal(r.m.sweep?.state, 'starting', label);
      if (name === 'lost') assert.equal(r.motion(5, 1000).m.phase, 'lost', 'found again only after 1.5 s');
      if (name === 'lost') assert.equal(r.motion(5, 1000).m.phase, 'scanning', label);
    }
  }
});

test('back in every state never loses anything', () => {
  const expected = {
    ready: 'ready', lowBattery: 'ready', starting: 'leaving', scanning: 'leaving', finishing: 'leaving', holdStill: 'leaving', lost: 'leaving', moving: 'leaving',
    paused: 'leaving', pausedMoving: 'leaving', leaving: 'scanning', leavingPaused: 'paused', building: 'done', done: 'done',
  };
  assert.deepEqual(Object.keys(expected), Object.keys(STATES));
  for (const [name, make] of Object.entries(STATES)) {
    const r = make().do('back');
    assert.equal(r.m.phase, expected[name], name);
    assert.equal(r.kinds.includes('exit'), name === 'ready' || name === 'done', name);
    assert.ok(!r.kinds.includes('discardScan') && !r.kinds.includes('cancelSweep') || name === 'starting', name);
    if (r.m.phase !== 'leaving') continue;
    assert.deepEqual([r.last[0].type, r.last[0].state], ['saveScan', 'paused'], `${name}: saved while the question is open`);
    r.do('keepGoing');
    const to = { starting: 'scanning', scanning: 'scanning', finishing: 'scanning', holdStill: 'scanning', lost: 'lost', moving: 'moving', paused: 'paused', pausedMoving: 'paused' }[name];
    assert.equal(r.m.phase, to, name);
  }
});

test('heat: noted at severe without hiding which spot this is, paused at critical', () => {
  const r = new Run().start().began().do({ type: 'heat', thermal: 3 });
  assert.deepEqual([r.m.phase, r.m.hot, M.pillOf(r.m).text], ['scanning', true, 'Spot 1 of 3']);
  r.do({ type: 'heat', thermal: 4 });
  assert.deepEqual([r.m.phase, r.m.paused.why], ['paused', 'hot']);
  assert.equal(new Run().do({ type: 'heat', thermal: 5 }).m.phase, 'ready');
});

test('events that change nothing return the same machine', () => {
  const r = new Run().start().began().motion(5, 40);
  const m = r.m;
  r.motion(8, 200).do({ type: 'light', light: 'ok' }, { type: 'heat', thermal: 0 }, { type: 'steady', steady: true, t: 1 }, 'skip', 'keepGoing', 'discard', 'candidateGone');
  assert.equal(r.m, m);
  assert.deepEqual(r.last, []);
});

// ---- arrows ----

test('arrows: words, when to show, and how fast to tick', () => {
  const w = (t, use = 'guide') => M.arrow(t, use).words;
  assert.deepEqual([w(9), w(-9), w(10), w(-10), w(130), w(131), w(-179)], ['Straight ahead', 'Straight ahead', 'On your right', 'On your left', 'On your right', 'Behind you', 'Behind you']);
  assert.deepEqual([M.arrow(34, 'scan').show, M.arrow(35, 'scan').show, M.arrow(19, 'guide').show, M.arrow(-20, 'guide').show], [false, true, false, true]);
  assert.equal(M.arrow(-40, 'guide').say, 'It’s on your left.');
  assert.ok(Math.abs(M.arrow(90, 'guide').pan - 1) < 1e-9 && M.arrow(-30, 'guide').pan < 0);
  assert.equal(M.tickEvery(0), 0.14);
  assert.equal(M.tickEvery(-130), 0.64);
});

test('the way to a find: right across north, and unknown in another session', () => {
  const find = { rel: 30, heading: at(350) };
  assert.equal(M.turnToFind(find, at(0)), 20);
  assert.equal(M.turnToFind(find, at(40)), -20);
  assert.equal(M.turnToFind(find, at(0, 's:2')), null);
  assert.equal(M.turnToFind({ rel: 30, heading: null }, at(0)), null);
  assert.equal(M.turnToFind(find, null), null);
});

// ---- anything, in any order ----

function random(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

test('30,000 random events: the rules always hold', () => {
  const kinds = Object.keys(SPOTS);
  const seen = new Set();
  for (let seed = 1; seed <= 300; seed++) {
    const rnd = random(seed);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const r = new Run(M.newScan(pick(kinds)));
    let sweeping = false; // what the camera is really doing
    let list = [];
    let t = 0;
    for (let i = 0; i < 100; i++) {
      t += rnd() * 700;
      const e = pick([
        () => ({ type: 'start', device: { ...OK, battery: rnd() < 0.2 ? 5 : 80 } }),
        () => 'scanOne', () => 'scanAll', () => 'closePanel', () => 'shutter', () => 'skip', () => 'back', () => 'keepGoing',
        () => (rnd() < 0.1 ? 'saveForLater' : 'keepGoing'), () => (rnd() < 0.1 ? 'discard' : 'keepGoing'), () => (rnd() < 0.3 ? 'addSpot' : 'shutter'),
        () => ({ type: 'interrupt', why: pick(['call', 'hidden', 'screenOff', 'camera']) }),
        () => ({ type: 'motion', dps: rnd() * 300, t }), () => ({ type: 'motion', dps: rnd() * 20, t }),
        () => ({ type: 'steady', steady: rnd() < 0.5, t }), () => ({ type: 'candidate', t }), () => 'candidateGone',
        () => ({ type: 'heat', thermal: Math.floor(rnd() * 5) }), () => ({ type: 'light', light: pick(['ok', 'dark', 'bright']) }),
        () => ({ type: 'buildProgress', progress: rnd() }), () => ({ type: 'built', picture: rnd() < 0.5 }), () => 'skipPicture',
        ...new Array(12).fill(() => {
          if (!sweeping) return 'candidateGone';
          if (list === null) { list = []; return { type: 'sweepStarted', heading: at(rnd() * 360) }; }
          const x = rnd();
          if (x < 0.6) { const bin = Math.floor(rnd() * 36); list.push(bin); return { type: 'view', bin }; }
          if (x < 0.7) { sweeping = false; return { type: 'sweepLost', why: 'failed' }; }
          sweeping = false;
          const whole = rnd() < 0.6 ? FULL : list;
          return { type: 'sweepDone', ok: rnd() < 0.9, views: whole.length, bins: bins(whole), heading: at(rnd() * 360), reason: 'user' };
        }),
      ])();
      const before = r.m;
      r.do(e);
      for (const x of r.last) {
        if (x.type === 'startSweep') { assert.equal(sweeping, false, `seed ${seed}: two sweeps at once`); sweeping = true; list = null; }
        if (x.type === 'finishSweep') assert.equal(sweeping, true, `seed ${seed}: nothing to finish`);
        if (x.type === 'cancelSweep') sweeping = false;
      }
      const m = r.m;
      seen.add(m.phase);
      const where = `seed ${seed}, event ${i} ${JSON.stringify(e)}: ${before.phase} to ${m.phase}`;
      assert.equal(m.sweep !== null, sweeping, where);
      assert.equal(m.paused !== null, m.phase === 'paused' || (m.phase === 'leaving' && m.leavingFrom === 'paused'), where);
      assert.equal(m.leavingFrom !== null, m.phase === 'leaving', where);
      assert.equal(m.hold !== null, m.phase === 'holdStill', where);
      assert.equal(m.outcome !== null, m.phase === 'done', where);
      assert.equal(m.visits.length, m.spots.length, where);
      // a spot is only ever done when enough of it was turned past and analysed, and stays done
      m.visits.forEach((v, k) => {
        if (v.state === 'done') assert.ok(v.coverage.filter((c, j) => c && M.neededSlices(k)[j]).length >= M.neededSlices(k).filter(Boolean).length * 0.985, where);
        if (before.visits[k]?.state === 'done') assert.equal(v.state, 'done', where);
      });
      if (m.phase === 'scanning') assert.ok(m.sweep !== null, `${where}: scanning without a sweep`);
      if (['moving', 'building', 'ready', 'lowBattery'].includes(m.phase)) assert.equal(m.sweep, null, where);
      if (before.phase === 'building' || before.phase === 'done') assert.ok(['building', 'done'].includes(m.phase), where);
      M.pillOf(m);
    }
  }
  assert.equal(seen.size, 10, `every state was reached: ${[...seen]}`);
});
