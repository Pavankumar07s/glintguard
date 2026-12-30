// Round 3 scan state machine (src/r3/data/scanMachine.ts): the whole path, every interruption in every state, and random
// event storms against rules that must always hold. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as Copy from '../src/r3/data/copy.ts';
import * as M from '../src/r3/data/scanMachine.ts';
import { endingScan } from '../src/r3/scan/live.ts';
import * as P from '../src/r3/scan/plan.ts';

const { ROUND, SCAN, SPOTS } = Copy;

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

/** A scan from before 28 December 2026: a list of spots, none of them done. */
const listed = (kind = 'bedroom') => SPOTS[kind].map(({ key }) => ({ key, state: 'todo', startedAt: null, endedAt: null, coverage: new Array(72).fill(0), heading: null }));
const old = (kind = 'bedroom') => new Run(M.newScan(kind, listed(kind)));

/** What the depth of the first turn says: everything 2.5 m away and in sight, but for the parts given in degrees. */
function layout(...parts) {
  const slices = Array.from({ length: 72 }, () => ({ wall: 2.5, hidden: 0, behind: null, seen: 1 }));
  for (const { from, to, ...rest } of parts) for (let d = from + 2.5; d < to; d += 5) Object.assign(slices[Math.floor((((d % 360) + 360) % 360) / 5)], rest);
  return { slices, floor: -1.4, ceiling: 1 };
}
const BED = { from: 60, to: 120, hidden: 0.6, behind: 1.6 };
const FAR = { from: -40, to: 0, wall: 6 };
const round = (o = {}, list = FULL) => new Run().start().began().views(FULL).result(list, { reason: 'done', ...o });

test('a scan from before, with its list of spots: the whole path', () => {
  const r = old().start();
  assert.equal(r.m.phase, 'scanning');
  assert.deepEqual(r.kinds, ['fx', 'saveScan', 'say', 'startSweep']);
  assert.deepEqual(M.pillOf(r.m), { text: 'Turn all the way round', warn: false });
  r.began().views(FULL);
  assert.equal(r.kinds.filter((k) => k === 'finishSweep').length, 1, 'finished once every direction was seen');
  assert.equal(r.m.phase, 'scanning', 'not done before the result is in');
  assert.equal(M.spotsDone(r.m), 0);
  r.result(FULL, { reason: 'done' });
  assert.equal(r.m.phase, 'moving');
  assert.deepEqual(r.said, ['Now stand beside the bed.']);
  assert.equal(M.pillOf(r.m).text, 'One more place');
  r.do('shutter');
  assert.equal(M.pillOf(r.m).text, 'Turn to both sides');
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

test('every kind of room begins with one turn, and nobody is told how many places there will be', () => {
  for (const kind of Object.keys(SPOTS)) {
    const m = M.newScan(kind);
    assert.deepEqual(m.visits.map((v) => v.key), ['middle'], kind);
    assert.ok(!/\d/.test(M.pillOf(new Run(m).start().m).text), kind);
  }
});

test('one turn that saw everything is the whole scan', () => {
  for (const l of [layout(), null, undefined]) { // no layout: the depth could not be worked out
    const r = round({ layout: l });
    assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state), r.said], ['building', ['done'], ['All the way round. The result comes next.']]);
    assert.ok(r.kinds.indexOf('saveScan') < r.kinds.indexOf('buildPicture'), 'saved before the picture');
    r.do({ type: 'buildProgress', progress: 0.6 }, { type: 'buildProgress', progress: 0.4 });
    assert.equal(r.m.buildProgress, 0.6, 'never runs backwards');
    r.do({ type: 'built', picture: true });
    assert.deepEqual([r.m.phase, r.m.outcome, r.m.picture], ['done', 'finished', true]);
  }
});

test('something hidden: one more place, the way there, and only that part to turn past', () => {
  const r = round({ layout: layout(BED) });
  assert.deepEqual([r.m.phase, r.m.at, M.pillOf(r.m).text], ['moving', 1, 'One more place']);
  assert.deepEqual(r.said, ['Behind something. Turn to the arrow and take about 2 steps.']);
  assert.deepEqual(r.m.visits[1].asked, { why: 'hidden', rel: 90, metres: 1.6 });
  assert.deepEqual(M.wayToPlace(r.m), at(190), 'the first turn began at 100, and the part is 90 to the right of that');
  assert.equal(M.wordsFor(r.m, 1).why, 'Turn to the arrow and take about 2 steps. The bed or a wardrobe may be in the way.');
  assert.deepEqual(r.last.filter((e) => e.type === 'saveSpot').map((e) => [e.index, e.visit.state]), [[0, 'done'], [1, 'todo']], 'stored at once, so it can be carried on');
  r.do('shutter');
  assert.deepEqual([r.m.phase, r.said, M.pillOf(r.m).text], ['scanning', ['Good. Turn slowly to both sides.'], 'Turn to both sides']);
  // They face 40 to the left of it, so the bins lie 40 further
  r.began(at(150)).views([34, 35, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(r.kinds.includes('finishSweep'), 'not all the way round');
  r.result([34, 35, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9], { heading: at(150) });
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state), r.said], ['building', ['done', 'done'], [SCAN.spotDone]]);
});

test('a far part, and the way round north', () => {
  const r = round({ layout: layout(FAR) });
  assert.deepEqual(r.m.visits[1].asked, { why: 'far', rel: -20, metres: 4 });
  assert.deepEqual([M.wayToPlace(r.m), r.said], [at(80), ['Further away. Turn to the arrow and take about 6 steps.']]);
  assert.match(M.wordsFor(r.m, 1).why, /The torch is too weak for that part from here\.$/);
  const north = new Run().start().began(at(350)).views(FULL).result(FULL, { heading: at(350), layout: layout({ from: 10, to: 50, wall: 6 }) });
  assert.deepEqual(M.wayToPlace(north.m), at(20));
});

test('a second place: back to the start first, because the arrow is from there', () => {
  const l = layout(BED, { from: 230, to: 270, hidden: 0.6, behind: 1 });
  const r = round({ layout: l });
  assert.ok(M.goesOn(r.m) === true);
  r.do('shutter').sweep(ARC, at(190));
  assert.deepEqual([r.m.phase, r.m.at, r.m.visits[2].asked.rel], ['moving', 2, -110]);
  assert.deepEqual(r.said, ['Behind something. Go back to where you started. Turn to the arrow and take about one step.']);
  const skipped = round({ layout: l }).do('skip');
  assert.deepEqual([skipped.m.at, skipped.said], [2, ['Behind something. Turn to the arrow and take about one step.']], 'they never left');
});

test('a missed part is asked for once more, from the same place', () => {
  const part = FULL.filter((b) => b < 20 || b > 24); // every direction was in a picture, but these could not be read
  const r = round({ layout: layout() }, part);
  assert.deepEqual([r.m.phase, r.m.at, r.said, r.kinds.at(-1)], ['scanning', 0, [SCAN.missed], 'startSweep']);
  assert.equal(M.pillOf(r.m).text, 'Follow the green arrow');
  assert.equal(M.openPart(r.m, 0), 225);
  r.began(at(300)).views([1, 2, 3, 4]);
  assert.ok(r.kinds.includes('finishSweep'), 'only what was missed');
  r.result([1, 2, 3, 4], { heading: at(300) });
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state)], ['building', ['done']]);
  // It can't be read this time either: something else is wrong there
  const q = round({}, part).began(at(300)).views([1, 2, 3, 4]).result([5, 6, 9], { heading: at(300), reason: 'done' });
  assert.deepEqual([q.m.phase, q.m.visits.map((v) => v.state)], ['building', ['todo']], 'and it is not called done');
  assert.equal(P.missedPart(q.m.visits[0].coverage, M.neededSlices(0)) !== null, true);
});

test('never more than three rounds are asked for, and the rest is named', () => {
  const l = layout(...[0, 90, 180, 270].map((from) => ({ from, to: from + 25, wall: 8 })));
  assert.equal(P.gapsLeft(l, []).length, 4);
  const r = round({ layout: l });
  let places = 0;
  while (r.m.phase === 'moving') { places++; r.do('shutter').sweep(ARC, M.wayToPlace(r.m) ?? undefined); }
  assert.equal(places, P.PLAN.rounds);
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state)], ['building', ['done', 'done', 'done', 'done', 'skipped']]);
  assert.equal(new Set(r.m.visits.slice(1).map((v) => v.asked.rel)).size, 4, 'never the same twice');
  assert.ok(!r.said.includes(SCAN.spotDone));
});

test('"Finish now": on the way, while paused and while the turn runs', () => {
  const r = round({ layout: layout(BED) }).do('finishNow');
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => [v.state, v.asked?.rel])], ['building', [['done', undefined], ['skipped', 90]]]);
  assert.deepEqual(r.said, [], 'no praise for half of it');
  const p = new Run().start().began().views(FULL.slice(0, 9)).do('shutter').result(FULL.slice(0, 9)).do('finishNow');
  assert.deepEqual([p.m.phase, p.m.visits.map((v) => v.state), M.degreesOf(p.m.visits[0].coverage)], ['building', ['todo'], 110], 'what was turned past stays');
  const s = new Run().start().began().views(FULL.slice(0, 9)).do('finishNow');
  assert.deepEqual([s.m.phase, s.kinds, s.m.ending], ['scanning', ['finishSweep'], true]);
  assert.equal(s.result(FULL.slice(0, 9), { layout: layout(BED) }).m.phase, 'building', 'and nothing more is asked for');
  // The part it was analysing when they paused still counts
  const w = new Run().start().began().views(FULL).do('shutter', 'finishNow');
  assert.equal(w.result(FULL).m.phase, 'building');
  const none = new Run().start();
  assert.equal(none.do('finishNow').m.ending, false, 'nothing to finish with');
  const lost = new Run().start().began().views(FULL.slice(0, 9)).do('finishNow', { type: 'sweepLost', why: 'camera' });
  assert.deepEqual([lost.m.phase, lost.m.ending], ['paused', false]);
});

test('a place added by hand is turned all the way round, and comes before what the scan asks for', () => {
  const r = new Run().start().began().views(FULL).do('addPlace');
  assert.deepEqual(r.said, ['Added. That comes next.']);
  assert.equal(r.do('addPlace').m.visits.length, 2, 'one at a time');
  r.result(FULL, { layout: layout(BED) });
  assert.deepEqual([r.m.phase, r.m.visits[1].asked.why, r.said, M.wayToPlace(r.m)], ['moving', 'own', [ROUND.goOwn], null]);
  r.do('shutter').began(at(10)).views(ARC);
  assert.ok(!r.kinds.includes('finishSweep'));
  r.views(FULL).result(FULL, { heading: at(10) });
  assert.deepEqual([r.m.phase, r.m.at, r.m.visits[2].asked.why, r.m.rounds], ['moving', 2, 'hidden', 1]);
  const done = new Run(M.newScan('bedroom', round().m.visits)).do('addPlace').start();
  assert.deepEqual([done.m.phase, done.m.at], ['moving', 1], 'also to a finished scan');
  const one = new Run().start({ battery: 9 }).do('scanOne').began().views(FULL).do('addPlace').result(FULL, { layout: layout(BED) });
  assert.equal(one.m.phase, 'moving');
  assert.equal(one.do('shutter').sweep(FULL).m.phase, 'building', 'with "Scan one spot" nothing is asked for besides');
});

test('the arrow goes when the phone no longer knows the direction; the place stays', () => {
  const r = round({ layout: layout(BED) });
  assert.deepEqual(M.wayToPlace(r.do({ type: 'facing', session: 's:1' }).m), at(190));
  const { m } = r;
  assert.equal(r.do({ type: 'facing', session: 's:1' }).m, m);
  r.do({ type: 'facing', session: 's:2' });
  assert.equal(M.wayToPlace(r.m), null);
  assert.equal(M.wordsFor(r.m, 1).go, 'Behind something. Go to a part you couldn’t see from where you started.');
  r.do('shutter').sweep(ARC, at(20, 's:2'));
  assert.deepEqual([r.m.phase, r.m.visits[1].heading], ['building', at(20, 's:2')]);
});

test('a pause in the middle, and carrying on later, keep the plan', () => {
  // The two halves of the first turn each bring what they could see
  const seen = (l, from, to) => ({ ...l, slices: l.slices.map((s, i) => ({ ...s, seen: i * 5 >= from && i * 5 < to ? 1 : 0 })) });
  const r = new Run().start().began().views(FULL.slice(0, 18)).do('shutter').result(FULL.slice(0, 18), { layout: seen(layout(BED), 0, 180) }).do('shutter');
  r.began(at(270)).views(FULL.slice(1, 19)).result(FULL.slice(1, 19), { heading: at(270), layout: seen(layout(), 0, 180) });
  assert.deepEqual([r.m.phase, r.m.visits[1].asked.rel], ['moving', 90]);
  // Left while the first turn was still being analysed
  const q = new Run().start().began().views(FULL).do('back', 'saveForLater').result(FULL, { layout: layout(BED) });
  assert.deepEqual([q.kinds, q.m.phase], [['saveSpot', 'saveSpot'], 'done']);
  const n = new Run(M.newScan('bedroom', q.m.visits)).start();
  assert.deepEqual([n.m.phase, n.m.at, n.said, M.wayToPlace(n.m)], ['moving', 1, ['Behind something. Turn to the arrow and take about 2 steps.'], at(190)]);
  n.do('shutter').began(at(190)).views([0, 1, 2]).do('shutter').result([0, 1, 2], { heading: at(190) }).do('shutter');
  assert.deepEqual([n.m.phase, n.kinds.at(-1)], ['scanning', 'startSweep']);
  n.sweep(ARC, at(190));
  assert.deepEqual([n.m.phase, n.m.visits.map((v) => v.state)], ['building', ['done', 'done']]);
});

test('a first turn that begins again has another 0, so what was asked for from the old one has no direction', () => {
  const half = { ...round({ layout: layout(BED) }).m.visits[0], state: 'todo' };
  half.coverage = half.coverage.map((c, i) => (i < 60 ? c : 0));
  const asked = { ...round({ layout: layout(BED) }).m.visits[1], state: 'skipped' };
  const m = M.newScan('bedroom', [half, asked], { spot: 'middle', keep: false });
  assert.deepEqual([m.at, M.degreesOf(m.visits[0].coverage), m.visits[1].asked.rel], [0, 0, null]);
  const keep = M.newScan('bedroom', [half, asked], { spot: 'middle', keep: true });
  assert.deepEqual([keep.at, M.degreesOf(keep.visits[0].coverage), keep.visits[1].asked.rel], [0, 300, 90]);
  assert.equal(new Run(M.newScan('bedroom', [half, asked])).start().m.phase, 'building', 'given up once: not again by itself');
});

const TWO = [BED, { from: 230, to: 290, hidden: 0.6, behind: 1.6 }];
/** Out of the store again, as a new camera page gets it. */
const stored = (m) => JSON.parse(JSON.stringify(m.visits));

test('what the first turn could not see is stored with it, so carrying on later still goes there or names it', () => {
  const gone = {
    'left on the way': () => round({ layout: layout(...TWO) }).do('back', 'saveForLater'),
    'left while it was analysed': () => new Run().start().began().views(FULL).do('back', 'saveForLater').result(FULL, { layout: layout(...TWO) }),
    'the app was closed': () => round({ layout: layout(...TWO) }),
  };
  for (const [name, leave] of Object.entries(gone)) {
    const first = leave();
    assert.equal(first.log.filter((e) => e.type === 'saveSpot' && e.index === 0).at(-1).visit.layout.slices.length, 72, name);
    const r = new Run(M.newScan('bedroom', stored(first.m))).start();
    r.do('shutter').sweep(ARC, M.wayToPlace(r.m) ?? undefined);
    assert.deepEqual([r.m.phase, r.m.at, r.m.visits.length], ['moving', 2, 3], name);
    r.do('finishNow');
    assert.deepEqual([r.m.visits.map((v) => v.state), r.said.includes(SCAN.spotDone)], [['done', 'done', 'skipped'], false], name);
    const s = new Run(M.newScan('bedroom', stored(first.m))).start().do('skip');
    assert.deepEqual([s.m.phase, s.m.at], ['moving', 2], `${name}: also when the first one is skipped`);
  }
  // "Scan it now" of the skipped one knows it too
  const done = round({ layout: layout(...TWO) }).do('skip', 'skip');
  assert.equal(M.newScan('bedroom', stored(done.m), { spot: 'place2', keep: false }).layout.slices.length, 72);
});

test('stored distances go when the first turn begins again, and a scan without them is not praised', () => {
  const half = new Run().start().began().views(FULL.slice(0, 18)).do('shutter').result(FULL.slice(0, 18), { layout: layout(BED) });
  assert.ok(half.m.visits[0].layout);
  const over = M.newScan('bedroom', stored(half.m));
  assert.deepEqual([over.layout, 'layout' in over.visits[0]], [null, false]);
  const other = half.do('shutter').sweep(FULL, at(30, 's:2'));
  assert.equal('layout' in other.m.visits[0], false, 'another 0: the old directions mean nothing');
  // Stored by the version before this one
  const old_ = stored(round({ layout: layout(BED) }).m).map(({ layout: _, ...v }) => v);
  const r = new Run(M.newScan('bedroom', old_)).start().do('shutter').sweep(ARC, at(190));
  assert.deepEqual([r.m.phase, r.said], ['building', []], 'other parts may have been hidden');
});

test('the app was closed after the first turn was stored, before the next place was: it still goes there', () => {
  const [first] = stored(round({ layout: layout(BED) }).m);
  const r = new Run(M.newScan('bedroom', [first])).start();
  assert.deepEqual([r.m.phase, r.m.at, r.said, r.m.visits.length], ['moving', 1, ['Behind something. Turn to the arrow and take about 2 steps.'], 2]);
  const { layout: _, ...flat } = first;
  assert.equal(new Run(M.newScan('bedroom', [flat])).start().m.phase, 'building', 'done, without a picture and distances');
});

test('"Scan it now" of one place leaves the others as they were', () => {
  const r = new Run().start().began().views(FULL.slice(0, 24)).do('shutter').result(FULL.slice(0, 24)).do('addPlace', 'finishNow');
  assert.deepEqual(r.m.visits.map((v) => [v.state, M.degreesOf(v.coverage)]), [['todo', 260], ['skipped', 0]]);
  const n = new Run(M.newScan('bedroom', stored(r.m), { spot: 'place2', keep: false })).start().do('shutter').sweep(FULL);
  assert.deepEqual([n.m.phase, n.m.visits.map((v) => [v.state, M.degreesOf(v.coverage)])], ['building', [['todo', 260], ['done', 360]]]);
  assert.ok(!n.log.some((e) => e.type === 'saveSpot' && e.index === 0), 'nothing is written over it');
});

test('sent on, and the turn failed after a pause: it says to go back, and waits for a tap', () => {
  const lost = { type: 'sweepLost', why: 'failed' };
  for (const [name, go] of Object.entries({
    'hidden, then lost': (r) => r.do({ type: 'interrupt', why: 'hidden' }, lost, 'shutter'),
    'asked, then no result': (r) => r.do('shutter', 'back').result(FULL, { ok: false }).do('keepGoing'),
    'back, then lost': (r) => r.do('back', lost, 'keepGoing'),
  })) {
    const r = go(early());
    assert.deepEqual([r.said, r.m.phase, r.m.paused.why, r.kinds.includes('startSweep')], [[ROUND.failed], 'paused', 'failed', false], name);
    r.do('shutter');
    assert.deepEqual([r.said, r.kinds.at(-1), r.m.at], [[SCAN.again], 'startSweep', 0], `${name}: they are back`);
  }
  // Never sent anywhere: carry on as always
  const here = new Run().start().began().views(FULL).do({ type: 'interrupt', why: 'hidden' }, lost, 'shutter');
  assert.deepEqual([here.said, here.kinds.at(-1)], [[SCAN.again], 'startSweep']);
});

test('the turn is over: nothing holds them, loses them or slows them down any more', () => {
  // The last pictures come while they hold still
  const h = new Run().start().began().motion(5, 20).views(FULL.slice(0, 33)).do({ type: 'candidate', t: 30 });
  assert.equal(h.m.phase, 'holdStill');
  h.views(FULL.slice(33));
  assert.deepEqual([h.m.phase, h.m.hold], ['scanning', null]);
  h.do(news(layout(BED)));
  assert.deepEqual(h.said, [GO]);
  // The native side ends it by itself during a hold, or while they are lost
  for (const go of [(r) => r.do({ type: 'candidate', t: 30 }), (r) => r.motion(250, 200)]) {
    const r = go(new Run().start().began().motion(5, 20).views(FULL.slice(0, 30)));
    assert.ok(['holdStill', 'lost'].includes(r.m.phase));
    r.do(news(layout(BED)));
    assert.deepEqual([r.m.phase, r.said, M.viewOf(r.m).phase], ['scanning', [GO], 'moving']);
  }
  // The phone is lowered
  const r = new Run().start().began().views(FULL).motion(250, 300);
  assert.deepEqual([r.m.phase, r.said, endingScan(r.m)], ['scanning', [], true]);
  r.motion(150, 300).do({ type: 'steady', steady: false, t: 5000 }, { type: 'steady', steady: false, t: 9000 }, { type: 'candidate', t: 9000 });
  assert.deepEqual([r.m.phase, r.m.tooFast, r.m.slow, r.last], ['scanning', false, false, []]);
  // It was too fast at the end
  const f = new Run().start().began().views(FULL.slice(0, 33)).motion(150, 60);
  assert.equal(f.m.tooFast, true);
  assert.equal(f.views(FULL.slice(33)).m.tooFast, false);
});

test('carried on before the last part is read: "Turn slowly" comes with the sweep that records it', () => {
  const r = new Run().start().began().views(FULL.slice(0, 20)).do('shutter', 'shutter');
  assert.deepEqual([r.m.phase, r.said, r.m.owesAgain], ['scanning', [SCAN.reading], true]);
  r.do(news(null, { bins: bins(FULL.slice(0, 20)), views: 20 }));
  assert.deepEqual(r.said, []);
  r.result(FULL.slice(0, 20));
  assert.deepEqual([r.kinds, r.said, r.m.owesAgain], [['saveSpot', 'say', 'startSweep'], [SCAN.again], false]);
  // Paused again meanwhile
  const p = new Run().start().began().views(FULL.slice(0, 20)).do('shutter', 'shutter', 'shutter').result(FULL.slice(0, 20));
  assert.deepEqual([p.m.phase, p.kinds, p.m.owesAgain], ['paused', ['saveSpot'], false]);
  // Also when they had lost their place before the pause: that sweep is over
  const l = new Run().start().began().motion(5, 20).views(FULL.slice(0, 20)).motion(250, 200);
  assert.equal(l.m.phase, 'lost');
  assert.deepEqual([l.do('shutter', 'shutter').m.phase, l.said], ['scanning', [SCAN.reading]]);
  // All of it was turned past: nothing to turn for
  const all = new Run().start().began().views(FULL).do('shutter', 'shutter');
  assert.deepEqual([all.said, all.m.owesAgain], [[], false]);
});

test('"Another place" after "Finish now" in a half turn: that turn ends, and the added place comes next', () => {
  const half = FULL.slice(0, 20);
  for (const go of [
    (r) => r.do('finishNow', 'addPlace').result(half, { layout: layout(BED) }),
    (r) => r.do('shutter', 'finishNow', 'addPlace').result(half),
    (r) => r.do('finishNow', 'addPlace', 'shutter').result(half).do('shutter'),
    (r) => r.do('finishNow', 'addPlace', { type: 'sweepLost', why: 'failed' }, 'shutter'),
  ]) {
    const r = go(new Run().start().began().views(half));
    assert.deepEqual([r.m.phase, r.m.at, r.m.visits[1].asked.why, r.said.at(-1), r.log.filter((e) => e.type === 'startSweep').length], ['moving', 1, 'own', ROUND.goOwn, 1]);
  }
  const r = new Run().start().began().views(half).do('finishNow', 'addPlace').result(half).do('shutter').sweep(FULL);
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state)], ['building', ['todo', 'done']]);
  const later = M.newScan('bedroom', stored(r.m));
  assert.equal(M.degreesOf(later.visits[0].coverage), 220, 'given up: not again by itself');
});

test('the next place to do is the same for the scan and for the note', () => {
  const v = (state, n, asked) => ({ ...visit({ coverage: new Array(72).fill(1).fill(0, n) }), key: asked ? 'place2' : 'middle', state, heading: null, ...(asked ? { asked } : {}) });
  const hidden = { why: 'hidden', rel: 90, metres: 1 };
  assert.deepEqual([M.nextOpen([v('todo', 62), v('todo', 0, hidden)]), M.nextOpen([v('todo', 62)]), M.nextOpen([v('todo', 62), v('done', 72, hidden)])], [1, 0, -1]);
});

// ---- what comes next, before the result is in ----

const news = (l, o = {}) => ({ type: 'roomPlan', views: 36, bins: all36, heading: at(100), layout: l, ...o });
const GO = 'Behind something. Turn to the arrow and take about 2 steps.';
/** The first turn is over and still being analysed, and the plan of it has come. */
const early = (l = layout(BED), o) => new Run().start().began().views(FULL).do(news(l, o));
const finalOf = (r, l = layout(BED), o = {}) => r.result(FULL, { reason: 'done', layout: l, ...o });

test('early: the way to the next place is shown and said at once, and nothing of it is stored', () => {
  const r = early();
  const v = M.viewOf(r.m);
  assert.deepEqual([r.m.phase, r.m.at, r.m.visits.length, r.m.visits[0].state], ['scanning', 0, 1, 'todo'], 'the scan itself waits for the result');
  assert.deepEqual([v.phase, v.at, M.pillOf(v).text, M.wayToPlace(v)], ['moving', 1, 'One more place', at(190)]);
  assert.deepEqual([r.said, r.kinds], [[GO], ['fx', 'say']]);
  assert.deepEqual(r.do(news(layout())).last, [], 'once');
  // Walking is not turning too fast, and nobody is lost
  assert.deepEqual([r.motion(250, 400).m.phase, r.m.tooFast], ['scanning', false]);
  finalOf(r);
  assert.deepEqual([r.m.phase, r.m.at, r.m.soon, r.said, r.kinds], ['moving', 1, null, [], ['saveSpot', 'saveSpot']], 'stored now, and not said twice');
  assert.deepEqual(r.m.visits, round({ layout: layout(BED) }).m.visits, 'exactly what it would be without it');
});

test('early: nothing more is needed, or there is no depth', () => {
  for (const l of [layout(), null]) {
    const r = early(l);
    assert.deepEqual([r.m.phase, r.m.soon.machine.phase, M.viewOf(r.m) === r.m, r.last], ['scanning', 'building', true, []]);
    finalOf(r, l);
    assert.deepEqual([r.m.phase, r.said], ['building', [SCAN.roundDone]]);
  }
});

test('early: "I’m there" before the result: it says so, and begins by itself', () => {
  const r = early().do('shutter');
  assert.deepEqual([r.said, r.kinds.includes('startSweep'), M.waitsThere(r.m)], [['Nearly ready. I’ll start by myself.'], false, true]);
  assert.deepEqual(r.do('shutter').last, [], 'again: it still waits, and is not paused');
  finalOf(r);
  assert.deepEqual([r.m.phase, r.m.at, r.said, r.kinds.at(-1)], ['scanning', 1, [ROUND.sides], 'startSweep']);
  assert.equal(r.sweep(ARC, at(190)).m.phase, 'building');
});

test('early: the result says something else, and has the last word', () => {
  const other = layout({ from: 230, to: 290, hidden: 0.6, behind: 1.6 });
  for (const there of [false, true]) {
    const r = early();
    if (there) r.do('shutter');
    finalOf(r, other);
    assert.deepEqual([r.m.phase, r.m.visits[1].asked.rel, r.said, r.kinds.includes('startSweep')], ['moving', -100, [`I looked again. ${GO}`], false], 'no turn begins at the wrong place');
  }
  assert.deepEqual([finalOf(early(), layout()).m.phase, finalOf(early().do('shutter'), null).m.phase], ['building', 'building'], 'none is needed after all');
  const more = finalOf(early(layout()));
  assert.deepEqual([more.m.phase, more.said], ['moving', [`I looked again. ${GO}`]]);
  // Hardly another direction: the same place
  const near = finalOf(early().do('shutter'), layout({ ...BED, from: 70, to: 130 }));
  assert.deepEqual([near.m.phase, near.m.visits[1].asked.rel], ['scanning', 100]);
});

test('early: the turn failed after all', () => {
  const fails = [{ type: 'sweepLost', why: 'failed' }, { type: 'sweepDone', ok: false, views: 36, bins: all36, heading: at(100), reason: 'done' }];
  for (const e of fails) for (const there of [false, true]) {
    const r = early();
    if (there) r.do('shutter');
    r.do(e);
    assert.deepEqual([r.m.phase, r.m.paused.why, r.m.at, r.m.soon, r.said], ['paused', 'failed', 0, null, [ROUND.failed]]);
    assert.deepEqual([r.do('shutter').m.phase, r.kinds.at(-1)], ['scanning', 'startSweep'], 'the first turn again');
  }
  assert.deepEqual(early(layout()).do(fails[0]).said, [], 'they were not sent anywhere');
});

test('early: a part was missed, so nobody leaves', () => {
  const part = { bins: bins(FULL.filter((b) => b < 20 || b > 24)) };
  const r = early(layout(BED), part);
  assert.deepEqual([M.staysHere(r.m), M.viewOf(r.m) === r.m, r.said], [true, true, []]);
  r.result(FULL.filter((b) => b < 20 || b > 24), { reason: 'done', layout: layout(BED) });
  assert.deepEqual([r.m.phase, r.said, r.kinds.at(-1)], ['scanning', [SCAN.missed], 'startSweep']);
});

test('early: a pause, a call, leaving and going back in that moment', () => {
  for (const stop of [['shutter', { type: 'interrupt', why: 'hidden' }], [{ type: 'interrupt', why: 'call' }], ['back']]) {
    const carryOn = stop[0] === 'back' ? 'keepGoing' : 'shutter';
    // carried on before the result
    const r = early().do(...stop);
    assert.ok(['paused', 'leaving'].includes(r.m.phase) && M.viewOf(r.m) === r.m);
    r.do(carryOn);
    assert.deepEqual([M.viewOf(r.m).phase, M.waitsThere(r.m), r.said], ['moving', false, [GO]], 'it says again where to go, and not to turn');
    assert.deepEqual([finalOf(r).m.phase, r.said], ['moving', []]);
    // and after it
    const q = finalOf(early().do(...stop));
    assert.deepEqual([q.kinds, q.m.soon], [['saveSpot', 'saveSpot'], null]);
    assert.ok(['paused', 'leaving'].includes(q.m.phase), 'nothing begins by itself');
    assert.deepEqual([q.do(carryOn).m.phase, q.said.at(-1)], ['moving', GO]);
  }
  // It comes while they are away
  const away = new Run().start().began().views(FULL).do({ type: 'interrupt', why: 'hidden' }, news(layout(BED)));
  assert.deepEqual([away.m.phase, away.said], ['paused', []]);
  assert.deepEqual(away.do('shutter').said, [GO]);
  const saved = finalOf(early().do('back', 'saveForLater'));
  assert.deepEqual([saved.m.outcome, saved.m.visits.map((v) => v.state)], ['saved', ['done', 'todo']]);
  const gone = early().do('back', 'discard');
  assert.deepEqual([gone.m.outcome, gone.m.soon, finalOf(gone).last], ['discarded', null, []]);
});

test('early: skip, another place and "Finish now" are done with the result', () => {
  const l = layout(BED, { from: 230, to: 270, hidden: 0.6, behind: 1 });
  const r = early(l).do('skip');
  assert.deepEqual([r.said, M.viewOf(r.m).at, r.kinds.includes('saveSpot')], [['Behind something. Turn to the arrow and take about one step.'], 2, false]);
  finalOf(r, l);
  assert.deepEqual([r.m.phase, r.m.at, r.m.visits.map((v) => v.state), r.said], ['moving', 2, ['done', 'skipped', 'todo'], []]);
  const last = early().do('skip');
  assert.equal(last.m.soon.machine.phase, 'building');
  assert.deepEqual([finalOf(last).m.phase, last.m.visits.map((v) => v.state)], ['building', ['done', 'skipped']]);
  const paused = finalOf(early().do('skip', { type: 'interrupt', why: 'call' }));
  assert.deepEqual([paused.m.phase, paused.m.visits.map((v) => v.state)], ['paused', ['done', 'skipped']]);

  const a = early().do('addPlace');
  assert.deepEqual([a.said, M.viewOf(a.m).at], [[ROUND.added], 1], 'the shown place stays');
  assert.equal(a.do('addPlace').m.soon.choices.length, 1);
  assert.deepEqual([finalOf(a).m.at, a.m.visits.map((v) => v.asked?.why), a.said], [1, [undefined, 'hidden', 'own'], []]);
  const b = early(layout()).do('addPlace');
  assert.deepEqual([M.viewOf(b.m).phase, b.said], ['moving', [ROUND.goOwn]], 'when it was only building');
  assert.deepEqual([finalOf(b, layout()).m.phase, b.said], ['moving', []]);

  const f = early().do('finishNow');
  assert.deepEqual([f.m.ending, M.viewOf(f.m) === f.m], [true, true]);
  assert.deepEqual([finalOf(f).m.phase, f.m.visits.map((v) => v.state)], ['building', ['done', 'skipped']]);
});

test('early: the sense of direction goes before the result', () => {
  const r = early().do({ type: 'facing', session: 's:2' });
  assert.equal(M.wayToPlace(M.viewOf(r.m)), null);
  finalOf(r);
  assert.deepEqual([r.m.phase, M.wayToPlace(r.m), r.said], ['moving', null, []]);
  const q = new Run().start().began().views(FULL).do({ type: 'facing', session: 's:2' }, news(layout(BED)));
  assert.deepEqual(q.said, ['Behind something. Go to a part you couldn’t see from where you started.']);
});

test('early: news that says nothing is not used', () => {
  assert.equal(early(layout(BED), { views: 2 }).m.soon, null);
  assert.equal(new Run().start().do(news(layout(BED))).m.soon, null, 'no sweep is analysed');
  assert.equal(new Run().start().began().views([0, 1, 2]).do(news(layout(BED), { bins: bins([0, 1, 2]) })).m.soon, null, 'it ran out of time: a pause is coming');
  assert.equal(new Run().start().began().views(FULL.slice(0, 30)).do(news(layout(BED))).m.soon.machine.phase, 'moving', 'the native side saw it was all round');
  assert.equal(round({ layout: layout(BED) }).do(news(layout(BED))).m.soon, null, 'late');
});

// ---- the plan itself ----

const visit = (o = {}) => ({ coverage: new Array(72).fill(1), ...o });
const planned = (l, o = {}) => P.planNext({ visits: [visit()], layout: l, rounds: 0, ...o });

test('plan: neighbours are one part, small ones and unsure ones are none', () => {
  assert.equal(planned(layout()), null);
  assert.equal(planned(null), null);
  assert.equal(planned({ slices: [], floor: -1, ceiling: null }), null);
  assert.equal(planned(layout({ ...BED, to: 75 })), null, 'a lamp');
  assert.equal(planned(layout({ ...BED, hidden: 0.1 })), null, 'the foot of the wall');
  assert.equal(planned(layout({ ...BED, seen: 0.1 })), null, 'hardly in a view');
  assert.equal(planned(layout({ from: 0, to: 360, wall: 2.83 })), null, 'the corners of an ordinary room are not far');
  const split = planned(layout({ ...BED, to: 85 }, { ...BED, from: 95 }));
  assert.deepEqual([split.rel, split.width], [90, 60], 'a flicker in between does not make two of it');
  assert.equal(planned(layout({ ...BED, wall: null })).why, 'hidden', 'also when the wall behind it is not known');
  const nan = planned(layout({ ...BED, wall: null, behind: null }));
  assert.equal(nan, null, 'nothing is known of it');
  assert.equal(planned(layout({ ...BED, behind: null })).metres, null);
});

test('plan: the most useful first, across the start of the turn, never wider than one look', () => {
  assert.equal(planned(layout({ ...BED, to: 90 }, { from: 200, to: 280, hidden: 0.7, behind: 1 })).rel, -120);
  assert.deepEqual([planned(layout({ ...BED, from: -30, to: 30 })).rel, planned(layout({ ...BED, from: 150, to: 210 })).rel].map(Math.abs), [0, 180]);
  const wide = planned(layout({ from: 0, to: 360, wall: 6 }));
  assert.ok(wide.width <= 2 * P.PLAN.half);
  const gaps = P.gapsLeft(layout({ from: 0, to: 360, wall: 6 }), []);
  for (const [i, a] of gaps.entries()) for (const b of gaps.slice(i + 1)) assert.ok(Math.abs((((a.rel - b.rel) % 360) + 540) % 360 - 180) >= P.PLAN.half, `${a.rel} ${b.rel}`);
});

test('plan: never the same part twice, and only so many', () => {
  const l = layout(BED);
  assert.equal(planned(l, { visits: [visit(), visit({ asked: { why: 'hidden', rel: 95, metres: 1 } })] }), null);
  assert.equal(planned(l, { visits: [visit(), visit({ asked: { why: 'own', rel: null, metres: null } })] }).rel, 90);
  assert.equal(planned(l, { rounds: P.PLAN.rounds }), null);
  const open = new Array(72).fill(1).fill(0, 10, 18);
  const need = new Array(72).fill(true);
  const here = { coverage: open, need, again: [] };
  assert.deepEqual(planned(l, { here }), { why: 'missed', rel: 70, width: 40, metres: 0 }, 'first what is missing here');
  assert.equal(planned(l, { here: { ...here, again: [75] } }).why, 'hidden');
  assert.equal(planned(null, { here: { ...here, coverage: new Array(72).fill(1).fill(0, 10, 12) } }), null, '10 degrees were in the pictures beside it');
});

test('plan: a bed asks for another place, whatever is behind it, and an empty room does not', () => {
  // What RoomDepth's slices give for a bed 2 m wide and 0.5 m high, 0.8 to 2.0 m away, by the free floor behind it (work/review-v9.json)
  for (const [strip, hidden] of [[0.4, 0.2], [0.6, 0.26], [0.8, 0.31], [1, 0.36], [1.2, 0.34]]) {
    const gap = planned(layout({ from: 50, to: 130, wall: 2 + strip, hidden, behind: 2 }));
    assert.deepEqual([gap?.why, gap?.rel], ['hidden', 90], `${strip} m behind it`);
  }
  assert.equal(planned(layout({ from: 85, to: 100, wall: 2.6, hidden: 0.26, behind: 2 })), null, 'a chair');
  assert.equal(planned(layout({ from: 0, to: 360, hidden: 0.05 })), null, 'flicker');
});

test('plan: when the size is only a guess, nobody is sent far and no steps are said', () => {
  const guess = { ...layout(BED, FAR), sure: false };
  assert.deepEqual(P.gapsLeft(guess, []).map((g) => [g.why, g.rel, g.metres]), [['hidden', 90, null]]);
  assert.deepEqual(round({ layout: guess }).said, ['Behind something. Turn to the arrow and go that way.']);
  assert.equal(P.gapsLeft({ ...guess, sure: true }, []).length, 2);
  assert.equal(P.addLayout(layout(), guess, 0).sure, false);
  assert.equal(P.addLayout(guess, layout(), 0).sure, false);
  assert.equal('sure' in P.addLayout(layout(), layout(), 0), false);
});

test('plan: steps are rough, at least one, and nobody is sent far', () => {
  assert.deepEqual([null, 0, 0.3, 1.6, 2.1, 40].map((metres) => P.stepsOf({ metres })), [null, 1, 1, 2, 3, P.PLAN.mostSteps]);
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
  const r = old().start().sweep(FULL).do('shutter').began().views(ARC.filter((b) => b !== 4 && b !== 5));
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
  const r = old().start().began(at(100)).views(FULL.slice(0, 18));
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
  assert.deepEqual([q.m.phase, q.kinds], ['scanning', ['say', 'startSweep']]);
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

test('hold still: an end after 1.9 s, none when moving away or when it goes', () => {
  const hold = () => { const r = new Run().start().began().motion(5, 20); return r.do({ type: 'candidate', t: r.t }); };
  const r = hold();
  assert.deepEqual([r.m.phase, M.pillOf(r.m)], ['holdStill', { text: 'Hold still', warn: true }]);
  r.motion(3, 1880);
  assert.deepEqual([r.m.phase, r.m.marks], ['holdStill', 0]);
  r.motion(3, 20);
  assert.deepEqual([r.m.phase, r.m.marks], ['scanning', 1]);
  assert.ok(r.last.every((e) => e.about === 'find'), 'about a find, so it stays quiet unless allowed');
  assert.equal(r.last.find((e) => e.type === 'say').quiet, SCAN.shinesQuiet);
  assert.ok(!r.last.some((e) => e.name === 'found'), 'not checked yet, so no alarm');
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
    const r = old().start().began().motion(5, 20).views(FULL.slice(0, 30)); // the native side ends it by itself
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
  const r = old().start({ battery: 9 }).do('scanOne').sweep(FULL);
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state)], ['building', ['done', 'skipped', 'skipped']]);
  assert.deepEqual(r.last.filter((e) => e.type === 'saveSpot').map((e) => [e.index, e.visit.state]), [[0, 'done'], [1, 'skipped'], [2, 'skipped']]);
});

test('skip: not stood at, and the last skip goes on to building', () => {
  const r = old().start().sweep(FULL).do('skip');
  assert.deepEqual([r.m.phase, r.m.at, r.said], ['moving', 2, ['Last one. Go to the desk.']]);
  r.do('skip');
  assert.deepEqual([r.m.phase, r.m.visits.map((v) => v.state), M.spotsDone(r.m)], ['building', ['done', 'skipped', 'skipped'], 1]);
});


test('save for later, then carry on at the next spot', () => {
  const r = old().start().sweep(FULL).do('shutter').began().views([0, 1, 2]).do('back');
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
  };
  for (const [name, go] of Object.entries(leave)) {
    const r = go(old().start().began().views(FULL)).result(FULL, { reason: 'done' });
    assert.deepEqual([r.kinds, r.last[0].visit.state, M.spotsDone(r.m)], [['saveSpot'], 'done', 1], name);
    assert.notEqual(r.m.phase, 'moving', `${name}: it doesn’t go on by itself`);
    assert.equal(M.newScan('bedroom', r.m.visits).at, 1, name);
  }
  const p = leave.paused(old().start().began().views(FULL)).result(FULL).do('shutter');
  assert.deepEqual([p.m.phase, p.m.at], ['moving', 1]);
  // a part of the spot is still only a part
  assert.equal(old().start().began().views([0, 1, 2]).do('shutter').result([0, 1, 2]).m.visits[0].state, 'todo');
});

test('carrying on with no spot left to do goes straight to building, whatever the battery', () => {
  const r = old().start().sweep(FULL).do('skip', 'shutter').began().views(ARC).do('back', 'saveForLater').result(ARC);
  assert.deepEqual(r.m.visits.map((v) => v.state), ['done', 'skipped', 'done']);
  const n = new Run(M.newScan('bedroom', r.m.visits)).start({ battery: 5 });
  assert.deepEqual([n.m.phase, n.m.visits.map((v) => v.state)], ['building', ['done', 'skipped', 'done']]);
  assert.deepEqual(n.last.filter((e) => e.type === 'saveScan').map((e) => e.state), ['running', 'done']);
  assert.ok(!n.kinds.includes('startSweep'));
});

test('"That’s every spot" only when they stood at every one', () => {
  assert.deepEqual(old().start().sweep(FULL).do('shutter').sweep(ARC).do('shutter').sweep(ARC).said, [SCAN.spotDone]);
  assert.ok(!old().start({ battery: 9 }).do('scanOne').sweep(FULL).said.includes(SCAN.spotDone));
  assert.ok(!old().start().sweep(FULL).do('skip', 'skip').said.includes(SCAN.spotDone));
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
  const building = () => old().start().sweep(FULL).do('skip', 'skip');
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
  moving: () => old().start().sweep(FULL),
  paused: () => new Run().start().began().views([0, 1, 2]).do('shutter'),
  pausedMoving: () => old().start().sweep(FULL).do({ type: 'interrupt', why: 'call' }),
  leaving: () => new Run().start().began().views([0, 1, 2]).do('back'),
  leavingPaused: () => new Run().start().began().views([0, 1, 2]).do('shutter', 'back'),
  building: () => new Run().start().sweep(FULL),
  done: () => new Run().start().sweep(FULL).do('skipPicture'),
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
    r.do('keepGoing'); // lost: that sweep has ended, and the next one has its own start
    const to = { starting: 'scanning', scanning: 'scanning', finishing: 'scanning', holdStill: 'scanning', lost: 'scanning', moving: 'moving', paused: 'paused', pausedMoving: 'paused' }[name];
    assert.equal(r.m.phase, to, name);
  }
});

test('heat: noted at severe without hiding what to do, paused at critical', () => {
  const r = new Run().start().began().do({ type: 'heat', thermal: 3 });
  assert.deepEqual([r.m.phase, r.m.hot, M.pillOf(r.m).text], ['scanning', true, 'Turn all the way round']);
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

const anyRoom = (rnd) => ({
  floor: -1, ceiling: null,
  slices: Array.from({ length: 72 }, () => ({ wall: rnd() < 0.2 ? null : rnd() * 9, hidden: rnd(), behind: rnd() < 0.3 ? null : rnd() * 4, seen: rnd() < 0.1 ? 0 : 1 })),
});

test('60,000 random events: the rules always hold', () => {
  const kinds = Object.keys(SPOTS);
  const seen = new Set();
  const early_ = new Set();
  for (let seed = 1; seed <= 600; seed++) {
    const rnd = random(seed);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const kind = pick(kinds);
    const r = new Run(rnd() < 0.3 ? M.newScan(kind, listed(kind)) : M.newScan(kind));
    let sweeping = false; // what the camera is really doing
    let list = [];
    let t = 0;
    for (let i = 0; i < 100; i++) {
      t += rnd() * 700;
      const e = pick([
        () => ({ type: 'start', device: { ...OK, battery: rnd() < 0.2 ? 5 : 80 } }),
        () => 'scanOne', () => 'scanAll', () => 'closePanel', () => 'shutter', () => 'skip', () => 'back', () => 'keepGoing',
        () => (rnd() < 0.1 ? 'saveForLater' : 'keepGoing'), () => (rnd() < 0.1 ? 'discard' : 'keepGoing'), () => (rnd() < 0.3 ? 'addPlace' : 'shutter'), () => (rnd() < 0.2 ? 'finishNow' : 'shutter'),
        () => ({ type: 'facing', session: rnd() < 0.9 ? 's:1' : 's:2' }),
        ...new Array(3).fill(() => ({ type: 'roomPlan', views: 36, bins: bins(rnd() < 0.7 ? FULL : ARC), heading: at(rnd() * 360), layout: rnd() < 0.8 ? anyRoom(rnd) : null })),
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
          return { type: 'sweepDone', ok: rnd() < 0.9, views: whole.length, bins: bins(whole), heading: at(rnd() * 360), reason: 'user', layout: rnd() < 0.5 ? anyRoom(rnd) : null };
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
      if (m.soon) early_.add(M.viewOf(m).phase);
      if (e.type === 'roomPlan') assert.ok(r.last.every((x) => x.type === 'fx' || x.type === 'say'), 'nothing is stored or started from it');
      const turnedPhase = m.soon !== before.soon && ['holdStill', 'lost'].includes(before.phase) ? 'scanning' : before.phase;
      if (e.type === 'roomPlan') assert.deepEqual([m.visits, m.at, m.phase], [before.visits, before.at, turnedPhase]);
      if (m.sweep?.state === 'finishing' && before.sweep?.state !== 'finishing') assert.ok(!['holdStill', 'lost'].includes(m.phase), `seed ${seed} ${JSON.stringify(e)}: the turn is over`);
      assert.ok(!m.soon || (m.sweep !== null && m.soon.machine.soon === null), 'only while a sweep is analysed');
      const where = `seed ${seed}, event ${i} ${JSON.stringify(e)}: ${before.phase} to ${m.phase}`;
      assert.equal(m.sweep !== null, sweeping, where);
      assert.equal(m.paused !== null, m.phase === 'paused' || (m.phase === 'leaving' && m.leavingFrom === 'paused'), where);
      assert.equal(m.leavingFrom !== null, m.phase === 'leaving', where);
      assert.equal(m.hold !== null, m.phase === 'holdStill', where);
      assert.equal(m.outcome !== null, m.phase === 'done', where);
      assert.equal(new Set(m.visits.map((v) => v.key)).size, m.visits.length, `${where}: every place has its own key`);
      assert.ok(m.rounds <= P.PLAN.rounds, where);
      assert.ok(!m.ending || m.sweep !== null, `${where}: "Finish now" waits only for a sweep`);
      M.wordsFor(m, m.at);
      // a spot is only ever done when enough of it was turned past and analysed, and stays done
      m.visits.forEach((v, k) => {
        if (v.state === 'done') assert.equal(P.missedPart(v.coverage, M.neededSlices(k, v)), null, where);
        if (before.visits[k]?.state === 'done') assert.equal(v.state, 'done', where);
      });
      if (m.phase === 'scanning') assert.ok(m.sweep !== null, `${where}: scanning without a sweep`);
      if (r.last.some((x) => x.type === 'say' && x.text === SCAN.again)) assert.ok(r.last.some((x) => x.type === 'startSweep'), `${where}: "Turn slowly" with nothing recording`);
      assert.equal(m.layout ?? null, m.visits[0].layout ?? null, `${where}: what the first turn saw is stored with it`);
      if (['moving', 'building', 'ready', 'lowBattery'].includes(m.phase)) assert.equal(m.sweep, null, where);
      if (before.phase === 'building' || before.phase === 'done') assert.ok(['building', 'done'].includes(m.phase), where);
      M.pillOf(m);
    }
  }
  assert.ok(early_.has('moving') && early_.has('scanning'));
  assert.equal(seen.size, 10, `every state was reached: ${[...seen]}`);
});
