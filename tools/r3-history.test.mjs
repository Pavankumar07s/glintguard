// History of a room, replay, "Not seen yet" and wide windows (src/r3/data/history.ts, replay.ts, gaps.ts, shell/pane.ts and
// stage.ts). How a trail is recorded is tested with the scan itself, in r3-camera.test.mjs. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { canFinish, FINISH_WITHIN_MS, gapsOf, isGapId } from '../src/r3/data/gaps.ts';
import { compareScans, scanLines } from '../src/r3/data/history.ts';
import * as Copy from '../src/r3/data/copy.ts';
import { addTrail, createPlayer, createTrail, frameOf, lengthText, nextStop, playMs, replayOf, stepAt, stopsOf } from '../src/r3/data/replay.ts';
import { hasPlacesBeside } from '../src/r3/screens/lists.ts';
import { paneWidths, replayStage, stageOf } from '../src/r3/shell/stage.ts';
import { fakeTime } from './fixtures/r3Memory.mjs';

const FULL = new Array(72).fill(1);
const NO = new Array(72).fill(0);
const H = (bearing, session = 's:1') => ({ bearing, session });
const visit = (key, o = {}) => ({ key, state: 'done', startedAt: 1, endedAt: 2, coverage: FULL, heading: H(100), ...o });
const scan = (id, startedAt, spots, o = {}) => ({ id, roomId: 'r', startedAt, endedAt: startedAt + 9, zone: { name: '', offsetMin: 0 }, state: 'done', pausedWhy: null, spots, ...o });
/** seen: [scan, spot, bearing, elevation, session, find fields] */
function record(scans, seen = [], room = {}) {
  const rec = {
    v: 1, place: { id: 'p' }, rooms: [{ id: 'r', name: 'Bedroom', kind: 'bedroom', order: 0, pictureId: null, ...room }],
    scans, finds: [], observations: [], photos: [], cases: [], reports: [],
  };
  seen.forEach(([scanId, spotKey, bearing, elevation = 0, session = 's:1', o = {}], i) => {
    const at = scans.find((s) => s.id === scanId)?.startedAt ?? 0;
    rec.finds.push({ id: `f${i}`, roomId: 'r', label: `Glint ${i + 1}`, verdict: 'unsure', userVerdict: 'none', firstSeenScanId: scanId, at, ...o });
    rec.observations.push({
      id: `o${i}`, findId: `f${i}`, scanId, spotKey, source: 'room', at, score: 0.9 - i / 100, band: 'look_closer', windows: 3,
      direction: { rel: bearing - 100, elevation, heading: H(100, session) },
    });
  });
  return rec;
}
const labels = (list) => list.map((f) => f.label);

// ---- what changed ----

test('compare: only with the same sense of direction, else it says it can’t', () => {
  const now = scan('b', 100, [visit('middle')]);
  assert.equal(compareScans(record([now]), 'r'), null, 'one scan is no comparison');
  assert.equal(compareScans(record([now, scan('a', 1, [visit('middle', { state: 'todo' })])]), 'r'), null, 'nor is one that finished nothing');
  for (const old of [
    visit('middle', { heading: H(100, 's:2') }), visit('middle', { heading: null }), visit('bed'), visit('middle', { torchWeak: true }), visit('middle', { state: 'skipped' }),
  ]) {
    const spots = old.state === 'done' ? [old] : [old, visit('desk')];
    assert.deepEqual(compareScans(record([now, scan('a', 1, spots)], [['b', 'middle', 40]]), 'r'), { matched: false }, JSON.stringify(old.heading));
  }
});

test('compare: marked once, marked twice, and nothing said in between', () => {
  const scans = [scan('a', 1, [visit('middle')]), scan('b', 100, [visit('middle', { heading: H(130) }), visit('bed', { heading: H(0, 's:9') })])];
  const c = compareScans(record(scans, [
    ['a', 'middle', 200], ['b', 'middle', 207], // the same, from half a step away
    ['b', 'middle', 300], // only now
    ['a', 'middle', 20], // only before
    ['b', 'middle', 218], // 18 degrees from the first one: who knows
    ['b', 'bed', 90], // from a spot that can't be compared
  ]), 'r');
  assert.deepEqual([labels(c.onlyNow), labels(c.onlyBefore), c.both, c.unclear], [['Glint 3'], ['Glint 4'], 1, 2]);
});

test('compare: across north, and a find on the ceiling is not the one under it', () => {
  const scans = [scan('a', 1, [visit('middle')]), scan('b', 100, [visit('middle')])];
  const c = compareScans(record(scans, [['a', 'middle', 358], ['b', 'middle', 3], ['b', 'middle', 358, 45]]), 'r');
  assert.deepEqual([labels(c.onlyNow), c.both], [['Glint 3'], 1]);
});

test('compare: where the other scan didn’t look, nothing is "only now"; what the user settled is not brought up', () => {
  const half = FULL.map((_, i) => (i < 36 ? 1 : 0)); // 100 to 280
  const scans = [scan('a', 1, [visit('middle', { coverage: half })]), scan('b', 100, [visit('middle')])];
  const c = compareScans(record(scans, [['b', 'middle', 300], ['b', 'middle', 180], ['b', 'middle', 250, 0, 's:1', { userVerdict: 'mine' }]]), 'r');
  assert.deepEqual([labels(c.onlyNow), c.unclear], [['Glint 2'], 1]);
});

test('every scan is listed with what it found on its own', () => {
  const lines = scanLines(record([
    scan('a', 1, [visit('middle')]), scan('b', 100, [visit('middle')]), scan('c', 200, [visit('middle'), visit('bed', { state: 'todo', coverage: NO })], { state: 'paused' }),
  ], [['b', 'middle', 40], ['b', 'middle', 90]]), 'r');
  assert.deepEqual(lines.map((l) => [l.id, l.words, l.tone]), [['c', '1 of 2 spots', 'amber'], ['b', '2 not sure', 'amber'], ['a', 'Nothing found', 'nothing']]);
});

test('the words never say that something is new, gone, or not there', () => {
  const all = Object.values(Copy.HISTORY).map((x) => (typeof x === 'function' ? x(2, 'Glint 1') : x)).join(' | ');
  assert.doesNotMatch(all, /\bnew\b|\bmissing\b|\bappeared\b|\bsafe\b|\bclear\b/i);
  assert.match(Copy.HISTORY.onlyNowOne('X'), /may have been there/);
  assert.match(Copy.HISTORY.onlyBeforeOne('X'), /doesn’t mean/);
});

// ---- replay ----

/** 12 pictures, 30 degrees apart, half a second each. */
const ROUND = [0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33].map((b, i) => [i * 500, b]);

test('trail: only pictures that were used, from the first one on', () => {
  const t = createTrail();
  t.view(9, 5);
  t.start();
  [[3, 1000], [4, 1600], [-1, 1700], [5, 2000], [4, 2600]].forEach(([b, at]) => t.view(b, at));
  const used = new Array(36).fill(false);
  used[4] = used[5] = used[20] = true;
  assert.deepEqual(t.take(used), { ms: 1000, views: [[0, 4], [400, 5], [1000, 4], [1000, 20]] });
  assert.deepEqual(createTrail().take(used).ms, 0);
});

test('trail: joined only when the directions can be compared, and never half of one', () => {
  const s = { ms: 10, views: [[0, 1]] };
  const first = addTrail({ heading: null, coverage: NO }, H(350), s);
  assert.deepEqual(first, [{ turn: 0, ...s }]);
  assert.deepEqual(addTrail({ heading: H(350), coverage: FULL, trail: first }, H(10), s), [{ turn: 0, ...s }, { turn: 20, ...s }]);
  assert.deepEqual(addTrail({ heading: H(350, 'old'), coverage: FULL, trail: first }, H(10), s), [{ turn: 0, ...s }]);
  assert.equal(addTrail({ heading: H(350), coverage: FULL }, H(10), s), undefined);
});

test('replay: none for scans from before trails were kept, or when one spot has none', () => {
  const trail = [{ turn: 0, ms: 5500, views: ROUND }];
  assert.equal(replayOf(record([scan('a', 1, [visit('middle')])]), 'r'), null);
  assert.equal(replayOf(record([scan('a', 1, [visit('middle', { trail }), visit('bed')])]), 'r'), null);
  assert.equal(replayOf(record([]), 'r'), null);
  assert.equal(replayOf(record([scan('a', 1, [visit('middle', { trail: [{ turn: 0, ms: 300, views: [[0, 1], [300, 2]] }] })])]), 'r'), null, 'nothing to play');
  assert.ok(replayOf(record([scan('a', 1, [visit('middle', { trail }), visit('bed', { state: 'skipped', coverage: NO })])]), 'r'));
});

test('replay: spot after spot, finds when they were turned past, and only one way to stand', () => {
  const spots = [visit('middle', { trail: [{ turn: 0, ms: 5500, views: ROUND }] }), visit('bed', { trail: [{ turn: 0, ms: 5500, views: ROUND }] })];
  const rec = record([scan('a', 1, spots)], [['a', 'middle', 100 + 95], ['a', 'bed', 100 + 5]], { pictureId: 'roompic.a', pictureFrom: { scanId: 'a', spotKey: 'middle', heading: H(130) } });
  const r = replayOf(rec, 'r');
  assert.equal(r.ms, 11_000);
  assert.equal(r.levels.length, 64);
  assert.deepEqual(r.finds.map((f) => [f.id, f.spot, f.at]), [['f0', 'middle', 1500 / 11_000], ['f1', 'bed', 0.5]]);
  assert.deepEqual([stepAt(r, 0), stepAt(r, 0.049), stepAt(r, 1)], [0, 1, 23]);
  const early = frameOf(r, stepAt(r, 0.05));
  assert.deepEqual([early.spot, early.facing, early.finds.size], ['middle', 35, 0]);
  assert.deepEqual([...frameOf(r, 3).finds], ['f0']);
  assert.deepEqual([...frameOf(r, 23).finds], ['f1'], 'a direction means something from its own spot only');

  const stage = stageOf(rec, 'r');
  const a = replayStage(stage, 'a', frameOf(r, 3));
  assert.deepEqual([a.stage.pictureId, a.stage.markers.map((m) => m.id), a.yaw], ['roompic.a', ['f0'], 65], '95 of the spot is 65 of the picture');
  const b = replayStage(stage, 'a', frameOf(r, 12));
  assert.deepEqual([b.yaw, b.stage.map.map((m) => m.key), b.stage.markers], [null, ['bed'], []], 'the picture was not made from there');
  assert.equal(replayStage(stage, 'other', frameOf(r, 3)).yaw, null);

  // "Remove animations": one press, one spot
  assert.deepEqual(stopsOf(r), [0.5, 1]);
  assert.deepEqual([nextStop(r, 1), nextStop(r, 0.5), nextStop(r, 0.2)], [0.5, 1, 0.5]);
  assert.deepEqual([playMs(r), playMs({ ms: 60_000 }), playMs({ ms: 600_000 })], [4500, 6000, 12_000]);
  assert.deepEqual([lengthText(42_300), lengthText(0), lengthText(125_000)], ['0:42', '0:00', '2:05']);
});

test('player: play, stop, seek, the end, and nothing left running after a reset', () => {
  const time = fakeTime(0);
  let ended = 0;
  let told = 0;
  const p = createPlayer({ ms: 1000, now: time.now, after: time.after, ended: () => { ended++; } });
  p.subscribe(() => { told++; });
  p.reset();
  assert.equal(told, 0, 'nothing changed');
  p.toggle(); // from the start, because it was at the end
  time.pass(400);
  assert.deepEqual([p.playing(), p.position()], [true, 0.4]);
  p.toggle();
  time.pass(5000);
  assert.deepEqual([p.playing(), p.position(), ended], [false, 0.4, 0]);
  p.toggle();
  time.pass(600);
  assert.deepEqual([p.playing(), p.position(), ended], [false, 1, 1]);
  p.toggle();
  p.seek(0.25);
  assert.deepEqual([p.playing(), p.position()], [false, 0.25]);
  p.toggle();
  p.reset();
  time.pass(5000);
  assert.deepEqual([p.playing(), p.position(), ended], [false, 1, 1]);
});

// ---- not seen yet ----

test('gaps: a skipped spot and one left halfway; never one that is done, not reached, or that nothing is known of', () => {
  const some = (from, to) => NO.map((_, i) => (i >= from && i < to ? 1 : 0));
  const of = (spots, o, room) => gapsOf(record([scan('a', 1, spots, o)], [], room), 'r').map((g) => [g.spot, g.kind, g.degrees, g.rel]);
  assert.deepEqual(of([visit('middle'), visit('bed', { state: 'skipped', coverage: NO }), visit('desk')]), [['bed', 'skipped', 120, null]]);
  assert.deepEqual(of([visit('middle', { coverage: some(0, 71) })]), [], 'one slice is no gap');
  assert.deepEqual(of([visit('middle', { state: 'todo', coverage: some(0, 54) }), visit('bed', { state: 'todo', coverage: NO })], { state: 'paused' }), [['middle', 'part', 90, -45]]);
  assert.deepEqual(of([visit('middle', { state: 'todo', coverage: NO })], { state: 'paused' }), [], '"Carry on" does that');
  assert.deepEqual(of([visit('middle', { state: 'todo', coverage: some(0, 9) })], { state: 'running' }), []);
  const skipped = (k) => visit(k, { state: 'skipped', coverage: NO });
  assert.equal(of([visit('middle'), skipped('bed'), skipped('desk'), skipped('corner')]).length, 3);
  assert.deepEqual(of([visit('middle'), skipped('bed')], {}, { kind: 'bathroom' }), [], 'another kind of room has other spots');
  assert.deepEqual([isGapId('gap:bed'), isGapId('f0'), isGapId(null)], [true, false, false]);
  assert.deepEqual([canFinish({ scannedAt: 0 }, FINISH_WITHIN_MS - 1), canFinish({ scannedAt: 0 }, FINISH_WITHIN_MS)], [true, false]);
});

test('gaps: a place that was asked for keeps its direction and its reason, in every kind of room', () => {
  const asked = (why, rel = 90) => ({ why, rel, metres: 1.5 });
  const of = (spots, room) => gapsOf(record([scan('a', 1, spots)], [], room), 'r').map((g) => [g.name, g.kind, g.degrees, g.rel, g.from]);
  const skipped = visit('place2', { state: 'skipped', coverage: NO, asked: asked('hidden') });
  assert.deepEqual(of([visit('middle'), skipped], { kind: 'bathroom' }), [['Behind something', 'skipped', 120, 90, 'middle']]);
  assert.deepEqual(of([visit('middle'), { ...skipped, asked: asked('own', null) }]), [['Another place', 'skipped', 360, null, 'middle']]);
  const half = visit('place2', { state: 'todo', coverage: NO.map((_, i) => (i < 12 ? 1 : 0)), asked: asked('far') });
  assert.deepEqual(of([visit('middle'), half]), [['Further away', 'part', 60, -30, 'place2']]);
  // Every kind of gap opens the camera at its own place, also a scan of the time before
  assert.deepEqual(of([visit('middle'), visit('bed', { state: 'skipped', coverage: NO })]), [['Beside the bed', 'skipped', 120, null, 'bed']]);
});

test('two scans: the second place of one is not the second place of the other', () => {
  const two = visit('place2', { asked: { why: 'hidden', rel: 90, metres: 1 } });
  const weak = visit('middle', { torchWeak: true });
  assert.deepEqual(compareScans(record([scan('b', 100, [weak, two]), scan('a', 1, [weak, two])]), 'r'), { matched: false });
});

test('gaps: marked where the direction is known, and not counted as finds', () => {
  const cover = NO.map((_, i) => (i < 54 ? 1 : 0));
  const rec = record([scan('a', 1, [visit('middle', { state: 'todo', coverage: cover })], { state: 'paused' })], [['a', 'middle', 110]],
    { pictureId: 'roompic.a', pictureFrom: { scanId: 'a', spotKey: 'middle', heading: H(130) } });
  const s = stageOf(rec, 'r');
  assert.deepEqual(s.markers.map((m) => [m.id, m.state, m.rel]), [['f0', 'unsure', -20], ['gap:middle', 'unseen', -75]]);
  assert.equal(s.elsewhere, 0);
  assert.deepEqual(s.map[0].finds.map((m) => [m.id, m.rel]), [['f0', 10], ['gap:middle', -45]]);
});

test('two panes from 600 dp, more with large text, and the left one never wider than the design', () => {
  assert.deepEqual([paneWidths(599), paneWidths(600), paneWidths(802), paneWidths(1200)], [null, { list: 288 }, { list: 385 }, { list: 393 }]);
  assert.deepEqual([paneWidths(802, 2), paneWidths(1000, 2)?.list, paneWidths(640, 1.3)?.list], [null, 393, 307]);
});

// ---- wide windows, and what the app must not promise ----

test('places stay beside places and rooms only; the camera has the whole window', () => {
  for (const p of ['/r3/home', '/r3/places', '/r3/place/x1', '/r3/room/x1/x2', '/r3/places/']) assert.equal(hasPlacesBeside(p), true, p);
  for (const p of ['/r3/camera', '/r3/guide', '/r3/photos/x1', '/r3/report', '/r3/intro', '/r3/message', '/r3/practice', '/']) assert.equal(hasPlacesBeside(p), false, p);
});

test('nowhere does the app promise to blur people or to notice someone walking in: nothing in it can', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const files = (dir) => readdirSync(dir).flatMap((n) => (statSync(dir + n).isDirectory() ? files(`${dir}${n}/`) : /\.tsx?$/.test(n) ? [dir + n] : []));
  for (const f of files(root)) {
    // what is shown or said, without the comments
    const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /blur (them|people|faces|anyone)|(people|faces) (are |will be |get )?blurred|(someone|somebody) walk(s|ed) in/i, f);
  }
});
