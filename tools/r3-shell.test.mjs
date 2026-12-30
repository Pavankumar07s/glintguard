// Round 3 frame (src/r3/shell): which panel back leads to, what back closes first, the camera permission, when words appear,
// what a stored room may show, and the room pictures in the store. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createDb } from '../src/r3/data/db.ts';
import { BACK_ORDER, createBackStack } from '../src/r3/shell/backOrder.ts';
import { wordTimes } from '../src/r3/shell/captionTiming.ts';
import * as P from '../src/r3/shell/panelStack.ts';
import { nextPermission } from '../src/r3/shell/permission.ts';
import { BOX, placeInRoom, roomPose, spread, stageOf, turned } from '../src/r3/shell/stage.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

// ---- panels ----

const ids = (s) => [s.get().base, ...s.get().over.map((e) => e.id)];

test('panels: back goes to where it was opened from, and stops at the base', () => {
  const s = P.createPanels('room');
  s.open('find', { findId: 'a' });
  s.open('steps', { findId: 'a' });
  s.open('call');
  assert.deepEqual(ids(s), ['room', 'find', 'steps', 'call']);
  assert.equal(s.back(), true);
  assert.deepEqual(P.topOf(s.get()), { id: 'steps', params: { findId: 'a' } });
  s.back();
  s.back();
  assert.deepEqual([ids(s), s.back()], [['room'], false], 'the base stays');
});

test('panels: fixed parents win over where it was opened from', () => {
  const s = P.createPanels(null);
  s.open('permissions'); // straight from the camera
  s.back();
  assert.equal(P.topOf(s.get()).id, 'settings');
  s.back();
  assert.equal(P.topOf(s.get()), null);
  s.open('safe', 1);
  s.open('leaveFirst', 1);
  s.open('call');
  s.back();
  s.back();
  assert.deepEqual(P.topOf(s.get()), { id: 'safe', params: 1 });
  s.closeAll();
  s.open('tell', 7);
  s.back();
  assert.deepEqual(P.topOf(s.get()), { id: 'steps', params: 7 }, 'the parent gets the same params');
  // every parent leads out in the end
  for (const id of Object.keys(P.PANEL_PARENTS)) {
    const t = P.createPanels(null);
    t.open(id);
    let n = 0;
    while (t.back()) assert.ok(++n < 5, id);
  }
});

test('panels: the same panel is never open twice, and other params are other content', () => {
  const s = P.createPanels('room');
  s.open('find', { findId: 'a' });
  const a = P.contentId(P.topOf(s.get()));
  s.open('find', { findId: 'b' });
  assert.deepEqual(ids(s), ['room', 'find']);
  assert.notEqual(P.contentId(P.topOf(s.get())), a);
  s.open('fine', { findId: 'b' });
  s.open('find', { findId: 'c' });
  assert.deepEqual(ids(s), ['room', 'find']);
  s.open('room');
  assert.deepEqual(ids(s), ['room']);
});

test('panels: listeners hear changes only', () => {
  const s = P.createPanels('room');
  let n = 0;
  const off = s.subscribe(() => n++);
  s.back(); s.closeAll(); s.setBase('room');
  assert.equal(n, 0);
  s.open('find'); s.setBase('place'); s.back();
  assert.equal(n, 3);
  off();
  s.open('find');
  assert.equal(n, 3);
});

test('no bounce on the panels of screens 64 to 74', () => {
  for (const id of ['safe', 'leaveFirst', 'steps', 'call', 'tell', 'correct', 'report']) assert.ok(P.SERIOUS_PANELS.has(id), id);
  assert.ok(!P.SERIOUS_PANELS.has('room'));
});

// ---- back ----

test('back closes in the order of docs/08, whatever was added first', () => {
  const b = createBackStack();
  const log = [];
  const offs = new Map();
  for (const l of [...BACK_ORDER].reverse()) offs.set(l, b.add(l, () => { log.push(l); offs.get(l)(); }));
  while (b.press());
  assert.deepEqual(log, [...BACK_ORDER]);
  assert.equal(b.size(), 0);
  assert.equal(b.press(), false, 'Android goes on');
});

test('back: the newest of a kind first, and one that has nothing to do passes it on', () => {
  const b = createBackStack();
  const log = [];
  b.add('screen', () => { log.push('screen'); });
  b.add('panel', () => { log.push('old'); });
  const off = b.add('panel', () => { log.push('new'); return false; });
  assert.equal(b.press(), true);
  off();
  off();
  b.press();
  assert.deepEqual(log, ['new', 'old', 'old']);
});

// ---- permission ----

test('permission: refused for good stays so until Android says it is allowed', () => {
  const run = (...events) => events.reduce(nextPermission, 'checking');
  const look = (granted) => ({ type: 'checked', granted });
  const answer = (result) => ({ type: 'answered', result });
  assert.equal(run(look(false)), 'ask');
  assert.equal(run(look(true)), 'granted');
  assert.equal(run(look(false), answer('denied')), 'refused');
  assert.equal(run(look(false), answer('denied'), look(false)), 'refused', 'the app came back');
  assert.equal(run(look(false), answer('never_ask_again'), look(false)), 'blocked');
  assert.equal(run(look(false), answer('never_ask_again'), look(true)), 'granted', 'allowed in Settings');
  assert.equal(run(look(true), look(false)), 'ask', 'taken away, or "Only this time" ran out');
});

// ---- words ----

test('captions: 0.1 s and 0.046 s a letter after the last word, 0.22 s more after a stop', () => {
  const { words, end } = wordTimes('Hold still. Now  go');
  assert.deepEqual(words.map((w) => w.text), ['Hold', 'still.', 'Now', 'go']);
  [0.1, 0.384, 0.98, 1.218].forEach((t, i) => near(words[i].at, t, 1e-9));
  near(end, 1.41, 1e-9);
  assert.deepEqual(wordTimes('  ').words, []);
});

// ---- the assumed room ----

test('a direction has the same place as in RoomPicture.kt', () => {
  const kt = readFileSync(new URL('../modules/glint/android/src/main/java/expo/modules/glint/RoomPicture.kt', import.meta.url), 'utf8');
  const number = (name) => Number(kt.match(new RegExp(`const val ${name} = ([0-9.]+)`))[1]);
  assert.deepEqual([BOX.half, BOX.height, BOX.eye], [number('HALF'), number('HEIGHT'), number('EYE')]);
  const at = (rel, el) => Object.values(placeInRoom(rel, el));
  const same = (a, b) => a.forEach((v, i) => near(v, b[i], 1e-9));
  same(at(0, 0), [0, 2, 1.5]);
  same(at(90, 0), [2, 0, 1.5]);
  same(at(-90, 0), [-2, 0, 1.5]);
  same(at(0, 90), [0, 0, 2.6]);
  same(at(0, -90), [0, 0, 0]);
  same(at(45, 0), [2, 2, 1.5]);
  for (let rel = -180; rel < 180; rel += 7) for (let el = -89; el < 90; el += 11) {
    const [x, y, z] = at(rel, el);
    assert.ok(Math.abs(x) <= 2 + 1e-9 && Math.abs(y) <= 2 + 1e-9 && z >= -1e-9 && z <= 2.6 + 1e-9);
  }
});

test('the room sits above the panel as in the design, and stays on small screens', () => {
  const design = roomPose({ width: 393, height: 852, top: 102, bottom: 314 }, false);
  near(design.centreY, 319, 5, 'screen 52');
  near(design.distance, 1.1, 0.1);
  assert.ok(roomPose({ width: 393, height: 852, top: 102, bottom: 668 }, false).distance > design.distance);
  assert.ok(roomPose({ width: 393, height: 852, top: 102, bottom: 314 }, true).distance < design.distance);
  for (const bottom of [0, 96, 314, 560, 640]) {
    const p = roomPose({ width: 360, height: 640, top: 82, bottom }, false);
    assert.ok(p.centreY > 0 && p.centreY < 640 && p.distance > 0.2 && p.distance <= 2.2, `${bottom}`);
  }
});

// ---- the flat map ----

test('markers are pushed apart as little as needed, in the same order', () => {
  assert.deepEqual(spread([10, 100, 250], 20), [10, 100, 250]);
  const two = spread([0, 4], 20);
  near(((two[1] - two[0]) + 360) % 360, 20, 1e-9);
  near(((two[0] + 180) % 360) - 180, -8, 1e-9, 'round the same middle');
  for (const list of [[359, 1, 2], [5, 5, 5, 5], [170, -170, 180, 90], Array.from({ length: 15 }, (_, i) => i), Array.from({ length: 40 }, (_, i) => i * 3)]) {
    const gap = 22;
    const out = spread(list, gap);
    const need = Math.min(gap, 360 / list.length);
    for (let i = 0; i < out.length; i++) for (let k = i + 1; k < out.length; k++) {
      const d = Math.abs(out[i] - out[k]) % 360;
      assert.ok(Math.min(d, 360 - d) >= need - 1e-6, `${list}: ${out}`);
    }
  }
  assert.deepEqual([spread([], 20), spread([42], 20)], [[], [42]]);
});

test('coverage is turned with the picture', () => {
  const c = new Array(72).fill(0);
  c[4] = 1; // 20 to 25 degrees
  assert.equal(turned(c, 0)[4], 1);
  assert.equal(turned(c, 20)[0], 1, 'seen from a 0 that lies 20 degrees to the right');
  assert.equal(turned(c, -10)[6], 1);
  assert.equal(turned(c, 355).reduce((a, b) => a + b), 1);
});

// ---- what a stored room may show ----

const H = (bearing, session = 's:1') => ({ bearing, session });
const visit = (key, heading, from = 0, to = 72, state = 'done') => ({
  key, state, startedAt: 1, endedAt: 2, coverage: new Array(72).fill(0).map((_, i) => (i >= from && i < to ? 1 : 0)), heading,
});
function record({ pictureFrom, pictureId = 'roompic.a', spots, seen }) {
  const rec = {
    v: 1, place: { id: 'p' }, rooms: [{ id: 'r', name: 'Bedroom', kind: 'bedroom', order: 0, pictureId, pictureFrom }],
    scans: [{ id: 's', roomId: 'r', startedAt: 1, state: 'done', spots }], finds: [], observations: [], photos: [], cases: [], reports: [],
  };
  seen.forEach((o, i) => {
    rec.finds.push({ id: `f${i}`, roomId: 'r', label: `Glint ${i + 1}`, verdict: 'unsure', userVerdict: 'none', firstSeenScanId: 's', at: 1 });
    rec.observations.push({ id: `o${i}`, findId: `f${i}`, scanId: 's', spotKey: 'middle', at: 1, score: 1 - i / 10, direction: null, ...o });
  });
  return rec;
}
const dir = (rel, heading, elevation = 5) => ({ rel, elevation, heading });

test('only finds seen from where the picture was made are marked on it; the rest are counted', () => {
  const st = stageOf(record({
    pictureFrom: { scanId: 's', spotKey: 'middle', heading: H(130) },
    spots: [visit('middle', H(100), 0, 36), visit('bed', H(200)), visit('desk', null, 0, 72, 'skipped')],
    seen: [
      { direction: dir(40, H(100)) },
      { direction: dir(10, H(200)), spotKey: 'bed' },
      { direction: null, scanId: null, spotKey: null },
      { direction: dir(0, H(100, 'old:1')) }, // before the app was restarted
    ],
  }), 'r');
  assert.deepEqual(st.markers.map((m) => [m.id, m.rel, m.elevation]), [['f0', 10, 5]], '30 degrees less: the picture starts further right');
  assert.equal(st.elsewhere, 3);
  assert.equal(st.coverage[0], 1);
  assert.equal(st.coverage[29], 1, 'up to 180 of the spot = 150 of the picture');
  assert.equal(st.coverage[30], 0);
  assert.deepEqual(st.map.map((m) => [m.name, m.finds.map((f) => [f.id, f.rel])]), [['Middle of the room', [['f0', 40]]], ['Beside the bed', [['f1', 10]]]]);
});

test('a part that was hidden from the first place is marked there, though another place was to be stood at for it', () => {
  const st = stageOf(record({
    pictureFrom: { scanId: 's', spotKey: 'middle', heading: H(130) },
    spots: [visit('middle', H(100)), { ...visit('bed', null, 0, 0, 'skipped'), asked: { why: 'hidden', rel: 90, metres: 2 } }],
    seen: [],
  }), 'r');
  assert.deepEqual(st.markers.map((m) => [m.state, m.rel]), [['unseen', 60]], 'on the picture, from its own 0');
  assert.deepEqual(st.map.map((m) => [m.key, m.finds.map((x) => x.rel)]), [['middle', [90]]]);
});

test('without knowing where a picture came from nothing is marked on it, and no coverage is shown', () => {
  const seen = [{ direction: dir(40, H(100)) }];
  const spots = [visit('middle', H(100))];
  for (const pictureFrom of [undefined, null, { scanId: 'gone', spotKey: 'middle', heading: H(100) }, { scanId: 's', spotKey: 'middle', heading: null }]) {
    const st = stageOf(record({ pictureFrom, spots, seen }), 'r');
    assert.deepEqual([st.pictureId, st.markers, st.coverage, st.elsewhere, st.map.length], ['roompic.a', [], null, 1, 1], JSON.stringify(pictureFrom));
  }
  const none = stageOf(record({ pictureId: null, spots, seen }), 'r');
  assert.deepEqual([none.pictureId, none.map[0].finds.length], [null, 1]);
  assert.deepEqual(stageOf(record({ spots, seen }), 'other').map, []);
});

// ---- room pictures in the store ----

let serial = 0;
async function opened(memory = new Memory(), time = fakeTime()) {
  const db = createDb(memory, { now: time.now, after: time.after, zone: () => ({ name: '', offsetMin: 0 }), newId: () => `y${++serial}` });
  await db.open();
  await db.flush();
  return { db, memory, time };
}
const FROM = { scanId: 's', spotKey: 'middle', heading: null };
const pics = (m) => [...m.entries.keys()].filter((n) => n.startsWith('roompic.'));
async function withPicture(s, id = 'roompic.a') {
  const { placeId, roomIds: [roomId] } = s.db.createPlace({ type: 'house', name: 'Mine', rooms: [{ kind: 'bedroom' }, { kind: 'bathroom' }] });
  s.memory.entries.set(id, 'picture'); // the native side writes it
  assert.equal(await s.db.linkRoomPicture(placeId, roomId, id, FROM), true);
  await s.db.flush();
  return { placeId, roomId };
}

test('a room picture is kept with its origin, replaced, and deleted with its room or place', async () => {
  const s = await opened();
  const p = await withPicture(s);
  const room = () => s.db.getPlace(p.placeId).rec.rooms.find((r) => r.id === p.roomId);
  assert.deepEqual([room().pictureId, room().pictureFrom], ['roompic.a', FROM]);
  s.memory.entries.set('roompic.b', 'picture');
  await s.db.linkRoomPicture(p.placeId, p.roomId, 'roompic.b', FROM);
  await s.db.flush();
  assert.deepEqual(pics(s.memory), ['roompic.b']);
  const d = s.db.deleteRoom(p.placeId, p.roomId);
  assert.equal(d.undo(), true);
  await s.db.flush();
  assert.deepEqual(pics(s.memory), ['roompic.b'], 'Undo keeps it');
  await s.db.deleteRoom(p.placeId, p.roomId).finish();
  assert.deepEqual(pics(s.memory), []);

  const q = await withPicture(s, 'roompic.c');
  await s.db.deletePlace(q.placeId).finish();
  assert.deepEqual(pics(s.memory), []);
  s.memory.entries.set('roompic.d', 'picture');
  assert.equal(await s.db.linkRoomPicture(q.placeId, q.roomId, 'roompic.d', FROM), false, 'its place has gone');
  assert.deepEqual(pics(s.memory), []);
  assert.equal(await s.db.linkRoomPicture(p.placeId, p.roomId, 'index', FROM), false, 'only room pictures');
  assert.ok(s.memory.entries.has('index'));
});

test('stray room pictures: only old ones that no room uses', async () => {
  const s = await opened();
  await withPicture(s);
  s.memory.entries.set('roompic.stray', 'picture');
  const t = await opened(new Memory(s.memory));
  t.memory.entries.set('roompic.now', 'picture'); // a scan that is running
  assert.equal(await t.db.removeStrayRoomPictures(), 1);
  assert.deepEqual(pics(t.memory), ['roompic.a', 'roompic.now']);
  assert.equal(await t.db.removeStrayRoomPictures(), 0);
});

test('stray room pictures: a room that can still be brought back keeps its picture', async () => {
  const s = await opened();
  const p = await withPicture(s);
  const t = await opened(new Memory(s.memory));
  await t.db.load(p.placeId);
  const d = t.db.deleteRoom(p.placeId, p.roomId);
  assert.equal(await t.db.removeStrayRoomPictures(), 0);
  assert.equal(d.undo(), true);
  assert.deepEqual(pics(t.memory), ['roompic.a']);
});

test('stray room pictures: nothing is deleted while a place can’t be read', async () => {
  const s = await opened();
  const p = await withPicture(s);
  const broken = new Memory(s.memory);
  broken.broken.add(`place-${p.placeId}`);
  broken.entries.delete('index');
  const t = await opened(broken);
  assert.equal(t.db.getPlaces().places[0].problem, 'damaged');
  assert.equal(await t.db.removeStrayRoomPictures(), 0);
  assert.deepEqual(pics(t.memory), ['roompic.a']);
});

test('killed at any moment while a picture is linked: after the next start it is used, or it is gone', async () => {
  const s = await opened();
  await withPicture(s);
  for (const h of s.memory.history) {
    const m = new Memory(h);
    const t = await opened(m);
    await t.db.removeStrayRoomPictures();
    await t.db.flush();
    const rooms = t.db.getPlaces().places.flatMap((x) => x.rooms);
    assert.deepEqual(pics(m), rooms.flatMap((r) => (r.pictureId ? [r.pictureId] : [])));
  }
});
