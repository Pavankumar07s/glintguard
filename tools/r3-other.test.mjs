// The other ways to look (src/r3/scan/dark, wifi, src/r3/data/checks): the check with a remote, the sweep in the dark, the
// Wi-Fi list, the ticks of "Check by hand", and what a report may say about them. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkLines, HAND_THINGS, handToday } from '../src/r3/data/checks.ts';
import { CLOSE_UP, DARK, FIND, HAND, REPORT, WIFI } from '../src/r3/data/copy.ts';
import { createDb } from '../src/r3/data/db.ts';
import { glintOfGlow } from '../src/r3/data/glints.ts';
import { findView, takeRoom, withoutOld } from '../src/r3/data/records.ts';
import { reportOfFind, reportOfPlace } from '../src/r3/data/report.ts';
import * as V from '../src/r3/data/verdict.ts';
import { actionsOf, explainFind, factsOf, standardText } from '../src/r3/panels/find/about.ts';
import { answerWords, createCloseUp } from '../src/r3/scan/closeUp.ts';
import { angleBetween, createDark, DARK_LIMITS, darkPlan, darkWords, looksForGlow, onPhoto, onStage } from '../src/r3/scan/dark.ts';
import { createTarget } from '../src/r3/scan/target.ts';
import { createWifi, hintsOf, wifiNote, wifiPill } from '../src/r3/scan/wifi.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const tick = () => new Promise((r) => setTimeout(r, 0));
const UTC = { name: 'UTC', offsetMin: 0 };
const mark = (id, o = {}) => ({ id, n: id, x: 0.5, y: 0.5, r: 0.03, strength: 100, tint: 'purple', cluster: 0, misses: 0, ...o });

async function store(o = {}) {
  const time = fakeTime();
  const memory = new Memory();
  let n = 0;
  const db = createDb(memory, { now: time.now, newId: () => `id${++n}`, after: time.after, zone: () => UTC });
  if (o.open !== false) await db.open();
  const target = createTarget(db, { placeId: null, roomId: null, kind: 'bedroom' });
  const rec = () => { const p = db.getPlaces().places[0]; return p ? db.getPlace(p.id).rec : null; };
  return { time, memory, db, target, rec };
}

// ---- which camera ----

test('dark: a camera is used only after it saw a remote, front first, and neither is said openly', () => {
  assert.deepEqual(darkPlan({ irFront: 'unknown', irBack: 'unknown' }), { state: 'try', lens: 'back' });
  assert.deepEqual(darkPlan({ irFront: 'seen', irBack: 'seen' }), { state: 'ready', lens: 'back' });
  assert.deepEqual(darkPlan({ irFront: 'seen', irBack: 'unknown' }), { state: 'try', lens: 'back' }, 'the back camera first, also where the front one was used before');
  assert.deepEqual(darkPlan({ irFront: 'unknown', irBack: 'no' }), { state: 'try', lens: 'front' });
  assert.deepEqual(darkPlan({ irFront: 'seen', irBack: 'no' }), { state: 'ready', lens: 'front' });
  assert.equal(darkPlan({ irFront: 'no', irBack: 'no' }).state, 'none');
});

async function dark(o = {}) {
  const s = await store(o);
  const log = [];
  let facing = o.facing === undefined ? { bearing: 0, elevation: 0 } : o.facing;
  const scan = createDark({
    db: s.db, target: s.target, lens: () => 'front', photo: async (m) => (o.noPhoto ? null : `photo${m.id}`), facing: () => facing,
    buzz: () => log.push('buzz'), fx: (name, about) => log.push(`${name} ${about}`), after: s.time.after, now: s.time.now,
  });
  const look = (marks, times = 1, irMean = 20) => {
    for (let i = 0; i < times; i++) {
      s.time.pass(100);
      scan.onProgress({ ir: marks, irMean, frameW: 960, frameH: 1280 });
    }
  };
  const turn = (bearing, elevation = 0) => { facing = { bearing, elevation }; };
  /** Dark looks while the phone turns evenly from one bearing to the other. */
  const pan = (from, to, times, elevation = 0) => {
    for (let i = 0; i < times; i++) { turn((from + ((to - from) * i) / (times - 1) + 360) % 360, elevation); look([]); }
  };
  return { ...s, scan, log, look, turn, pan, phase: () => scan.get().phase };
}

test('remote: what glowed before is not the remote, and the user has the last word', async () => {
  const d = await dark();
  d.scan.test();
  assert.equal(d.phase(), 'quiet');
  d.look([mark(1, { x: 0.2, y: 0.2 })], 5); // a lamp
  d.time.pass(DARK_LIMITS.quietMs);
  assert.equal(d.phase(), 'press');
  d.look([mark(1, { x: 0.2, y: 0.2 }), mark(7, { x: 0.25, y: 0.2 })], 3); // the lamp, and the lamp under a new number
  assert.equal(d.phase(), 'press');
  d.look([mark(8, { x: 0.7, y: 0.4, misses: 2 })]); // only held, not seen
  assert.equal(d.phase(), 'press');
  d.look([mark(8, { x: 0.7, y: 0.4 })]);
  assert.deepEqual([d.phase(), d.scan.get().mark.id], ['ask', 8]);
  d.scan.notThat();
  d.look([mark(9, { x: 0.7, y: 0.42 })], 3);
  assert.equal(d.phase(), 'press');
  d.time.pass(DARK_LIMITS.pressMs);
  assert.equal(d.phase(), 'unseen');
  d.scan.close();
  assert.equal(d.phase(), 'idle');
  assert.equal(d.rec(), null); // nothing about the room was checked
});

test('remote: found at the first try beside things that shine, and an old light stays old while the phone moves', async () => {
  const d = await dark();
  d.scan.test();
  const lamp = (x, o) => mark(1, { x, y: 0.3, ...o });
  const spark = mark(2, { x: 0.52, y: 0.5, tint: 'white' });
  d.look([lamp(0.3), spark], 5);
  d.time.pass(DARK_LIMITS.quietMs);
  for (let x = 0.3; x < 0.7; x += 0.05) d.look([lamp(x), spark]); // the phone turns: the lamp is far from where it was
  assert.equal(d.phase(), 'press');
  d.look([lamp(0.7, { misses: 3 })]);
  d.look([mark(3, { x: 0.72, y: 0.32 })]); // the lamp, lost and found again
  assert.equal(d.phase(), 'press');
  d.look([mark(4, { x: 0.5, y: 0.5 })]); // the remote, in front of the sparkle
  assert.deepEqual([d.phase(), d.scan.get().mark.id], ['ask', 4]);
  d.look([], 5);
  d.look([mark(6, { x: 0.45, y: 0.5 })]); // the button once more
  assert.deepEqual([d.scan.live.get().map((g) => [g.id, g.there]), d.scan.get().mark.id], [[[6, true]], 6]);
});

test('remote: a new light without a purple edge is asked about only when it stays', async () => {
  const d = await dark();
  d.scan.test();
  d.time.pass(DARK_LIMITS.quietMs);
  d.look([mark(1, { tint: 'white' })], DARK_LIMITS.whiteLooks - 1);
  assert.equal(d.phase(), 'press');
  d.look([mark(1, { tint: 'white' })]);
  assert.equal(d.phase(), 'ask');
});

test('live marks: in the remote check the ring follows the light that is asked about, and stays when the button is let go', async () => {
  const d = await dark();
  d.scan.test();
  d.time.pass(DARK_LIMITS.quietMs);
  d.look([mark(8, { x: 0.7, y: 0.4 })]);
  assert.equal(looksForGlow(d.phase()), true); // the detector goes on while it asks
  d.look([mark(8, { x: 0.5, y: 0.45 }), mark(9, { x: 0.1, y: 0.1 })]);
  assert.deepEqual(d.scan.live.get().map((g) => [g.id, g.x, g.y, g.sure, g.there]), [[8, 0.5, 0.45, 1, true]]);
  d.look([]);
  assert.deepEqual(d.scan.live.get().map((g) => [g.id, g.x, g.there]), [[8, 0.5, false]]);
  d.scan.notThat();
  assert.deepEqual(d.scan.live.get(), []);
});

test('live marks: in the sweep every glow has a ring from the first look, which closes as it gets steady and then stays', async () => {
  const d = await dark();
  let told = 0;
  d.scan.live.subscribe(() => { told++; });
  d.scan.start();
  d.look([], 5);
  assert.equal(told, 0); // nothing there, nothing to draw
  d.look([mark(3, { x: 0.3 })]);
  assert.deepEqual(d.scan.live.get().map((g) => [g.id, g.sure]), [[3, 1 / DARK_LIMITS.steady]]);
  d.look([mark(3, { x: 0.35 })], DARK_LIMITS.steady - 1);
  assert.deepEqual([d.scan.live.get()[0].x, d.scan.live.get()[0].sure, d.scan.get().kept], [0.35, 1, 1]);
  d.look([mark(3, { x: 0.35, misses: 4 }), mark(4, { x: 0.8 })]); // the first is held by the detector, a second begins
  assert.deepEqual(d.scan.live.get().map((g) => [g.id, g.sure, g.there]), [[3, 1, false], [4, 1 / DARK_LIMITS.steady, true]]);
  d.look([]);
  assert.deepEqual([d.scan.live.get(), d.scan.get().kept], [[], 1]);
  d.look([mark(4)]);
  await d.scan.finish();
  assert.deepEqual(d.scan.live.get(), []);
  d.scan.start();
  assert.equal(d.scan.get().kept, 0);
});

test('photo of a glow: the ring is on the glow, also at the edge, where the photo stops', () => {
  const frame = { w: 960, h: 1280 }; // the photo is 480 wide
  assert.deepEqual(onPhoto({ x: 0.5, y: 0.5 }, frame), { x: 0.5, y: 0.5 });
  assert.deepEqual(onPhoto({ x: 0, y: 1 }, frame), { x: 0, y: 1 });
  assert.deepEqual(onPhoto({ x: 0.125, y: 0.5 }, frame), { x: 0.25, y: 0.5 });
});

test('remote: stopped or cut off, no clock goes on', async () => {
  const d = await dark();
  d.scan.test();
  assert.equal(d.scan.back(), true);
  d.time.pass(60_000);
  assert.equal(d.phase(), 'idle');
  d.scan.test();
  d.time.pass(DARK_LIMITS.quietMs);
  d.scan.interrupt();
  d.time.pass(60_000);
  assert.equal(d.phase(), 'idle');
  assert.equal(d.scan.back(), false);
});

// ---- the sweep ----

test('sweep: nothing glowed is an answer with its limits, stored as a check and never as a find', async () => {
  const d = await dark();
  d.scan.start();
  assert.equal(looksForGlow(d.phase()), true);
  d.pan(330, 50, 40); // past north
  await d.scan.finish();
  const { answer } = d.scan.get();
  assert.deepEqual(answer, { kind: 'nothing', why: null, saved: true });
  assert.deepEqual([darkWords(answer).title, darkWords(answer).sub], ['Nothing glowed', 'No glow in what the camera saw.']);
  assert.match(darkWords(answer).text, /covered camera/);
  assert.match(darkWords(answer).text, /no phone can see/);
  const [c] = d.rec().checks;
  assert.deepEqual([c.kind, c.glowed, c.camera, c.roomId, d.rec().finds.length], ['dark', false, 'front', d.rec().rooms[0].id, 0]);
  assert.deepEqual(d.log, ['done other']); // no buzz
  // The room itself still counts as not scanned
  assert.equal(V.roomStatus(d.rec(), d.rec().rooms[0].id).tone, 'grey');
});

test('sweep: too bright, too short or cut off is not "Nothing glowed", and leaves nothing behind', async () => {
  for (const [why, run] of [
    ['bright', (d) => { d.look([], 40, 160); return d.scan.finish(); }],
    ['short', (d) => { d.look([], 10); return d.scan.finish(); }],
    ['short', (d) => d.scan.finish()],
    ['stopped', (d) => { d.look([], 60); return d.scan.interrupt(); }],
  ]) {
    const d = await dark();
    d.scan.start();
    await run(d);
    const { answer } = d.scan.get();
    assert.deepEqual([answer.kind, answer.why, d.rec()], ['unknown', why, null]);
    assert.notEqual(darkWords(answer).title, DARK.nothing.title);
  }
});

test('sweep: a phone that lay down or was held still has not looked at the room', async () => {
  for (const [name, run] of [
    ['still', (d) => d.look([], 60)],
    ['a shaking hand', (d) => { for (let i = 0; i < 10; i++) d.pan(0, 12, 6); }],
    ['face down on the bed', (d) => { for (let e = 0; e <= 85; e += 17) { d.turn(20, e); d.look([]); } d.look([], 60); }],
    ['turning round while it points at the ceiling', (d) => d.pan(0, 300, 60, -80)],
    ['turned for a moment, then put down', (d) => { d.pan(0, 90, 15); d.turn(90, 85); d.look([], 60); }],
    ['turned only while it was too bright', (d) => { for (let b = 0; b < 90; b += 5) { d.turn(b); d.look([], 1, 160); } d.look([], 40); }],
  ]) {
    const d = await dark();
    d.scan.start();
    run(d);
    await d.scan.finish();
    const { answer } = d.scan.get();
    assert.deepEqual([answer.kind, answer.why, d.rec()], ['unknown', 'still', null], name);
    assert.equal(darkWords(answer).sub, 'Nothing was checked');
  }
});

test('sweep: without a direction the turn can’t be checked, and no wording claims a side of the room', async () => {
  const d = await dark({ facing: null });
  d.scan.start();
  d.look([], 40);
  await d.scan.finish();
  assert.equal(d.scan.get().answer.kind, 'nothing');
  assert.doesNotMatch(Object.values(darkWords(d.scan.get().answer)).join(' '), /side/);
});

test('sweep: a second sweep begins without the turns of the first', async () => {
  const d = await dark();
  d.scan.start();
  d.pan(0, 90, 40);
  await d.scan.finish();
  d.scan.start();
  d.look([], 40);
  await d.scan.finish();
  assert.equal(d.scan.get().answer.why, 'still');
});

test('sweep: it buzzes for a steady glow only, and again while it stays', async () => {
  const d = await dark();
  d.scan.start();
  for (let i = 0; i < 6; i++) { d.look([mark(i)], 5); d.look([mark(i, { misses: 2 })], 2); d.look([], 3); } // flashes, each gone after half a second
  assert.deepEqual(d.log, []);
  d.look([mark(12)], DARK_LIMITS.steady - 1);
  assert.deepEqual([d.log, d.scan.get().glowing], [[], false]);
  d.look([mark(12)]);
  assert.deepEqual([d.log, d.scan.get().glowing], [['buzz'], true]);
  d.look([mark(12)], 15);
  assert.equal(d.log.length, 2);
  d.look([]);
  assert.equal(d.scan.get().glowing, false);
});

test('sweep: a light that pulses gets steady within about a second and a half, and its ring never falls back on the way', async () => {
  for (const [name, on] of [['every second look', (i) => i % 2 === 0], ['two of five', (i) => i % 5 === 0 || i % 5 === 2], ['two on, two off', (i) => i % 4 < 2]]) {
    const d = await dark();
    d.scan.start();
    let last = 0; let misses = 0; let amber = null;
    for (let i = 0; i < 40; i++) {
      misses = on(i) ? 0 : misses + 1;
      d.look([mark(1, { misses })]);
      const [g] = d.scan.live.get();
      assert.ok(g.sure >= last, name);
      last = g.sure;
      if (g.sure === 1) { amber ??= i + 1; assert.equal(d.scan.get().glowing, true, name); }
    }
    assert.ok(amber !== null && amber <= DARK_LIMITS.steadyOf, `${name}: ${amber}`);
    assert.equal(d.scan.get().kept, 1);
  }
});

test('sweep: many white points are reflections: plain rings, never "glows here", a buzz or a find', async () => {
  const d = await dark();
  d.scan.start();
  d.pan(0, 90, 40);
  d.look(Array.from({ length: DARK_LIMITS.whiteCrowd }, (_, i) => mark(i + 1, { tint: 'white', x: i / 5, strength: 230 })), 60);
  assert.deepEqual(d.scan.live.get().map((g) => g.sure), Array(DARK_LIMITS.whiteCrowd).fill(0));
  assert.deepEqual([d.scan.get().glowing, d.scan.get().kept, d.log], [false, 0, []]);
  d.look([mark(1, { tint: 'white' }), mark(5)], DARK_LIMITS.steady); // a purple one among them counts
  assert.deepEqual(d.scan.live.get().map((g) => [g.id, g.sure]), [[1, 0], [5, 1]]);
  await d.scan.finish();
  assert.deepEqual([d.scan.get().answer.kind, d.rec().finds.length], ['glowed', 1]);
});

test('sweep: a white light alone counts too, after more looks: beside a lit screen infrared looks white', async () => {
  const d = await dark();
  d.scan.start();
  d.look([mark(1, { tint: 'white' })], DARK_LIMITS.steadyWhite - 1);
  assert.deepEqual([d.scan.get().glowing, d.log], [false, []]);
  d.look([mark(1, { tint: 'white' })]);
  assert.deepEqual([d.scan.get().glowing, d.scan.get().kept, d.log], [true, 1, ['buzz']]);
  await d.scan.finish();
  assert.equal(d.scan.get().answer.kind, 'glowed');
});

test('sweep: what glowed is "Not sure", with its photo, and one light seen twice is one', async () => {
  const d = await dark();
  d.scan.start();
  d.look([mark(1)], 10);
  await tick(); // its photo is there at once
  d.look([], 5);
  d.turn(12);
  d.look([mark(2)], 10); // the same, on the way back
  d.turn(120);
  d.look([mark(3)], 10); // another one
  await d.scan.finish();
  await d.db.flush();
  const { answer } = d.scan.get();
  assert.deepEqual([answer.kind, answer.photos, answer.saved, answer.findIds.length], ['glowed', [{ uri: 'photo1', x: 0.5, y: 0.5 }, { uri: 'photo3', x: 0.5, y: 0.5 }], true, 2]);
  const rec = d.rec();
  assert.deepEqual(rec.finds.map((f) => [f.label, f.verdict, f.userVerdict]), [['Glow', 'unsure', 'none'], ['Glow 2', 'unsure', 'none']]);
  assert.deepEqual(rec.observations.map((o) => [o.source, o.features, o.direction]), [['dark', null, null], ['dark', null, null]]);
  assert.deepEqual(rec.photos.map((p) => p.kind), ['dark', 'dark']);
  assert.equal(rec.checks[0].glowed, true);
  assert.equal(d.log.at(-1), 'found find'); // quiet by default
});

test('sweep: without a direction only one glow is kept; without a photo the find stays', async () => {
  const d = await dark({ facing: null, noPhoto: true });
  d.scan.start();
  d.look([mark(1)], 10);
  d.look([mark(2)], 10);
  d.scan.back(); // the back button ends it, and keeps what was seen
  await tick();
  assert.deepEqual([d.scan.get().answer.findIds.length, d.scan.get().answer.photos, d.rec().photos.length], [1, [], 0]);
});

test('sweep: the page closes in the middle: what glowed is kept, nothing else is', async () => {
  const d = await dark();
  d.scan.start();
  d.look([mark(1)], 10);
  d.scan.dispose();
  await tick();
  assert.equal(d.rec().finds.length, 1);
  const e = await dark();
  e.scan.start();
  e.look([], 50);
  e.scan.dispose();
  await tick();
  assert.deepEqual([e.rec(), e.log], [null, []]);
});

test('sweep: the store can’t be opened: it says that nothing was saved', async () => {
  const d = await dark({ open: false });
  d.scan.start();
  d.look([mark(1)], 10);
  await d.scan.finish();
  assert.deepEqual([d.scan.get().answer.kind, d.scan.get().answer.saved], ['glowed', false]);
});

test('angles, and where a mark is on a view that the frame is cut to', () => {
  assert.ok(Math.abs(angleBetween({ bearing: 350, elevation: 0 }, { bearing: 10, elevation: 0 }) - 20) < 1e-6);
  assert.ok(angleBetween({ bearing: 0, elevation: 88 }, { bearing: 180, elevation: 88 }) < 5);
  assert.deepEqual(onStage({ x: 0.5, y: 0.5 }, { w: 960, h: 1280 }, { w: 400, h: 800 }), { x: 200, y: 400 });
  assert.deepEqual(onStage({ x: 1, y: 1 }, { w: 960, h: 1280 }, { w: 400, h: 800 }), { x: 500, y: 800 });
});

// ---- a find that glowed ----

async function glow() {
  const s = await store();
  const t = s.target.ensure();
  const { findIds: [findId], photos } = s.db.addFinds(t.placeId, t.roomId, { scanId: null, spotKey: null, label: 'Glow' }, [glintOfGlow('p')]);
  await photos;
  return { ...s, t, findId, view: () => findView(s.rec(), findId) };
}

test('a glow is never explained as a shine: not on its panel, not to the AI, not in the report', async () => {
  const g = await glow();
  assert.deepEqual(factsOf(g.view()), [{ label: 'Glowed in the dark', value: 'Yes' }]);
  assert.equal(standardText(g.view()), FIND.glowText);
  assert.equal(explainFind(g.view()), null);
  const r = reportOfFind(g.rec(), g.findId);
  assert.equal(r.title, REPORT.glowed);
  assert.deepEqual([r.rows.find(([k]) => k === REPORT.why)[1], r.rows.find(([k]) => k === REPORT.checkedFrom)[1]], [REPORT.whyGlowed, REPORT.darkOnly]);
  assert.deepEqual([r.pictures.length, r.pictures[0].caption, r.hashes.length], [1, 'In the dark', 1]);
  assert.doesNotMatch(JSON.stringify(r), /torch light|shone back/);
});

test('a close-up without a shine doesn’t clear a glow; one with a shine counts', async () => {
  for (const [spots, verdict] of [[[], 'unsure'], [[{ id: 1, x: 480, y: 640, score: 0.95, band: 'look_closer', dropped: null, reasons: [], features: { torchGain: 90 }, cropLit: 'lit', cropUnlit: 'off' }], 'likely']]) {
    const g = await glow();
    const scan = createCloseUp({
      db: g.db, target: g.target, findId: g.findId, after: g.time.after, views: () => 5, stage: () => ({ w: 411, h: 914 }), drop: () => {}, fx: () => {}, say: () => {},
      analyse: async () => ({ scanId: 's', width: 960, height: 1280, enoughViews: true, spots, overview: 'wide', ignoredCount: 0 }),
      camera: () => ({ start: async () => {}, finish: async () => {}, cancel: async () => {} }),
    });
    scan.start();
    scan.onState('metering');
    scan.onState('scanning');
    scan.onComplete({ scanId: 's', views: 5, reason: 'done' });
    await tick(); await tick();
    const find = g.view().find;
    assert.equal(find.verdict, verdict);
    const words = answerWords(scan.get().answer, find);
    if (verdict === 'unsure') assert.deepEqual([words.title, words.text], ['Not sure', CLOSE_UP.glowStays]);
    else assert.deepEqual([words.title, factsOf(g.view()).map((f) => f.label)], ['Likely a camera', ['Glowed in the dark', 'Shines back', 'Seen from']]);
  }
});

test('the experimental tests are offered only while a find is open', () => {
  const find = (verdict, userVerdict = 'none') => ({ find: { verdict, userVerdict }, case: null });
  const o = { way: false, readOnly: false, tests: ['lightsOff', 'twoLight'] };
  assert.deepEqual(actionsOf(find('unsure'), o).rows, ['side', 'lightsOff', 'twoLight']);
  assert.deepEqual(actionsOf(find('unsure'), { ...o, tests: undefined }).rows, ['side']);
  assert.deepEqual(actionsOf(find('fine'), o).rows, []);
  assert.deepEqual(actionsOf(find('unsure', 'confirmed'), o).rows, []);
  assert.deepEqual(actionsOf(find('unsure'), { ...o, readOnly: true }).rows, []);
});

// ---- Wi-Fi ----

const device = (ip, o = {}) => ({ ip, name: `d${ip}`, category: 'ordinary', score: 0, reasons: [], ports: [], details: {}, kind: '', ...o });
const net = (devices, isolated = false) => ({ ok: true, network: { iface: 'wlan0', ip: '1', prefix: 24, role: 'client', subnet: '' }, devices, isolated, durationMs: 1 });

async function wifi(result, o = {}) {
  const s = await store(o);
  const log = [];
  let tell = () => {};
  let answer;
  const check = createWifi({
    db: s.db, target: s.target, fx: (name) => log.push(name), cancel: () => log.push('cancel'),
    scan: (progress) => { tell = progress; return new Promise((yes, no) => { answer = () => (result instanceof Error ? no(result) : yes(result)); }); },
  });
  return { ...s, check, log, tell: (p) => tell(p), answer: async () => { answer(); await tick(); } };
}

test('Wi-Fi: real progress, the real count, and hints that are never finds', async () => {
  const w = await wifi(net([device('1', { category: 'ordinary' }), device('2', { category: 'review', name: 'Front', reasons: ['Describes itself as “webcam”'] }), device('3', { category: 'review', reasons: ['Answers ONVIF camera discovery'] })]));
  assert.equal(wifiPill(w.check.get()).text, WIFI.ready);
  void w.check.start();
  assert.deepEqual([wifiPill(w.check.get()).text, w.check.get().part], [WIFI.asking, null]);
  w.tell({ step: 'sweep', message: '', done: 127, total: 254 });
  assert.equal(w.check.get().part, 0.5);
  w.tell({ step: 'probe', message: '' });
  assert.equal(w.check.get().part, null);
  await w.answer();
  const s = w.check.get();
  assert.equal(wifiPill(s).text, '3 devices answered');
  assert.deepEqual(s.answer.hints.map((h) => [h.name, h.why]), [['Front', 'Named like a camera'], ['d3', 'Answers like a camera']]);
  assert.equal(wifiNote(s), WIFI.many);
  const [c] = w.rec().checks;
  assert.deepEqual([c.kind, c.answered, c.hints, c.roomId], ['wifi', 3, 2, null]);
  assert.equal(w.rec().finds.length, 0);
  await w.db.flush();
  assert.doesNotMatch([...w.memory.entries.values()].join(), /Front/); // names of devices are not kept
  assert.deepEqual(w.log, ['done']);
});

test('Wi-Fi: an empty list, no network, a failure and a refusal each say what they are', async () => {
  const empty = await wifi(net([], true));
  void empty.check.start();
  await empty.answer();
  assert.deepEqual([wifiPill(empty.check.get()).text, wifiNote(empty.check.get())], ['No device answered', `${WIFI.hidden} ${WIFI.many}`]);
  for (const [result, phase] of [[{ ok: false, reason: 'Not connected' }, 'noNetwork'], [new Error('x'), 'failed']]) {
    const w = await wifi(result);
    void w.check.start();
    await w.answer();
    assert.deepEqual([w.check.get().phase, w.rec()], [phase, null]);
  }
  const off = await wifi(net([]));
  off.check.refused();
  assert.deepEqual([wifiPill(off.check.get()).text, wifiNote(off.check.get())], ['Wi-Fi check is off', 'You can still scan the room without it.']);
  off.check.reset();
  assert.equal(off.check.get().phase, 'idle');
  assert.deepEqual(hintsOf([device('1', { category: 'unknown' })]), []);
});

test('Wi-Fi: stopped or left, the scan is told to stop and its answer is dropped', async () => {
  for (const how of ['stop', 'dispose']) {
    const w = await wifi(net([device('1')]));
    void w.check.start();
    w.check[how]();
    await w.answer();
    assert.deepEqual([w.log, w.rec()], [['cancel'], null]);
    assert.notEqual(w.check.get().phase, 'done');
  }
});

// ---- by hand ----

test('by hand: ticks are of today, show what came of it, and can be taken back', async () => {
  const s = await store();
  const t = s.target.ensure();
  const tickOf = (thing, o = {}) => s.db.addCheck(t.placeId, { kind: 'hand', roomId: t.roomId, thing, how: 'eye', findId: null, ...o });
  const { findIds: [findId] } = s.db.addFinds(t.placeId, t.roomId, { scanId: null, spotKey: null, label: HAND.things.alarm.name }, [{ ...glintOfGlow(null), glow: undefined }]);
  tickOf('alarm', { how: 'camera', findId });
  const eye = tickOf('vent');
  assert.equal(HAND_THINGS.length, 6);
  let now = handToday(s.rec(), s.time.now());
  assert.deepEqual([Object.keys(now).sort(), now.alarm.shown, now.vent.shown], [['alarm', 'vent'], 'unsure', null]);
  s.db.decide(t.placeId, findId, 'mine');
  assert.equal(handToday(s.rec(), s.time.now()).alarm.shown, 'fine');
  s.db.removeCheck(t.placeId, eye);
  assert.deepEqual(Object.keys(handToday(s.rec(), s.time.now())), ['alarm']);
  assert.deepEqual(handToday(s.rec(), s.time.now() + 26 * 3_600_000), {});
  assert.deepEqual(handToday(null, 0), {});
  assert.equal(s.db.addCheck(t.placeId, { kind: 'hand', roomId: 'gone', thing: 'vent', how: 'eye', findId: null }), null);
});

test('by hand: the close-up takes the name of the thing and ticks it, but not when it couldn’t tell', async () => {
  for (const enoughViews of [true, false]) {
    const s = await store();
    const kept = [];
    const scan = createCloseUp({
      db: s.db, target: s.target, findId: null, label: 'Smoke alarm', kept: (t, id) => kept.push([t.roomId, id]), after: s.time.after, views: () => 5,
      drop: () => {}, fx: () => {}, say: () => {}, analyse: async () => ({ scanId: 's', enoughViews, spots: [], overview: 'wide', ignoredCount: 0 }),
      camera: () => ({ start: async () => {}, finish: async () => {}, cancel: async () => {} }),
    });
    scan.start();
    scan.onState('metering');
    scan.onState('scanning');
    scan.onComplete({ scanId: 's', views: 5, reason: 'done' });
    await tick(); await tick();
    if (enoughViews) assert.deepEqual([s.rec().finds[0].label, kept], ['Smoke alarm', [[s.rec().rooms[0].id, s.rec().finds[0].id]]]);
    else assert.deepEqual([s.rec(), kept], [null, []]);
  }
});

// ---- the report, and the life of a check ----

test('report: every other check with what it can’t say, the newest of each, and rooms still not scanned', async () => {
  const s = await store();
  const t = s.target.ensure();
  const add = (c) => { s.time.pass(60_000); return s.db.addCheck(t.placeId, c); };
  add({ kind: 'dark', roomId: t.roomId, camera: 'front', glowed: true });
  add({ kind: 'dark', roomId: t.roomId, camera: 'front', glowed: false });
  add({ kind: 'wifi', roomId: null, answered: 3, hints: 1, isolated: false });
  add({ kind: 'lightsOff', roomId: t.roomId, band: 'reacted', findId: null });
  add({ kind: 'twoLight', roomId: t.roomId, verdict: 'lens', findId: null });
  add({ kind: 'hand', roomId: t.roomId, thing: 'vent', how: 'eye', findId: null });
  add({ kind: 'hand', roomId: t.roomId, thing: 'alarm', how: 'camera', findId: null });
  const r = reportOfPlace(s.rec());
  assert.deepEqual(r.checks[0], ['Bedroom', 'Not scanned']);
  const by = Object.fromEntries(r.checks);
  assert.equal(by['Check by hand, Bedroom'], 'Close up: Smoke alarm. Looked at by eye: Air vent.');
  assert.match(by['Infrared, Bedroom'], /^Nothing glowed\. Many cameras .* 25 December 2026, 17:13\.$/);
  assert.match(by['Wi-Fi'], /^3 devices answered, 1 named or answering like a camera\. Many cameras never show up there\./);
  assert.match(by['Lights-off test, experimental, Bedroom'], /Never tried on a real camera/);
  assert.match(by['Two-light test, experimental, Bedroom'], /Never tried on a real camera/);
  assert.equal(r.date, '25 December 2026');
  assert.equal(r.footnote, 'This is a note, not a certificate. Keep the phone and the original photos.');
  assert.doesNotMatch(JSON.stringify(r.checks), /\bsafe\b|clear of|no camera/i);
  assert.ok(checkLines(s.rec(), () => 'X').some(([k]) => k === 'Check by hand, X'));
});

test('checks go with their room, stay out of old records, and get old like scans', async () => {
  const s = await store();
  const t = s.target.ensure();
  assert.equal('checks' in s.rec(), false);
  s.db.addCheck(t.placeId, { kind: 'dark', roomId: t.roomId, camera: 'front', glowed: false });
  s.db.addCheck(t.placeId, { kind: 'wifi', roomId: null, answered: 1, hints: 0, isolated: true });
  const { rest, taken } = takeRoom(s.rec(), t.roomId);
  assert.deepEqual([rest.checks.map((c) => c.kind), taken.checks.map((c) => c.kind)], [['wifi'], ['dark']]);
  await s.target.undo(); // Discard of a scan: something else was checked here, so the place stays
  assert.ok(s.rec());
  const later = s.time.now() + 40 * 86_400_000;
  assert.equal(withoutOld(s.rec(), 30, s.time.now()), s.rec());
  assert.deepEqual([withoutOld(s.rec(), 30, later).checks, withoutOld(s.rec(), 30, later).rooms.length], [[], 1]);
});
