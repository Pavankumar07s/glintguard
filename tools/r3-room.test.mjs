// The room picture from inside (docs/ROOMVIEW.md, part C): where it looks first, the strip, the zoom steps, the words, the heights
// of the panels, and a mark's place on a sharp picture. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { INSIDE, REWORDED } from '../src/r3/data/copy.ts';
import { createDb } from '../src/r3/data/db.ts';
import { glintsOfSweep } from '../src/r3/data/glints.ts';
import { parseRecord } from '../src/r3/data/records.ts';
import { planRestore } from '../src/r3/data/restore.ts';
import { lowOf, nextStop, panelStops } from '../src/r3/parts/panelHeights.ts';
import * as L from '../src/r3/shell/roomLook.ts';
import { stageOf } from '../src/r3/shell/stage.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const near = (a, b, tol = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b}`);
const source = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const mark = (id, state, rel, elevation = 0) => ({ id, name: id, state, rel, elevation });
const MARKS = [mark('u1', 'unsure', 100), mark('l1', 'likely', 30, 12), mark('u2', 'unsure', -150), mark('f', 'fine', 5), mark('g', 'unseen', -60), mark('l2', 'confirmed', -20)];
const LOOK = { rel: 0, elevation: 0, across: 60, zoom: 1, maxZoom: 2.4, dark: 0, moving: false, motion: 'off', roll: 0, byHand: false };

// ---- the marks ----

test('the arrows: likely, then not sure, then not seen, left to right within each; what looks fine is left out', () => {
  const order = L.markOrder(MARKS);
  assert.deepEqual(order.map((m) => m.id), ['l2', 'l1', 'u2', 'u1', 'g']);
  assert.equal(MARKS[0].id, 'u1', 'the list itself stays as it was');
  assert.deepEqual([L.nextMark(order, null, 1).id, L.nextMark(order, null, -1).id], ['l2', 'g']);
  assert.deepEqual([L.nextMark(order, 'l1', 1).id, L.nextMark(order, 'g', 1).id, L.nextMark(order, 'l2', -1).id], ['u2', 'l2', 'g']);
  assert.equal(L.nextMark(order, 'f', 1).id, 'l2', 'chosen in the list, but not one of these');
  assert.equal(L.nextMark(order.slice(0, 1), 'l2', 1).id, 'l2', 'the only one: it is centred again');
  assert.equal(L.nextMark([], null, 1), null);
});

test('the first look: the strongest find; a part nobody saw or a fine one is none; else where the scan started', () => {
  assert.deepEqual(L.firstLook(MARKS), { rel: 30, elevation: 12 });
  assert.deepEqual(L.firstLook([MARKS[3], MARKS[0], MARKS[2]]), { rel: 100, elevation: 0 }, 'the first of them, as in the result');
  assert.deepEqual(L.firstLook([MARKS[3], MARKS[4]]), { rel: 0, elevation: 0 });
  assert.deepEqual(L.firstLook([]), { rel: 0, elevation: 0 });
});

test('facing: the nearest mark, if it is near the middle, also across the back', () => {
  assert.equal(L.facing(MARKS, { rel: 28, across: 60 }).id, 'l1');
  assert.equal(L.facing(MARKS, { rel: 60, across: 60 }), null);
  assert.equal(L.facing([mark('b', 'unsure', -178)], { rel: 176, across: 60 }).id, 'b');
  assert.equal(L.facing([], { rel: 0, across: 60 }), null);
});

test('a tick when a mark passes the middle: both ways, across the back, not for a jump, not for a trembling hand', () => {
  assert.equal(L.passed(MARKS, 28, 31).id, 'l1');
  assert.equal(L.passed(MARKS, 31, 28).id, 'l1');
  assert.equal(L.passed(MARKS, 31, 33), null);
  assert.equal(L.passed([mark('b', 'unsure', 180)], 178, -178).id, 'b');
  assert.equal(L.passed(MARKS, -100, 60), null, 'a cut');
  const tick = L.createTicker();
  assert.equal(tick(MARKS, 29), false, 'the first look is no movement');
  assert.deepEqual([31, 29.5, 30.5, 29].map((r) => tick(MARKS, r)), [true, false, false, false]);
  assert.deepEqual([25, 31].map((r) => tick(MARKS, r)), [false, true], 'it was left, and came back');
});

// ---- the strip ----

test('the line: the start in the middle, the back at both ends', () => {
  assert.deepEqual([0, -90, 90].map(L.linePos), [0.5, 0.25, 0.75]);
  near(L.linePos(180), 0);
  near(L.linePos(-180), 0);
  for (let rel = -179; rel < 180; rel += 7) near(L.relAt(L.linePos(rel)), rel, 1e-9);
  near(L.relAt(1.25), -90, 1e-9, 'dragged over the end');
  near(L.relAt(-0.25), 90, 1e-9);
});

test('the window is as wide as the view, and comes in on the other side', () => {
  const whole = L.windowOn(0, 36);
  assert.equal(whole.left.length, 1);
  near(whole.width, 0.1);
  near(whole.left[0], 0.45);
  for (const rel of [175, -175, 180]) {
    const { width, left } = L.windowOn(rel, 36);
    assert.equal(left.length, 2, `${rel}`);
    // what is inside the line adds up to the whole window
    near(left.reduce((n, x) => n + Math.max(0, Math.min(1, x + width) - Math.max(0, x)), 0), width);
  }
  near(L.windowOn(0, 3, 0.05).width, 0.05, 1e-9, 'never too thin to take hold of');
  assert.equal(L.windowOn(0, 900).width, 1);
});

test('the green parts of the line are where the phone was turned past', () => {
  const c = new Array(72).fill(0);
  for (let i = 0; i < 6; i++) c[i] = 1; // 0 to 30 degrees
  c[71] = 1; // -5 to 0
  c[36] = 1; // 180 to 185: the left end
  const runs = L.greenRuns(c);
  assert.equal(runs.length, 2);
  near(runs[0].from, 0);
  near(runs[0].to, 5 / 360);
  near(runs[1].from, L.linePos(-5));
  near(runs[1].to, L.linePos(30));
  assert.deepEqual(L.greenRuns(new Array(72).fill(1)).map((r) => [r.from, Math.round(r.to * 1e6) / 1e6]), [[0, 1]]);
  assert.deepEqual([L.greenRuns([]), L.greenRuns(new Array(72).fill(0))], [[], []]);
});

// ---- zoom, and what fits ----

test('zoom steps: 1, 2, and the limit from 3 on', () => {
  assert.deepEqual([2, 2.4, 2.99, 3, 3.27, 4].map(L.zoomSteps), [[1, 2], [1, 2], [1, 2], [1, 2, 3], [1, 2, 3.2], [1, 2, 4]]);
  assert.equal(L.atLimit({ zoom: 2.38, maxZoom: 2.4 }), true);
  assert.equal(L.atLimit({ zoom: 2, maxZoom: 2.4 }), false);
  assert.equal(L.atLimit({ zoom: 1, maxZoom: 1 }), false);
});

test('less room: first the controls go, then the note, then the picture', () => {
  assert.deepEqual([700, 300, 299, 170, 40].map((f) => Object.values(L.roomFor(f))), [
    [true, true, true], [true, true, true], [false, true, true], [false, false, true], [false, false, false],
  ]);
  assert.equal(L.LOW_HEIGHT, 114);
});

test('the heights of the panels, at text scale 1, 1.3 and 2', () => {
  const at = (heights, content, scale, more = {}) => panelStops(heights, { content, tallest: 792, scale, pad: 22, ...more }).map((x) => Math.round(x * 10) / 10);
  for (const s of [1, 1.3, 2]) {
    assert.deepEqual(at('room', 760, s), [88, 306, 760].map((x, i) => (i < 2 ? x * s : x)), `room ${s}`);
    assert.equal(at('tiles', 792, s)[0], 188 * s);
    assert.ok(at('tiles', 792, s).every((h, i, a) => i === 0 || h >= a[i - 1]), 'never down');
    assert.equal(lowOf('tiles', s), 188 * s);
  }
  assert.deepEqual(at('tiles', 700, 1), [188, 408, 700]);
  assert.deepEqual(at('tiles', 900, 2), [376, 792, 792], 'never over the window');
  assert.deepEqual(at('tiles', 300, 1), [188, 300, 300]);
  assert.deepEqual(at('tiles', 210, 1), [188], 'the low one leaves only empty space out');
  assert.deepEqual(at('room', 110, 1), [88]);
  assert.deepEqual(at('tiles', 100, 1), [100], 'shorter than its low height');
  assert.deepEqual(at('tiles', 700, 1, { first: 214 }), [214, 408, 700], 'a long title: the tiles are still whole');
  assert.deepEqual(at('fit', 300, 2), [300]);
});

test('a panel with only its title low: no taller than that, and never blank space or half a photo', () => {
  assert.deepEqual(panelStops('tiles', { content: 700, tallest: 792, scale: 1, first: 74, short: true }), [74, 408, 700]);
  assert.deepEqual(panelStops('tiles', { content: 700, tallest: 792, scale: 1, first: 74 }), [188, 408, 700]);
  assert.deepEqual(panelStops('tiles', { content: 700, tallest: 792, scale: 1 }), [188, 408, 700], 'before the first layout');
  assert.match(source('r3/panels/find/FindPanel.tsx'), /<PanelLow short>\{title\}<\/PanelLow>/);
});

test('a tap on the bar goes to the next height that is another one, and from tall to low', () => {
  assert.deepEqual([0, 1, 2].map((i) => nextStop([188, 408, 700], i, 1, true)), [1, 2, 0]);
  assert.deepEqual([0, 1, 2].map((i) => nextStop([188, 300, 300], i, 1, true)), [1, 0, 0]);
  assert.deepEqual([0, 1, 2].map((i) => nextStop([188, 408, 700], i, 1)), [1, 2, null], 'TalkBack: it ends there');
  assert.deepEqual([0, 1, 2].map((i) => nextStop([188, 300, 300], i, -1)), [null, 0, 0]);
  assert.equal(nextStop([188], 2, 1, true), null);
});

// ---- looking around ----

test('the buttons turn in quarters, and late', () => {
  assert.deepEqual([[10, 0], [55, 0], [70, 0], [40, 90], [20, 90], [-80, 0], [175, 90], [-175, 90]].map(([r, was]) => L.quarter(r, was)), [0, 0, 90, 90, 0, -90, 180, 180]);
});

test('a mark is out of view beyond the edge, by the long side when the phone lies on its side', () => {
  const m = mark('a', 'unsure', 50);
  assert.equal(L.outOfView(m, { rel: 0, across: 60 }, 2.2, false), 50);
  assert.equal(L.outOfView(m, { rel: 25, across: 60 }, 2.2, false), null);
  assert.equal(L.outOfView(m, { rel: 0, across: 60 }, 2.2, true), null, 'about 52 degrees to each side');
  assert.equal(L.outOfView(mark('b', 'unsure', -170), { rel: 170, across: 60 }, 2.2, false), null, 'across the back');
  assert.equal(L.outOfView(mark('b', 'unsure', -120), { rel: 170, across: 60 }, 2.2, false), 70);
});

test('a tap means the nearest mark, if it is under the finger', () => {
  const marks = [{ id: 'a', x: 100, y: 100, half: 26.5 }, { id: 'b', x: 130, y: 100, half: 24 }];
  assert.equal(L.markAt(marks, 112, 100), 'a');
  assert.equal(L.markAt(marks, 118, 100), 'b');
  assert.equal(L.markAt(marks, 100, 130), null);
  assert.equal(L.markAt(marks, 145, 119), null, 'a corner of the square is not under the finger');
  assert.equal(L.markAt([], 0, 0), null);
});

test('from above the height of the look is the one inside, so what is sent back changes nothing', () => {
  const kt = readFileSync(new URL('../modules/glint/android/src/main/java/expo/modules/glint/RoomGlView.kt', import.meta.url), 'utf8');
  assert.match(kt, /"elevation" to round1\(tiltNow\(\)\)/);
  assert.match(source('r3/shell/RoomStage.tsx'), /elevation: to\.elevation \?\? look\.get\(\)\?\.elevation \?\? 0/);
});

test('how the view stands: every change is told, and the dark words don’t flicker', () => {
  const s = L.createLook();
  let n = 0;
  const stop = s.subscribe(() => n++);
  assert.deepEqual([s.get(), s.dark()], [null, false]);
  const dark = [0.45, 0.51, 0.45, 0.39, 0.45].map((x) => { s.put({ ...LOOK, dark: x }); return s.dark(); });
  assert.deepEqual(dark, [false, true, true, false, false]);
  assert.equal(n, 5);
  stop();
  s.put(LOOK);
  assert.deepEqual([n, s.get()], [5, LOOK]);
});

// ---- words ----

test('directions in words, and the picture as one sentence', () => {
  assert.deepEqual([0, 25, -60, 60, 180, -140, 350].map(L.directionWords), ['ahead', 'ahead', 'to the left', 'to the right', 'behind you', 'behind you', 'ahead']);
  const g = [{ ...mark('a', 'unsure', 2), name: 'Glint 1' }, mark('b', 'fine', 90), mark('c', 'unseen', 180)];
  assert.equal(L.pictureWords('inside', g, LOOK), 'Picture of the room, from where you stood. Facing Glint 1, not sure. 3 marks.');
  assert.equal(L.pictureWords('inside', g.slice(0, 1), { ...LOOK, rel: 90 }), 'Picture of the room, from where you stood. 1 mark.');
  assert.equal(L.pictureWords('inside', [], null), 'Picture of the room, from where you stood.');
  assert.equal(L.pictureWords('above', g, LOOK), 'Picture of the room. 3 marks.');
  assert.equal(L.markWords(g[2]), 'c, not seen yet');
  // what the person decided is said, not what the scan saw
  assert.equal(L.markWords({ name: 'Webcam', state: 'fine', said: 'Yours' }), 'Webcam, yours');
  assert.equal(L.markWords({ name: 'Clock', state: 'fine' }), 'Clock, no lens seen');
});

test('one line of words at a time, the most pressing one', () => {
  const s = { mode: 'inside', sharp: 'full', dark: false, limit: false, swipe: false, old: false };
  const line = (o) => L.lineOf({ ...s, ...o });
  assert.equal(line({}), null);
  assert.equal(line({ swipe: true }), 'swipe');
  assert.equal(line({ swipe: true, sharp: 'failed' }), 'failed');
  assert.equal(line({ limit: true, sharp: 'failed' }), 'limit');
  assert.equal(line({ limit: true, dark: true }), 'dark');
  assert.equal(line({ limit: true, dark: true, swipe: true, mode: 'above' }), null, 'these are about standing inside');
  assert.equal(line({ sharp: 'failed', mode: 'above' }), 'failed');
  assert.equal(line({ sharp: 'none', dark: true, limit: true }), null);
  assert.equal(line({ sharp: 'none', old: true }), 'old');
  assert.equal(line({ sharp: 'preview', old: true }), null);
  // the floor: what is on the screen now comes first, and from above only that it still comes
  assert.equal(line({ floor: 'floorComing', swipe: true }), 'floorComing');
  assert.equal(line({ floor: 'floorComing', dark: true }), 'dark');
  assert.equal(line({ floor: 'floorComing', sharp: 'none' }), null, 'from above only, so there is nothing to look down on');
  assert.deepEqual(['floorComing', 'floorWaits', 'floorUnfit', 'floorFailed', null].map((floor) => line({ floor, mode: 'above' })), ['floorComing', 'floorWaits', null, null, null]);
});

test('why there is no floor to look down on: said while it comes or waits and when it failed, gone when it is there', () => {
  const of = (work, id = 'a') => L.floorLine(id, { ...L.NO_WORK, ...work });
  const news = (state, inside, more = {}) => of({ floor: { id: 'a', state, ...(inside ? { inside } : {}) }, ...more });
  assert.equal(of({}), null, 'nobody turned for it');
  assert.equal(of({ floor: { id: 'b', state: 'coming' }, pending: ['b'] }), null, 'another room');
  assert.equal(of({ floor: { id: 'a', state: 'coming' }, pending: ['a'] }, null), null, 'a room without a picture');
  assert.deepEqual([news('coming', 'coming'), news('ready', 'coming'), news('coming')], ['floorComing', 'floorComing', 'floorComing']);
  assert.equal(news('coming', 'coming', { later: 'a' }), 'floorWaits', 'its distances first, and they wait until the phone has cooled');
  assert.deepEqual([news('ready', 'ready'), news('unfit', 'ready'), news('ready')], [null, null, null], 'it is there');
  assert.equal(news('ready', 'ready', { pending: ['a'] }), null, 'its photos are only not thrown away yet');
  // kept photos: also after a new start of the app, and after a try that was stopped
  assert.deepEqual([of({ pending: ['b', 'a'] }), news('failed', 'failed', { pending: ['a'] })], ['floorWaits', 'floorWaits']);
  assert.deepEqual([news('ready', 'failed'), news('failed', 'failed'), news('failed'), news('unfit', 'failed'), news('unfit')],
    ['floorFailed', 'floorFailed', 'floorFailed', 'floorUnfit', 'floorUnfit'], 'and only the check may say that the photos don’t fit');
  for (const line of ['floorComing', 'floorWaits', 'floorUnfit', 'floorFailed']) assert.ok(INSIDE[line].length < 75, line);
});

test('how much of the floor is made: whole percent, said by a line that asks for it itself', () => {
  assert.deepEqual([undefined, null, 0, NaN, '0.5'].map(L.floorPercent), [null, null, null, null, null], 'not begun, or an older native part: the words without a number');
  assert.deepEqual([0.001, 0.1414, 0.29, 0.5326, 0.98, 1].map(L.floorPercent), [1, 14, 28, 53, 98, 99], 'and never 100, for then the floor is there');
  for (const p of [1, 53, 99]) assert.ok(INSIDE.floorShare(p).length < 75 && INSIDE.floorShare(p).includes(`${p}%`));
  const words = source('r3/shell/FloorWords.tsx');
  assert.match(words, /const ASK_MS = 1000;/);
  assert.match(words, /Glint\.depthStatus\(\)\.floorShare/);
  assert.match(words, /accessibilityLiveRegion="polite" accessibilityLabel=\{INSIDE\.floorComing\}/, 'TalkBack says it once, not every second');
  const stage = source('r3/shell/RoomStage.tsx');
  assert.match(stage, /line === 'floorComing' \? <ComingWords \/> :/);
  for (const f of ['r3/shell/RoomStage.tsx', 'r3/screens/RoomScreen.tsx', 'r3/shell/LookAround.tsx']) assert.doesNotMatch(source(f), /floorShare/, `${f} is not drawn again for the number`);
  const kt = (f) => readFileSync(new URL(`../modules/glint/android/src/main/java/expo/modules/glint/${f}.kt`, import.meta.url), 'utf8');
  assert.match(kt('DepthModel'), /"floorShare" to RoomFloor\.share/);
  // every step has its share, and they only grow
  const takes = [...kt('SphereRun').match(/val TAKES = listOf\(([^\n]+)\)/)[1].matchAll(/"(\w+)" to (\d+)/g)].map((m) => m[1]);
  for (const [, step] of kt('SphereRun').matchAll(/share\("(\w+)"\)/g)) assert.ok(takes.includes(step), step);
});

test('news that change nothing for a screen are the same news', () => {
  const work = () => ({ later: null, floor: { id: 'a', state: 'ready', inside: 'coming' }, pending: ['a', 'b'] });
  assert.ok(L.sameWork(work(), work()));
  assert.ok(L.sameWork(L.NO_WORK, { ...L.NO_WORK, pending: [] }));
  for (const o of [{ later: 'a' }, { floor: null }, { floor: { ...work().floor, id: 'b' } }, { floor: { ...work().floor, state: 'coming' } }, { floor: { ...work().floor, inside: 'ready' } }, { pending: ['a'] }]) {
    assert.ok(!L.sameWork(work(), { ...work(), ...o }) && !L.sameWork({ ...work(), ...o }, work()), JSON.stringify(o));
  }
});

test('turning the room draws only what moves: the page, the panel and the controls are not made again', () => {
  const stage = source('r3/shell/RoomStage.tsx');
  assert.match(stage, /pictureWords\(mode, stage\.markers, reader \? look\.get\(\) : null\)/);
  const project = stage.slice(stage.indexOf('const project = ('), stage.indexOf('// Turned so that the chosen find'));
  assert.match(project, /places\.see\(seen\);/);
  assert.doesNotMatch(project, /\bset[A-Z]\w*\(/, 'no state of the room itself: this comes 30 times a second');
  assert.match(stage, /const inView = useSyncExternalStore\(places\.subscribe, \(\) => places\.isSeen\(marker\.id\)\);/);
});

test('hints: once, three times, once for each room; a phone that can’t keep them shows none', () => {
  const kept = new Map();
  const make = () => L.createHints({ get: (k) => kept.get(k) ?? null, set: (k, v) => void kept.set(k, v) });
  assert.deepEqual([make().swipe(), make().swipe()], [true, false]);
  assert.deepEqual([1, 2, 3, 4, 5].map(() => make().phone()), [true, true, true, false, false]);
  assert.deepEqual(['a', 'b', 'a', 'b'].map((id) => make().old(id)), [true, true, false, false]);
  for (let i = 0; i < 300; i++) make().old(`r${i}`);
  assert.equal([...kept.values()].at(-1).split(',').length, 200, 'the list doesn’t grow for ever');
  const broken = L.createHints({ get: () => null, set: () => { throw new Error('full'); } });
  assert.deepEqual([broken.swipe(), broken.phone(), broken.old('a')], [false, false, false]);
  assert.deepEqual([null, 'on', 'off'].map((v) => L.sharpOn({ get: () => v })), [true, true, false]);
  assert.equal(L.sharpOn({ get: () => { throw new Error('old build'); } }), true);
});

test('the new words never promise anything, and never say how far or how fine', () => {
  const all = Object.values(INSIDE).flatMap((x) => (typeof x === 'function' ? [x(1), x(2), x('Glint 1, not sure')] : [x]));
  const forbidden = /\b(un)?safe|\bclear\b|\b4K\b|\bVR\b|\b360\b|nothing here|\d ?(m|cm|metres?|meters?|feet|ft)\b|distance/i;
  for (const s of all) assert.doesNotMatch(s, forbidden, s);
  for (const s of Object.values(INSIDE)) if (typeof s === 'string' && s !== 'ahead') assert.ok(s in REWORDED, s);
  assert.equal(INSIDE.dark, 'I didn’t look here.');
  // what the new files show or say, without their comments
  for (const f of ['r3/shell/RoomStrip.tsx', 'r3/shell/ViewSwitch.tsx', 'r3/shell/LookAround.tsx', 'r3/shell/FloorWords.tsx', 'r3/shell/roomLook.ts', 'r3/shell/RoomStage.tsx']) {
    const strings = source(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/^.*\bfrom '.*$/gm, '').match(/'[^'\n]*'|>[^<>{}\n]*[a-z]{3}[^<>{}\n]*</g) ?? [];
    for (const s of strings) assert.doesNotMatch(s, /\bsafe\b|\bclear\b|\b4K\b|\bVR\b|\bnothing here\b/i, `${f}: ${s}`);
  }
});

// ---- a mark's place on a sharp picture ----

const H = (bearing, session = 's:1') => ({ bearing, session });
const spot = (o = {}) => ({
  id: 1, bearing: 140, relBearing: 40, elevation: 5, score: 0.6, band: 'uncertain', windows: 3, lookWindows: 1, features: {}, reasons: [], cropLit: null, cropUnlit: null, ...o,
});
const sweep = (spots) => ({ spots, flaggedCount: 0, uncertainCount: spots.length, views: 30, windows: 10, coveredDeg: 360, coverage: [], startBearing: 100 });

test('a glint keeps its direction and, if it is known, its place on the picture, both from the same 0', () => {
  const [g] = glintsOfSweep(sweep([spot({ picRel: 44, picElevation: 7 })]), H(100));
  assert.deepEqual([g.direction.rel, g.direction.elevation, g.onPicture], [40, 5, { rel: 44, elevation: 7 }]);
  // The second sweep of a spot started 30 degrees further right than the spot
  const [later] = glintsOfSweep(sweep([spot({ picRel: 170, picElevation: 7, relBearing: 168 })]), H(130), H(100));
  assert.deepEqual([later.direction.rel, later.onPicture.rel], [-162, -160]);
  for (const bad of [{}, { picRel: 3 }, { picRel: null, picElevation: null }, { picRel: NaN, picElevation: 0 }]) {
    assert.ok(!('onPicture' in glintsOfSweep(sweep([spot(bad)]), H(100))[0]), JSON.stringify(bad));
  }
  assert.deepEqual(glintsOfSweep(sweep([spot({ picRel: 0, picElevation: 0 })]), H(100))[0].onPicture, { rel: 0, elevation: 0 }, 'straight ahead is known too');
});

function record(observation, pictureFrom = { scanId: 's', spotKey: 'middle', heading: H(130) }) {
  return {
    v: 1, place: { id: 'p', name: 'P' }, rooms: [{ id: 'r', name: 'Bedroom', kind: 'bedroom', order: 0, pictureId: 'roompic.a', pictureFrom }],
    scans: [{ id: 's', roomId: 'r', startedAt: 1, state: 'done', spots: [{ key: 'middle', state: 'done', startedAt: 1, endedAt: 2, coverage: new Array(72).fill(1), heading: H(100) }] }],
    finds: [{ id: 'f', roomId: 'r', label: 'Glint 1', verdict: 'unsure', userVerdict: 'none', firstSeenScanId: 's', at: 1 }],
    observations: [{ id: 'o', findId: 'f', scanId: 's', spotKey: 'middle', at: 1, score: 1, windows: 3, direction: { rel: 40, elevation: 5, heading: H(100) }, ...observation }],
    photos: [], cases: [], reports: [],
  };
}

test('a mark uses its place on the picture there, and its direction on the flat map', () => {
  const st = stageOf(record({ onPicture: { rel: 44, elevation: 7 } }), 'r');
  // 30 degrees less: the picture's sweep started further right than the spot
  assert.deepEqual([st.markers[0].rel, st.markers[0].elevation, st.markers[0].seen], [14, 7, { rel: 10, elevation: 5 }]);
  assert.deepEqual([st.map[0].finds[0].rel, st.map[0].finds[0].elevation, st.map[0].finds[0].seen], [40, 5, undefined]);
  const old = stageOf(record({}), 'r');
  assert.deepEqual([old.markers[0].rel, old.markers[0].elevation, 'seen' in old.markers[0]], [10, 5, false], 'records from before');
  assert.deepEqual(stageOf(record({ onPicture: { rel: 44, elevation: 7 }, direction: { rel: 40, elevation: 5, heading: H(100, 'old:1') } }), 'r').markers, [], 'the direction is over, so its place is too');
});

// ---- the store and backups ----

let serial = 0;
async function opened(memory = new Memory()) {
  const time = fakeTime();
  const db = createDb(memory, { now: time.now, after: time.after, zone: () => ({ name: '', offsetMin: 0 }), newId: () => `x${++serial}` });
  await db.open();
  await db.flush();
  return { db, memory };
}

test('the store keeps the place on the picture; one entry per picture survives the clean-up and a restore', async () => {
  const { db, memory } = await opened();
  const { placeId, roomIds: [roomId] } = db.createPlace({ type: 'house', name: 'Mine', rooms: [{ kind: 'bedroom' }] });
  const glints = glintsOfSweep(sweep([spot({ picRel: 44, picElevation: 7 }), spot({ id: 2, relBearing: -90 })]), H(100));
  assert.ok(db.addFinds(placeId, roomId, { scanId: 's', spotKey: 'middle' }, glints));
  memory.entries.set('roompic.a', 'GRM2'); // the native side writes it: one entry with the sharp picture and the discs
  memory.entries.set('roompic.stray', 'GRM2');
  await db.linkRoomPicture(placeId, roomId, 'roompic.a', { scanId: 's', spotKey: 'middle', heading: H(100) });
  await db.flush();

  const again = await opened(new Memory(memory));
  assert.equal(await again.db.removeStrayRoomPictures(), 1);
  assert.deepEqual([...again.memory.entries.keys()].filter((n) => n.startsWith('roompic.')), ['roompic.a']);
  await again.db.load(placeId);
  assert.deepEqual(again.db.getPlace(placeId).rec.observations.map((o) => o.onPicture), [{ rel: 44, elevation: 7 }, undefined]);

  const file = { entries: [...again.memory.entries.keys()], images: [], read: async (n) => again.memory.entries.get(n) ?? null };
  const plan = await planRestore(file, { places: [], read: async () => null });
  assert.equal(plan.places, 1);
  assert.ok(!plan.skip.includes('roompic.a') && !plan.skip.includes(`place-${placeId}`));
});

test('records and backups from before the field are read as they are, and stay the same schema', async () => {
  for (const rec of [record({}), record({ onPicture: { rel: 1, elevation: 2 } })]) assert.deepEqual(parseRecord(JSON.stringify(rec), 'p'), rec);
  const file = { entries: ['place-p', 'roompic.a'], images: [], read: async () => JSON.stringify(record({})) };
  const plan = await planRestore(file, { places: [], read: async () => null });
  assert.deepEqual([plan.places, plan.unreadable, plan.skip], [1, 0, []]);
});

test('how far a mark is: about, never as if measured, and only with its place on the picture', () => {
  assert.deepEqual([0.4, 0.8, 1.3, 1.8, 2.2, 2.6, 3.4, 7.6].map(L.farWords), [
    'Less than 1 m', 'About 1 m', 'About 1.5 m', 'About 2 m', 'About 2 m', 'About 3 m', 'About 3 m', 'About 8 m',
  ].map((x) => `${x} from where you stood`));
  assert.equal(stageOf(record({ onPicture: { rel: 44, elevation: 7, metres: 2.9 } }), 'r').markers[0].metres, 2.9);
  for (const metres of [undefined, null, NaN, 0]) assert.ok(!('metres' in stageOf(record({ onPicture: { rel: 44, elevation: 7, metres } }), 'r').markers[0]), String(metres));
});

test('after a scan the room is seen from inside first; without the photos alone from above, if its shape is known', () => {
  const stage = source('r3/shell/RoomStage.tsx');
  assert.match(stage, /useState<RoomMode>\(\(\) => \(inside\?\.fresh && !sphereOn\(\{ get: \(key\) => Glint\.getPref\(key\) \}\) \? 'above' : 'inside'\)\)/);
  assert.match(stage, /const where = deep \? mode : 'inside';\s+setMode\(where\);\s+begin\(where\);/);
  const kt = readFileSync(new URL('../modules/glint/android/src/main/java/expo/modules/glint/RoomGlView.kt', import.meta.url), 'utf8');
  assert.match(kt, /put\("deep", deep\)/);
});

test('the inside view from the photos: on unless switched off, the same setting on both sides, and with words that promise nothing', () => {
  assert.deepEqual([null, 'on', 'off'].map((v) => L.sphereOn({ get: () => v })), [true, true, false]);
  assert.equal(L.sphereOn({ get: () => { throw new Error('old build'); } }), true);
  const row = source('app/settings.tsx').match(/title="Inside view from the photos" subtitle="([^"]+)"\s+trailing=\{<Switch label="Inside view from the photos" value=\{sphere !== 'off'\} onChange=\{\(v\) => setSphere\(setPref\(SPHERE, v \? 'on' : 'off'\)\)\} \/>\}/);
  assert.ok(row);
  assert.doesNotMatch(row[1], /\b(un)?safe|\bclear\b|\b4K\b|\bVR\b|\b360\b/i);
  const kt = readFileSync(new URL('../modules/glint/android/src/main/java/expo/modules/glint/RoomGlView.kt', import.meta.url), 'utf8');
  assert.match(kt, new RegExp(`getString\\("${L.SPHERE.replace('.', '\\.')}", null\\) != "off"`));
});

test('the real floor: its switch writes the setting, its news reaches the screen, and an open room is not loaded again for it', () => {
  const settings = source('app/settings.tsx');
  assert.match(settings, /label="Floor lap" value=\{floor === 'on'\} onChange=\{\(v\) => setFloor\(setPref\(FLOOR_LAP, v \? 'on' : 'off'\)\)\}/);
  assert.match(source('r3/shell/RoomStage.tsx'), /addListener\('onRoomShape', \(e\) => \{ if \(e\.layout && e\.pictureId === pictureId\) setTries/, 'the open view lays the floor itself: angle, zoom and place stay');
  const room = source('r3/screens/RoomScreen.tsx');
  assert.match(room, /const \{ later, floor, pending \} = Glint\.depthStatus\(\) as Partial<RoomWork>;/);
  assert.match(room, /addListener\('onRoomShape', read\)/);
  assert.match(room, /return sameWork\(was, next\) \? was : next;/);
  assert.match(room, /resultOf\(view, work\)/);
  // over the picture, unless the result says it on the same screen; with only the picture on the screen always
  assert.match(room, /floor: nav\.current\?\.id === 'result' && bare === null \? null : floorLine\(pictureId, work\)/);
  const stage = source('r3/shell/RoomStage.tsx');
  assert.match(stage, /floor && usable && bare === 'tap' \? \(\s+<View pointerEvents="none"[^>]*><FloorWords key=\{floor\} line=\{floor\} \/>/);
  assert.match(stage, /<LookAround [^>]*floor=\{floor\}/);
  assert.match(source('r3/shell/FloorWords.tsx'), /accessibilityLiveRegion="polite"/);
  assert.match(source('r3/update/index.ts'), /s\.floor\?\.state === 'coming' \|\| s\.floor\?\.inside === 'coming'/, 'no new version while it is made');
  assert.match(source('r3/shell/start.ts'), /e\.layout \|\| \(e\.floor === 'ready' && \(e as \{ inside\?: string \}\)\.inside !== 'coming'\)/, 'the small picture once, when all of the floor is there');
  // the same words on both sides
  const kt = readFileSync(new URL('../modules/glint/android/src/main/java/expo/modules/glint/RoomFloor.kt', import.meta.url), 'utf8');
  const types = readFileSync(new URL('../modules/glint/src/Glint.types.ts', import.meta.url), 'utf8');
  const words = [...types.match(/type FloorState = ([^;]+);/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual([...kt.matchAll(/const val (?:COMING|READY|UNFIT|FAILED) = "(\w+)"/g)].map((m) => m[1]), words);
});

test('a place that the scan itself asked for doesn’t count as missing', () => {
  const panels = source('r3/screens/RoomPanels.tsx');
  assert.match(panels, /STATUS\.spots\(done, spots\.length === 1 \|\| spots\.some\(\(v\) => v\.asked\) \? done : spots\.length\)/);
  assert.equal(panels.match(/STATUS\.spots\(/g).length, 1, 'said in one place only');
});

// ---- what stays as it was ----

test('only the room’s own page stands inside: Replay and "Check by hand" stay from above', () => {
  assert.match(source('r3/screens/RoomScreen.tsx'), /inside=\{sharp \?/, 'and only with the switch on');
  assert.doesNotMatch(source('r3/screens/HandScreen.tsx'), /inside=/);
  assert.match(source('r3/shell/RoomStage.tsx'), /const own = !!inside && !replaying;/);
  assert.match(source('app/settings.tsx'), /value=\{sharp !== 'off'\}[\s\S]*value=\{cache === 'on'\}/, 'missing = sharp on, cache off');
});
