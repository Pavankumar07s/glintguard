// Places and rooms of Round 3 (src/r3/screens/lists.ts, src/r3/panels/find/openers.ts): what opens first, what is next, how
// lists are grouped, what a result may say, the small room pictures, and Undo that lasts as long as its message. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDb } from '../src/r3/data/db.ts';
import { roomView, SMALL_PICTURE, SMALL_TRIES } from '../src/r3/data/records.ts';
import * as Copy from '../src/r3/data/copy.ts';
import { createOpeners } from '../src/r3/panels/find/openers.ts';
import { gapsOf } from '../src/r3/data/gaps.ts';
import { summaryOfPlace } from '../src/r3/report/summary.ts';
import * as L from '../src/r3/screens/lists.ts';
import { NO_WORK } from '../src/r3/shell/roomLook.ts';
import { BUSY_MS, createSmallPictures, inTurn, GAP_MS } from '../src/r3/shell/smallPictures.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const zone = () => ({ name: 'Asia/Kolkata', offsetMin: 330 });
const DAY = 86_400_000;
const FULL = new Array(72).fill(1);
const ARC = FULL.map((_, i) => (i < 12 || i >= 60 ? 1 : 0));

async function opened(memory = new Memory(), time = fakeTime()) {
  const db = createDb(memory, { now: time.now, after: time.after, zone });
  await db.open();
  await db.flush();
  return { db, memory, time };
}

/** `states`: what became of each spot. The last argument leaves the scan open. */
function scan(db, placeId, roomId, states, state = 'done') {
  const keys = ['middle', 'bed', 'desk'];
  const visit = (key, s, i) => ({ key, state: s, startedAt: null, endedAt: null, coverage: s === 'done' ? (i ? ARC : FULL) : new Array(72).fill(0), heading: null });
  const id = db.startScan(placeId, roomId, { spots: states.map((s, i) => visit(keys[i], s, i)), appVersion: '1', phoneModel: 'x' });
  db.setScanState(placeId, id, state, state === 'paused' ? 'saved' : null);
  return id;
}
const glint = (verdict, score = 0.9) => ({ verdict, score, band: 'look_closer', direction: null, reasons: [], features: null, windows: null, photos: [] });
const result = (db, placeId, roomId) => L.resultOf(roomView(db.getPlace(placeId).rec, roomId));
const three = ['done', 'done', 'done'];
const rooms2 = [{ kind: 'bedroom' }, { kind: 'bathroom' }];

test('first page: the room scanned last, none before the first scan, and never a place that can’t be read', async () => {
  const { db, time } = await opened();
  assert.equal(L.lastRoom(db.getPlaces().places), null);
  const a = db.createPlace({ type: 'hotel', name: 'A', rooms: rooms2 });
  assert.equal(L.lastRoom(db.getPlaces().places), null, 'a place without a scan is not a scan');
  scan(db, a.placeId, a.roomIds[1], three);
  time.pass(1000);
  const b = db.createPlace({ type: 'house', name: 'B', rooms: rooms2 });
  scan(db, b.placeId, b.roomIds[0], ['done', 'todo', 'todo'], 'paused');
  assert.deepEqual(L.lastRoom(db.getPlaces().places), { placeId: b.placeId, roomId: b.roomIds[0] }, 'also one that was left halfway');
  const broken = db.getPlaces().places.map((p) => (p.id === b.placeId ? { ...p, problem: 'damaged' } : p));
  assert.deepEqual(L.lastRoom(broken), { placeId: a.placeId, roomId: a.roomIds[1] });
});

test('next room: after this one first, then from the start; half-finished ones count, this one never does', async () => {
  const { db } = await opened();
  const p = db.createPlace({ type: 'house', name: 'H', rooms: [{ kind: 'bedroom' }, { kind: 'bathroom' }, { kind: 'living' }] });
  const [bed, bath, living] = p.roomIds;
  const next = (after) => L.nextRoom(L.roomsOf(db.getPlace(p.placeId).rec), after)?.id ?? null;
  assert.deepEqual([next(), next(bed), next(bath), next(living)], [bed, bath, living, bed]);
  scan(db, p.placeId, bed, three);
  scan(db, p.placeId, living, three);
  assert.deepEqual([next(), next(living), next(bath)], [bath, bath, null]);
  scan(db, p.placeId, bath, ['done', 'todo', 'todo'], 'paused');
  assert.equal(next(bed), bath);
  const rec = db.getPlace(p.placeId).rec;
  assert.deepEqual(L.scanOf(rec, bath), { placeId: p.placeId, roomId: bath, resume: '1' });
  assert.deepEqual(L.scanOf(rec, bath, true), { placeId: p.placeId, roomId: bath });
  assert.deepEqual(L.scanOf(rec, bed), { placeId: p.placeId, roomId: bed });
});

test('places: the stay of the last 48 hours on its own, the rest by month, search shows matches only', async () => {
  const { db, time } = await opened(new Memory(), fakeTime(Date.UTC(2026, 9, 20, 12)));
  const add = (name, days) => {
    const p = db.createPlace({ type: 'hotel', name, unit: '', rooms: [{ kind: 'bedroom' }] });
    scan(db, p.placeId, p.roomIds[0], three);
    time.pass(days * DAY);
  };
  add('Autumn', 20); // 20 Oct
  add('First', 1); // 9 Nov
  add('Second', 40); // 10 Nov
  add('Now', 0); // 20 Dec
  const page = (q, now = time.now()) => {
    const x = L.placePage(db.getPlaces().places, q, now);
    return [x.current?.name ?? null, x.sections.map((s) => [s.title, s.data.map((p) => p.name)]), x.empty];
  };
  assert.deepEqual(page(''), ['Now', [['November', ['Second', 'First']], ['October', ['Autumn']]], null]);
  assert.deepEqual(page('now bed'), [null, [['December', ['Now']]], null]);
  assert.deepEqual(page('zzz'), [null, [], 'noMatch']);
  assert.deepEqual(page('', time.now() + 3 * DAY)[0], null, 'after 48 hours it is in its month');
  assert.deepEqual(L.placePage([], '', time.now()).empty, 'none');
  // nothing is known about this one but that it is there
  const unknown = { ...db.getPlaces().places[0], id: 'zz', name: '', createdAt: 0, firstScanAt: null, lastScanAt: null, problem: 'damaged' };
  const with_ = L.placePage([unknown, ...db.getPlaces().places], '', time.now());
  assert.deepEqual([with_.sections.at(-1).title, with_.sections.at(-1).data.length], ['', 1], 'not "January 1970"');
});

test('rooms are grouped by room number, else by floor, else not at all', () => {
  const r = (id, unit, floor) => ({ id, unit, floor });
  const g = (rooms, unit = '') => L.groupRooms(rooms, unit).map((x) => [x.label, x.rooms.map((y) => y.id).join('')]);
  assert.deepEqual(g([r('a', '', ''), r('b', '', '')], 'Room 9'), [['', 'ab']]);
  assert.deepEqual(g([r('a', 'Room 9', ''), r('b', 'Room 11', ''), r('c', '', '')], 'Room 11'), [['Room 9', 'a'], ['Room 11', 'bc']]);
  assert.deepEqual(g([r('a', '', ''), r('b', '', 'Upstairs'), r('c', '', 'Downstairs')]), [['Upstairs', 'b'], ['Downstairs', 'c'], ['', 'a']]);
  assert.deepEqual(g([]), []);
});

test('room pictures fit the free space, at most three in a row, and never get tiny', () => {
  const groups = (...n) => n.map((k, i) => ({ label: `g${i}`, rooms: Array.from({ length: k }, (_, j) => j) }));
  const shape = (rows) => rows.map((r) => r.rooms.length);
  const space = { width: 393, height: 440 };
  assert.deepEqual([1, 2, 3, 4, 5, 7].map((n) => shape(L.tileRows([{ label: '', rooms: new Array(n).fill(0) }], space))), [[1], [2], [2, 1], [2, 2], [3, 2], [3, 3, 1]]);
  assert.deepEqual(shape(L.tileRows(groups(2, 3, 4), space)), [2, 3, 3, 1]);
  assert.deepEqual(shape(L.tileRows(groups(2, 3, 4), space, 2)), [2, 2, 1, 2, 2], 'large text: two');
  assert.deepEqual(L.tileRows(groups(2, 4), space).map((r) => r.label), ['g0', 'g1', ''], 'the label is there once');
  for (const height of [0, 120, 440, 900]) {
    for (const scale of [1, 2]) {
      for (const row of L.tileRows(groups(2, 3), { width: 360, height }, scale)) {
        assert.ok(row.size >= L.TILE.min && row.size <= L.TILE.max && row.size * row.rooms.length <= 361, `${height} ${scale} ${row.size}`);
      }
    }
  }
  const used = L.tileRows(groups(2, 3), space).reduce((h, r) => h + r.size + L.TILE.name + L.TILE.label + L.TILE.gap, 0);
  assert.ok(used <= space.height + 2, `${used}`);
});

test('names: a usual name says the kind, a free one is found, a bare number is a room number', () => {
  assert.deepEqual(['Bathroom', 'bathroom 2', 'Living area', 'Bedroom 1', 'Kids’ room', ''].map(L.kindOfName), ['bathroom', 'bathroom', 'living', 'bedroom', null, null]);
  assert.deepEqual([L.freeName('bedroom', []), L.freeName('bedroom', ['Bedroom']), L.freeName('bedroom', ['bedroom', 'Bedroom 2'])], ['Bedroom', 'Bedroom 2', 'Bedroom 3']);
  assert.deepEqual([' 12 ', 'Suite 4', 'Room 7', ''].map(L.unitName), ['Room 12', 'Suite 4', 'Room 7', '']);
  assert.deepEqual(['hotel', 'house', 'shop', 'other'].map((t) => L.firstTicks(t).filter(Boolean).length), [2, 2, 1, 1]);
});

test('result: nothing found only when a spot was finished, and always with what that does not mean', async () => {
  const { db, time } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: rooms2 });
  const [room, other] = p.roomIds;
  assert.deepEqual([result(db, p.placeId, room).title, result(db, p.placeId, room).facts], [Copy.STATUS.notScanned, []]);

  scan(db, p.placeId, room, three);
  let r = result(db, p.placeId, room);
  assert.deepEqual([r.title, r.sub, r.tone, r.first, r.unfinished], ['Nothing found', Copy.RESULT.nothingText, 'nothing', null, false]);
  assert.deepEqual(r.facts, [{ label: 'Stood at', value: '3 spots' }, { label: 'Turned past', value: 'All the way round' }]);

  scan(db, p.placeId, other, ['skipped', 'skipped', 'skipped']);
  r = result(db, p.placeId, other);
  assert.notEqual(r.title, 'Nothing found', 'a scan that checked nothing found nothing out');
  assert.deepEqual([r.tone, r.unfinished, r.sub], ['amber', true, 'You haven’t turned all the way round yet.']);
  assert.deepEqual(r.facts, [{ label: 'Stood at', value: '0 spots' }, { label: 'Not stood at', value: '3 spots' }]);

  time.pass(1000);
  scan(db, p.placeId, other, ['done', 'todo', 'todo'], 'paused');
  r = result(db, p.placeId, other);
  assert.deepEqual([r.title, r.sub, r.unfinished], ['1 of 3 spots', 'You’ve looked from 1 spot, and 2 more are open.', true]);
});

test('result: a scan without a list never says "of 3", and names what nobody went to', async () => {
  const { db, time } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: rooms2 });
  const [room, other] = p.roomIds;
  const visit = (key, state, n, asked) => ({ key, ...(asked ? { asked } : {}), state, startedAt: null, endedAt: null, coverage: new Array(72).fill(1).fill(0, n), heading: null });
  const hidden = { why: 'hidden', rel: 90, metres: 1.6 };
  const add = (roomId, spots, state = 'done') => {
    time.pass(1000);
    const id = db.startScan(p.placeId, roomId, { spots, appVersion: '1', phoneModel: 't' });
    db.setScanState(p.placeId, id, state, state === 'paused' ? 'user' : null);
  };
  add(room, [visit('middle', 'done', 72)]);
  let r = result(db, p.placeId, room);
  assert.deepEqual([r.title, r.facts[0].value, r.spots.map(L.spotWords)], ['Nothing found', '1 spot', ['Checked from here']]);
  add(other, [visit('middle', 'done', 72), visit('place2', 'todo', 0, hidden)], 'paused');
  r = result(db, p.placeId, other);
  assert.deepEqual([r.title, r.sub], ['1 spot done, not finished', 'You’ve looked from 1 spot, and 1 more is open.']);
  add(other, [visit('middle', 'done', 72), visit('place2', 'skipped', 0, hidden)]);
  r = result(db, p.placeId, other);
  assert.deepEqual(r.spots.map((s) => [s.name, L.spotWords(s)]), [['Middle of the room', 'Checked from here'], ['Behind something', 'Not stood at']]);
  add(other, [visit('middle', 'todo', 40)]); // Finish now
  r = result(db, p.placeId, other);
  assert.deepEqual([r.title, r.tone, r.unfinished, r.facts[0].value, L.spotWords(r.spots[0])], ['200° turned past', 'amber', true, '1 spot', 'Not finished']);
  assert.doesNotMatch(JSON.stringify([r, result(db, p.placeId, room)]), /\d of \d/);
});

test('result: no "Nothing found" while a part of a finished scan is open, in the room, the place and the report', async () => {
  const { db, time } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: [{ kind: 'bedroom' }] });
  const [room] = p.roomIds;
  const visit = (key, state, n, asked) => ({ key, ...(asked ? { asked } : {}), state, startedAt: null, endedAt: null, coverage: new Array(72).fill(1).fill(0, n), heading: null });
  const hidden = { why: 'hidden', rel: 90, metres: 1.6 };
  const add = (spots) => {
    time.pass(1000);
    const id = db.startScan(p.placeId, room, { spots, appVersion: '1', phoneModel: 't' });
    db.setScanState(p.placeId, id, 'done', null);
    const rec = db.getPlace(p.placeId).rec;
    return { r: result(db, p.placeId, room), place: db.getPlaces().places[0].status, said: summaryOfPlace(rec).text, gaps: gapsOf(rec, room), openScan: roomView(rec, room).openScan };
  };
  // A part of the first turn could not be read twice, and the scan went on to what was hidden
  let x = add([visit('middle', 'todo', 56), visit('place2', 'done', 72, hidden)]);
  assert.deepEqual([x.r.title, x.r.tone, x.r.sub, x.r.unfinished], ['280° turned past', 'amber', Copy.RESULT.partOpen, true]);
  assert.deepEqual(x.place, { tone: 'amber', words: '280° turned past' });
  assert.equal(x.openScan, null, 'nothing to carry on: "Scan again"');
  assert.deepEqual(x.gaps.map((g) => [g.kind, g.degrees]), [['part', 80]]);
  assert.doesNotMatch(x.said, /Nothing is left open/);
  assert.match(x.said, /was not finished/);
  // "Finish now" halfway through the second place
  x = add([visit('middle', 'done', 72), visit('place2', 'todo', 4, hidden)]);
  assert.deepEqual([x.r.title, x.r.tone, x.place], ['1 spot done, not finished', 'amber', { tone: 'amber', words: '1 spot done, not finished' }], 'not "20° turned past" of a room that was turned past all round');
  // 10 degrees were in the pictures beside them
  x = add([visit('middle', 'todo', 70), visit('place2', 'done', 72, hidden)]);
  assert.deepEqual([x.r.title, x.r.tone], ['Nothing found', 'nothing']);
});

test('fainter glints: behind one row, then the strongest few, then all of them', () => {
  const list = Array.from({ length: 55 }, (_, i) => i);
  const [none, some, all] = ['none', 'some', 'all'].map((v) => L.faintRows(list, v));
  assert.deepEqual([none.shown.length, none.more.title, none.more.to, none.less], [0, '55 fainter glints', 'some', false]);
  assert.deepEqual([some.shown, some.more.title, some.more.to, some.less], [list.slice(0, L.FAINT_FIRST), 'Show all 55', 'all', true]);
  assert.deepEqual([all.shown.length, all.more, all.less], [55, null, true]);
  assert.deepEqual([L.faintRows(list.slice(0, 10), 'some').shown.length, L.faintRows(list.slice(0, 10), 'some').more], [10, null]);
  assert.deepEqual(L.faintRows([], 'all'), { shown: [], more: null, less: false });
});

test('result: what was turned past without a distance is said', async () => {
  const { db, time } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: [{ kind: 'bedroom' }] });
  const add = (from, to, o = {}) => {
    time.pass(1000);
    const slices = Array.from({ length: 72 }, (_, i) => ({ wall: 3, hidden: 0, behind: null, seen: i * 5 >= from && i * 5 < to ? 0 : 1 }));
    const spots = [{ key: 'middle', state: 'done', startedAt: null, endedAt: null, coverage: new Array(72).fill(1), heading: null, layout: { slices, floor: -1.4, ceiling: null }, ...o }];
    db.setScanState(p.placeId, db.startScan(p.placeId, p.roomIds[0], { spots, appVersion: '1', phoneModel: 't' }), 'done', null);
    return result(db, p.placeId, p.roomIds[0]).sub.split('\n');
  };
  assert.deepEqual(add(300, 330), [Copy.RESULT.nothingText, 'I couldn’t measure 30° of this room, so something may be hidden there.']);
  assert.deepEqual([add(300, 310).length, add(0, 0).length, add(0, 360, { layout: undefined }).length], [1, 1, 1]);
  assert.equal(add(300, 330, { coverage: new Array(72).fill(1).fill(0, 60, 66), state: 'todo' }).length, 1, 'that part is called open already');
});

test('result: skipped spots are said, finds come first, and only a likely one is "to look at"', async () => {
  const { db } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: rooms2 });
  const room = p.roomIds[0];
  const scanId = scan(db, p.placeId, room, ['done', 'skipped', 'done']);
  assert.deepEqual(result(db, p.placeId, room).facts.map((f) => f.label), ['Stood at', 'Not stood at', 'Turned past']);
  assert.deepEqual(result(db, p.placeId, room).spots.map(L.spotWords), ['Checked from here', 'Skipped', 'Checked from here']);
  assert.deepEqual(result(db, p.placeId, room).spots.map(L.spotTurned), ['All the way round', undefined, '120°']);

  const { findIds } = db.addFinds(p.placeId, room, { scanId, spotKey: 'middle' }, [glint('unsure'), glint('unsure', 0.5)]);
  let r = result(db, p.placeId, room);
  assert.deepEqual([r.title, r.sub, r.tone, r.first.id], ['2 things I’m not sure about', Copy.RESULT.unsureText, 'amber', findIds[0]]);

  db.addCloseUp(p.placeId, findIds[1], glint('likely'));
  r = result(db, p.placeId, room);
  assert.deepEqual([r.title, r.sub, r.tone, r.first.id], ['1 thing to look at', 'Glint 2. I’d check that first.', 'orange', findIds[1]]);
  assert.deepEqual(r.facts[1], { label: 'Not sure', value: '1 thing' });

  db.decide(p.placeId, findIds[1], 'confirmed');
  assert.deepEqual([result(db, p.placeId, room).title, result(db, p.placeId, room).sub], ['Camera confirmed', 'Glint 2']);
  for (const id of findIds) db.decide(p.placeId, id, 'mine');
  r = result(db, p.placeId, room);
  assert.deepEqual([r.title, r.first, r.sub], ['Nothing to look at', null, Copy.RESULT.nothingText]);
});

test('a room where only one thing was checked close up is where the app opens, and is not drawn as unseen', async () => {
  const { db, time } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: rooms2 });
  assert.equal(L.lastRoom(db.getPlaces().places), null);
  time.pass(1000);
  const { findIds: [id] } = db.addFinds(p.placeId, p.roomIds[1], { scanId: null, spotKey: null }, [glint('likely')]);
  assert.deepEqual(L.lastRoom(db.getPlaces().places), { placeId: p.placeId, roomId: p.roomIds[1] });
  db.decide(p.placeId, id, 'confirmed');
  const [bed, bath] = L.roomsOf(db.getPlace(p.placeId).rec).map((r) => r.status);
  assert.deepEqual([L.isUnseen(bed), L.isUnseen(bath), bath.words], [true, false, 'Camera confirmed']);
  assert.equal(L.nextRoom(L.roomsOf(db.getPlace(p.placeId).rec), p.roomIds[0]).id, p.roomIds[1], 'it still was never scanned');
});

test('result: with a torch that barely showed there is no good sign, only another try', async () => {
  const { db } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: rooms2 });
  const spots = ['middle', 'bed'].map((key, i) => ({ key, state: 'done', startedAt: null, endedAt: null, coverage: new Array(72).fill(1), heading: null, ...(i ? { torchWeak: true } : {}) }));
  const scanId = db.startScan(p.placeId, p.roomIds[0], { spots, appVersion: '1', phoneModel: 't' });
  db.setScanState(p.placeId, scanId, 'done', null);
  const r = result(db, p.placeId, p.roomIds[0]);
  assert.deepEqual([r.title, r.sub, r.tone, r.unfinished], ['The torch barely showed', Copy.RESULT.torchWeak, 'amber', true]);
  assert.deepEqual(r.spots.map(L.spotWords), ['Checked from here', 'The torch barely showed']);
});

test('signs: orange, amber for not sure or unfinished, an empty ring for nothing found, never a tick', () => {
  assert.deepEqual([['orange', true], ['amber', true], ['amber', false], ['nothing', false], ['grey', false]].map((x) => L.badgeOf(...x)), ['likely', 'unsure', 'unfinished', 'nothing', 'unseen']);
  assert.equal(L.badgeOf('green', false), 'nothing', 'a list that an older version stored');
});

test('openFind: the newest page that has the find shows it, a page that is gone does not', () => {
  const o = createOpeners();
  const seen = [];
  const page = (name, placeId, ids) => o.add({ placeId, has: (id) => ids.includes(id), open: (id) => seen.push(`${name}:${id}`) });
  assert.equal(o.open('p', 'a'), false);
  page('one', 'p', ['a', 'b']);
  const away = page('two', 'p', ['b']);
  assert.deepEqual([o.open('p', 'a'), o.open('p', 'b'), o.open('q', 'a'), o.open('p', 'c')], [true, true, false, false]);
  away();
  o.open('p', 'b');
  assert.deepEqual(seen, ['one:a', 'two:b', 'one:b']);
});

// ---- small additions to the store ----

const FROM = { scanId: 's', spotKey: 'middle', heading: null };

test('small room picture: in the list after a restart, replaced and deleted with the big one', async () => {
  const { db, memory, time } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: rooms2 });
  const room = p.roomIds[0];
  const link = async (n) => {
    memory.entries.set(`roompic.${n}`, 'x');
    assert.equal(await db.linkRoomPicture(p.placeId, room, `roompic.${n}`, FROM, `thumb${n}`), true);
    await db.flush();
  };
  await link(1);
  const again = await opened(memory, time);
  const id = again.db.getPlaces().places[0].rooms[0].thumbId;
  assert.equal(memory.images.get(id), 'thumb1');
  await db.load(p.placeId);
  await link(2);
  assert.deepEqual([[...memory.images.values()], memory.entries.has('roompic.1'), memory.entries.has('roompic.2')], [['thumb2'], false, true]);
  await db.deleteRoom(p.placeId, room).finish();
  assert.deepEqual([memory.images.size, memory.entries.has('roompic.2')], [0, false]);
});

test('small room picture: when it can’t be kept the room still gets its picture, and nothing is left behind', async () => {
  const { db, memory } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: rooms2 });
  await db.flush();
  memory.entries.set('roompic.1', 'x');
  memory.fail = (op) => (op === 'putImage' ? 'E_VAULT_FULL' : null);
  assert.equal(await db.linkRoomPicture(p.placeId, p.roomIds[0], 'roompic.1', FROM, 'thumb'), true);
  memory.fail = () => null;
  const [room] = db.getPlace(p.placeId).rec.rooms;
  assert.deepEqual([room.pictureId, room.thumbId, memory.images.size], ['roompic.1', null, 0]);
  memory.entries.set('roompic.2', 'x');
  assert.equal(await db.linkRoomPicture(p.placeId, 'nobody', 'roompic.2', FROM, 'thumb'), false);
  assert.deepEqual([memory.images.size, memory.entries.has('roompic.2')], [0, false], 'the room had gone');
});

test('small room picture: moves with its room', async () => {
  const { db, memory } = await opened();
  const a = db.createPlace({ type: 'hotel', name: 'A', rooms: rooms2 });
  const b = db.createPlace({ type: 'house', name: 'B', rooms: [] });
  memory.entries.set('roompic.1', 'x');
  await db.linkRoomPicture(a.placeId, a.roomIds[0], 'roompic.1', FROM, 'thumb');
  assert.equal(await db.moveRoom(a.placeId, a.roomIds[0], b.placeId), true);
  await db.deletePlace(a.placeId).finish();
  assert.deepEqual([[...memory.images.values()], db.getPlace(b.placeId).rec.rooms[0].thumbId !== null], [['thumb'], true]);
});

test('undo works as long as its message stays, however long that is', async () => {
  const { db, time, memory } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', rooms: rooms2 });
  const d = db.deleteRoom(p.placeId, p.roomIds[0]);
  d.hold();
  time.pass(60_000);
  await db.flush();
  assert.equal(d.undo(), true);
  assert.equal(db.getPlace(p.placeId).rec.rooms.length, 2);
  const e = db.deleteRoom(p.placeId, p.roomIds[0]);
  e.hold();
  time.pass(60_000);
  await e.finish();
  assert.deepEqual([e.undo(), db.getPlace(p.placeId).rec.rooms.length], [false, 1]);
  // closed before the message had gone: the next start finishes it
  db.deleteRoom(p.placeId, p.roomIds[1]).hold();
  await db.flush();
  const next = await opened(memory, time);
  await next.db.flush();
  assert.deepEqual(next.db.getPlaces().places, []);
});

test('a corrected room number follows to the rooms that carry it', async () => {
  const { db } = await opened();
  const p = db.createPlace({ type: 'hotel', name: 'H', unit: 'Room 3', rooms: [{ kind: 'bedroom' }] });
  db.changeUnit(p.placeId, 'Room 45');
  db.updatePlace(p.placeId, { unit: 'Room 46' });
  assert.deepEqual(db.getPlace(p.placeId).rec.rooms.map((r) => r.unit), ['Room 3', 'Room 46', 'Room 46']);
});

test('a room without distances: one line under the result, and it changes nothing else', async () => {
  const { db } = await opened();
  const { placeId, roomIds: [roomId] } = db.createPlace({ type: 'hotel', name: 'A', rooms: rooms2 });
  const id = scan(db, placeId, roomId, ['done']);
  const plain = result(db, placeId, roomId);
  for (const [why, words] of Object.entries(Copy.RESULT.flat)) {
    db.setFlat(placeId, id, why);
    assert.deepEqual(result(db, placeId, roomId), { ...plain, sub: `${plain.sub}\n${words}` });
  }
  db.setFlat(placeId, id, 'something newer');
  assert.deepEqual(result(db, placeId, roomId), plain);
  db.setFlat(placeId, id, null);
  assert.deepEqual(result(db, placeId, roomId), plain);
  assert.equal(Copy.RESULT.flat.hot, 'Your phone was too warm to measure the room.');
});

test('a room that was too warm to be measured gets its shape later: its place, the metres of its finds, and no excuse any more', async () => {
  const { db } = await opened();
  const { placeId, roomIds: [roomId] } = db.createPlace({ type: 'hotel', name: 'A', rooms: rooms2 });
  const heading = { bearing: 90, session: 's' };
  const full = { key: 'middle', state: 'done', startedAt: null, endedAt: null, coverage: FULL, heading };
  const id = db.startScan(placeId, roomId, { spots: [full], appVersion: '1', phoneModel: 'x' });
  db.setScanState(placeId, id, 'done', null);
  db.setFlat(placeId, id, 'hot');
  // This sweep began 10 degrees further to the right than the place's 0
  const from = { scanId: id, spotKey: 'middle', heading: { bearing: 100, session: 's' } };
  db.addFinds(placeId, roomId, { scanId: id, spotKey: 'middle' }, [{ ...glint('look_closer'), onPicture: { rel: -175, elevation: -20 } }]);
  await db.linkRoomPicture(placeId, roomId, 'roompic.a', from);
  const slices = Array.from({ length: 72 }, (_, i) => ({ wall: i === 0 ? 3 : 2, hidden: 0, behind: null, seen: 1 }));
  const e = { pictureId: 'roompic.a', layout: { slices, floor: -1.5, ceiling: null, sure: true }, spots: [{ id: 1, picRel: 175, picElevation: -20, metres: 2.4 }] };

  const said = (work) => L.resultOf(roomView(db.getPlace(placeId).rec, roomId), { ...NO_WORK, ...work }).sub.split('\n').at(-1);
  const words = (later) => said({ later });
  assert.equal(words('roompic.a'), Copy.RESULT.later);
  assert.equal(words('roompic.b'), Copy.RESULT.flat.hot);
  assert.equal(words(null), Copy.RESULT.flat.hot);

  // The real floor, on a line of its own; the distances have to come first
  const ground = (state, id = 'roompic.a', later = null) => said({ later, floor: state && { id, state } });
  for (const state of ['coming', 'ready', 'unfit', 'failed']) {
    assert.equal(ground(state), Copy.RESULT.floor[state]);
    assert.equal(ground(state, 'roompic.b'), Copy.RESULT.flat.hot, 'another room');
    assert.equal(ground(state, 'roompic.a', 'roompic.a'), Copy.RESULT.later);
  }
  assert.equal(ground(null), Copy.RESULT.flat.hot);
  // from above and from inside it comes one after the other, and either can fail alone
  const both = (state, inside, pending = []) => said({ floor: { id: 'roompic.a', state, inside }, pending });
  assert.deepEqual([both('coming', 'coming'), both('ready', 'coming'), both('ready', 'ready'), both('ready', 'failed'), both('unfit', 'failed'), both('failed', 'failed')],
    [Copy.RESULT.floor.coming, Copy.RESULT.floor.coming, Copy.RESULT.floor.ready, Copy.RESULT.floor.above, Copy.RESULT.floor.unfit, Copy.RESULT.floor.failed]);
  assert.equal(both('failed', 'failed', ['roompic.a']), Copy.RESULT.floor.waits, 'stopped, and its photos are kept');
  assert.equal(said({ pending: ['roompic.b', 'roompic.a'] }), Copy.RESULT.floor.waits, 'after a new start of the app nothing else is known');
  assert.equal(said({ pending: ['roompic.b'] }), Copy.RESULT.flat.hot, 'another room');

  assert.equal(db.shapeRoom({ ...e, pictureId: 'roompic.b' }), false);
  assert.equal(db.shapeRoom({ ...e, layout: null }), false);
  assert.equal(db.shapeRoom(e), true);
  const { rec } = db.getPlace(placeId);
  assert.equal(rec.scans[0].flat, undefined);
  assert.equal(rec.scans[0].spots[0].layout.slices[2].wall, 3); // turned by 10 degrees, as the coverage is
  assert.equal(rec.observations[0].onPicture.metres, 2.4);
  assert.notEqual(words('roompic.a'), Copy.RESULT.later);

  // The photos of the floor show it a little elsewhere: the mark goes there and stays, and the level turn's picture is still searched where that has it
  const seen = () => db.getPlace(placeId).rec.observations[0].onPicture;
  const moved = { pictureId: 'roompic.a', spots: [{ id: 1, picRel: 176.2, picElevation: -21, metres: null, was: [175, -20] }] };
  assert.equal(db.moveMarks({ ...moved, pictureId: 'roompic.b' }), false);
  assert.equal(db.moveMarks({ ...moved, spots: [{ ...moved.spots[0], was: [175, -21] }] }), false, 'another find');
  assert.equal(db.moveMarks({ ...moved, spots: [{ ...moved.spots[0], was: undefined }] }), false);
  assert.equal(db.moveMarks(moved), true);
  const at = () => ({ ...seen(), rel: Math.round(seen().rel * 100) / 100 });
  assert.deepEqual(at(), { rel: -173.8, elevation: -21, metres: 2.4, band: { rel: -175, elevation: -20 } });
  assert.equal(db.moveMarks(moved), false, 'it stands there already');
  assert.equal(db.moveMarks({ ...moved, spots: [{ ...moved.spots[0], picRel: 175.5 }] }), true, 'made again');
  assert.deepEqual([at().rel, at().band.rel], [-174.5, -175]);
  assert.equal(db.shapeRoom({ ...e, spots: [{ ...e.spots[0], metres: 2.6 }] }), true);
  assert.deepEqual([at().rel, at().metres, at().band.rel], [-174.5, 2.6, -175]);
});

// ---- small room pictures, made again (src/r3/shell/smallPictures.ts) ----

const LOOK = { v: SMALL_PICTURE, from: 'shape', marks: [] };
const HEAD = { bearing: 0, session: 'a:1' };
const settle = async (s) => { for (let i = 0; i < 12; i++) { await new Promise((r) => setImmediate(r)); await s.db.flush(); } };
/** A place with `n` rooms whose small pictures are of the old kind. */
async function oldRooms(n = 2) {
  const s = await opened();
  const p = s.db.createPlace({ type: 'hotel', name: 'A', rooms: Array.from({ length: n }, () => ({ kind: 'bedroom' })) });
  for (const [i, roomId] of p.roomIds.entries()) {
    s.memory.entries.set(`roompic.${i}`, 'x');
    await s.db.linkRoomPicture(p.placeId, roomId, `roompic.${i}`, { scanId: 's', spotKey: 'middle', heading: HEAD }, `old${i}`);
  }
  await s.db.flush();
  return { ...s, ...p };
}
/** The app started again on what is stored. `make` as Glint.roomThumb. */
async function again(memory, make) {
  const s = await opened(new Memory(memory));
  const calls = [];
  const small = createSmallPictures({ db: s.db, after: s.time.after, make: async (id, marks, open) => { calls.push(id); return make(id, marks, open); } });
  const images = () => [...s.memory.images.values()].sort();
  const thumbs = () => s.db.getPlaces().places.flatMap((p) => p.rooms.map((r) => s.memory.images.get(r.thumbId)));
  return { ...s, calls, small, images, thumbs };
}
const good = async (id) => ({ thumb: `new-${id}`, look: LOOK });

test('small pictures: old ones are made again once, one at a time, and the old one stays until then', async () => {
  const a = await oldRooms(2);
  let now = 0;
  const s = await again(a.memory, async (id) => {
    assert.equal(++now, 1, 'one at a time');
    assert.ok(s.thumbs().every((t) => t), 'no empty card meanwhile');
    await null;
    now--;
    return good(id);
  });
  void s.small.run();
  void s.small.run();
  await settle(s);
  assert.deepEqual(s.calls, ['roompic.0']);
  assert.deepEqual(s.thumbs(), ['new-roompic.0', 'old1']);
  s.time.pass(GAP_MS);
  await settle(s);
  s.time.pass(GAP_MS);
  await settle(s);
  assert.deepEqual([s.calls, s.images()], [['roompic.0', 'roompic.1'], ['new-roompic.0', 'new-roompic.1']], 'and the old ones are deleted');
  const next = await again(s.memory, good); // this start still looks at the place that was changed
  await settle(next);
  const t = await again(next.memory, good);
  await t.small.run();
  assert.deepEqual([next.calls, t.calls], [[], []], 'not at every start');
  assert.equal(t.db.getPlace(a.placeId).state, 'loading', 'nor is any place opened to find that out');
});

test('small pictures: a room picture that is gone keeps the old one for good; one that fails is tried at three starts', async () => {
  const a = await oldRooms(1);
  const gone = await again(a.memory, async () => null);
  await gone.small.run();
  await settle(gone);
  assert.deepEqual(gone.images(), ['old0']);
  const after = await again(gone.memory, good);
  await after.small.run();
  assert.deepEqual(after.calls, []);

  let memory = a.memory;
  for (let i = 0; i <= SMALL_TRIES; i++) {
    const s = await again(memory, async () => { throw new Error('no'); });
    await s.small.run();
    await settle(s);
    s.time.pass(GAP_MS);
    await settle(s);
    assert.deepEqual([s.calls.length, s.thumbs()], [i < SMALL_TRIES ? 1 : 0, ['old0']]);
    memory = s.memory;
  }
});

test('small pictures: no space, or killed at any moment: a room always has one, and nothing is left behind', async () => {
  const a = await oldRooms(1);
  const full = await again(a.memory, good);
  full.memory.fail = (op) => (op === 'putImage' ? 'E_VAULT_FULL' : null);
  await full.small.run();
  await settle(full);
  assert.deepEqual([full.thumbs(), full.images(), full.db.getPlaces().saveError], [['old0'], ['old0'], null]);

  const s = await again(a.memory, good);
  await s.small.run();
  await settle(s);
  for (const h of s.memory.history) {
    const t = await opened(new Memory(h));
    const [room] = t.db.getPlaces().places[0].rooms;
    assert.ok(['old0', 'new-roompic.0'].includes(t.memory.images.get(room.thumbId)), `after ${h.op} ${h.name}`);
    // between storing an image and noting its id nobody knows of it, as with every photo
    if (h.op !== 'putImage') assert.equal(t.memory.images.size, 1, `after ${h.op} ${h.name}`);
  }
});

test('small pictures: they wait for the camera, and distances that come later make it again', async () => {
  const a = await oldRooms(1);
  let busy = true;
  const s = await again(a.memory, async (id) => {
    if (busy) throw Object.assign(new Error('busy'), { code: 'E_ROOM_BUSY' });
    return good(`${id}-${s.calls.length}`);
  });
  await s.small.run();
  await settle(s);
  busy = false;
  s.time.pass(BUSY_MS);
  await settle(s);
  assert.deepEqual(s.images(), ['new-roompic.0-2'], 'busy is not a failure');
  s.time.pass(GAP_MS);
  await settle(s);
  s.small.shaped('roompic.0');
  assert.equal(s.db.smallPicturesToMake().length, 1);
  await settle(s);
  assert.deepEqual([s.calls.length, s.images()], [3, ['new-roompic.0-3']]);
  assert.equal(s.db.smallPicturesToMake().length, 0);
  // the distances were there before the room had the picture
  s.memory.entries.set('roompic.9', 'x');
  s.small.shaped('roompic.9');
  await s.db.linkRoomPicture(a.placeId, a.roomIds[0], 'roompic.9', { scanId: 's', spotKey: 'middle', heading: HEAD }, 'flat', LOOK);
  assert.equal(s.db.smallPicturesToMake()[0].pictureId, 'roompic.9');
});

test('small pictures: the box of a measured room is not the last word, but it is tried only three times', async () => {
  const BOX = { ...LOOK, from: 'box', again: true };
  const a = await oldRooms(1);
  const link = (id, look) => a.db.linkRoomPicture(a.placeId, a.roomIds[0], id, { scanId: 's', spotKey: 'middle', heading: HEAD }, `thumb-${id}`, look);
  a.memory.entries.set('roompic.box', 'x');
  await link('roompic.box', { ...BOX, again: false });
  assert.equal(a.db.smallPicturesToMake().length, 0, 'a room without distances has nothing better');
  a.memory.entries.set('roompic.new', 'x');
  await link('roompic.new', BOX);
  await a.db.flush();
  let memory = a.memory;
  const start = async (make) => {
    const s = await again(memory, make);
    await s.small.run();
    await settle(s);
    s.time.pass(GAP_MS);
    await settle(s);
    memory = s.memory;
    return s;
  };
  for (let i = 0; i <= SMALL_TRIES; i++) {
    const s = await start(async () => ({ thumb: `box${i}`, look: BOX }));
    assert.deepEqual([s.calls.length, s.images()], [i < SMALL_TRIES ? 1 : 0, [`box${Math.min(i, SMALL_TRIES - 1)}`]], `start ${i}`);
  }
  memory = a.memory;
  await start(async () => ({ thumb: 'box', look: BOX }));
  const s = await start(good);
  assert.deepEqual([s.images(), s.db.smallPicturesToMake()], [['new-roompic.new'], []], 'the shape ends it');
  s.small.shaped('roompic.new');
  await settle(s);
  const t = await again(s.memory, async () => ({ thumb: 'worse', look: BOX }));
  t.small.shaped('roompic.new');
  await settle(t);
  await t.small.run();
  await settle(t);
  assert.deepEqual(t.images(), ['new-roompic.new'], 'a box never takes the place of a shape');
});

test('small pictures: after an update the list of places does not say that the old kind is done', async () => {
  const a = await oldRooms(1);
  const s = await again(a.memory, good);
  await s.small.run();
  await settle(s);
  // Two more starts, so that the list no longer names the place as one to be read afresh: only then its word counts
  let { memory } = s;
  for (let i = 0; i < 2; i++) {
    const quiet = await opened(new Memory(memory));
    memory = quiet.memory;
  }
  assert.deepEqual(JSON.parse(memory.entries.get('index')).touched, []);
  // what version 2 left behind: its picture, and a list that said "done" about it
  const old = new Memory(memory);
  for (const [name, text] of old.entries) {
    if (name.startsWith('place-')) old.entries.set(name, text.replace(`"v":${SMALL_PICTURE},"from"`, '"v":2,"from"'));
    if (name === 'index') old.entries.set(name, text.replace(`"smallDone":${SMALL_PICTURE}`, '"smallDone":true'));
  }
  assert.match(old.entries.get('index'), /"smallDone":true/);
  const next = await again(old, good);
  await next.small.run();
  await settle(next);
  assert.deepEqual(next.calls, ['roompic.0']);
  assert.equal(next.db.smallPicturesToMake().length, 0, 'once');
});

test('small pictures: when another find becomes the first, the picture is turned to it once, in the same run of the app', async () => {
  const a = await oldRooms(1);
  const [roomId] = a.roomIds;
  const at = (rel, score) => ({
    verdict: 'unsure', score, band: 'look_closer', reasons: [], features: {}, windows: 2, photos: [], direction: { rel, elevation: 0, heading: HEAD },
  });
  const { findIds, photos } = a.db.addFinds(a.placeId, roomId, { scanId: 's', spotKey: 'middle' }, [at(0, 0.9), at(170, 0.8)]);
  await photos;
  await a.db.flush();
  // it shows the first one only: they hang on opposite walls
  const seen = [];
  const s = await again(a.memory, async (id, marks, open) => {
    seen.push([marks[0][0], open]);
    return { thumb: `new-${seen.length}`, look: { ...LOOK, open, marks: marks.map(([r, e], i) => [r, e, ...(i ? [-1, -1] : [0.5, 0.5])]) } };
  });
  await s.db.load(a.placeId);
  const go = async () => { for (let i = 0; i < 4; i++) { await s.small.run(); await settle(s); s.time.pass(GAP_MS); await settle(s); } };
  await go();
  assert.deepEqual(seen, [[0, 2]]);
  s.db.decide(a.placeId, findIds[1], 'confirmed');
  await go();
  assert.deepEqual([seen, s.images()], [[[0, 2], [170, 2]], ['new-2']], 'once, and the one before is deleted');
  s.db.decide(a.placeId, findIds[1], 'notCamera');
  await go();
  assert.deepEqual([seen, s.images()], [[[0, 2], [170, 2], [0, 1]], ['new-3']]);
  await go();
  assert.equal(seen.length, 3, 'and then it is quiet');
});

test('small pictures: failures count once for each start, however often another find becomes the first', async () => {
  const a = await oldRooms(1);
  const at = (rel, score) => ({
    verdict: 'unsure', score, band: 'look_closer', reasons: [], features: {}, windows: 2, photos: [], direction: { rel, elevation: 0, heading: HEAD },
  });
  const { findIds, photos } = a.db.addFinds(a.placeId, a.roomIds[0], { scanId: 's', spotKey: 'middle' }, [at(0, 0.9), at(170, 0.8)]);
  await photos;
  await a.db.flush();
  const box = async (id, marks, open) => ({ thumb: 'box', look: { v: SMALL_PICTURE, from: 'box', again: true, open, marks: marks.map(([r, e]) => [r, e, -1, -1]) } });
  for (const make of [async () => { throw new Error('no'); }, box]) {
    const s = await again(a.memory, make);
    await s.db.load(a.placeId);
    const go = async () => { for (let i = 0; i < 4; i++) { await s.small.run(); await settle(s); s.time.pass(GAP_MS); await settle(s); } };
    await go();
    for (let i = 0; i < 6; i++) {
      s.db.decide(a.placeId, findIds[1], i % 2 ? 'notCamera' : 'confirmed');
      await go();
    }
    assert.ok(s.calls.length > SMALL_TRIES, `${s.calls.length}`);
    assert.equal(s.db.getPlace(a.placeId).rec.rooms[0].thumbTries, 1);
    const next = await again(s.memory, good);
    await next.small.run();
    await settle(next);
    assert.deepEqual([next.calls.length, next.images()], [1, ['new-roompic.0']], 'the next start can still make it');
  }
});

test('small pictures: a report and the background never make two at the same time', async () => {
  let now = 0;
  const make = inTurn(async (id) => {
    assert.equal(++now, 1);
    await null;
    now--;
    if (id === 'bad') throw new Error('no');
    return id;
  });
  const all = await Promise.allSettled([make('a', [], 0), make('bad', [], 0), make('c', [], 0)]);
  assert.deepEqual(all.map((x) => x.value ?? x.reason.message), ['a', 'no', 'c'], 'one that fails stops nobody');
});

test('small pictures: another scan while one is being made: that one is thrown away', async () => {
  const a = await oldRooms(1);
  const s = await again(a.memory, async (id) => {
    s.memory.entries.set('roompic.next', 'x');
    await s.db.linkRoomPicture(a.placeId, a.roomIds[0], 'roompic.next', { scanId: 's', spotKey: 'middle', heading: HEAD }, 'next', LOOK);
    return good(id);
  });
  await s.small.run();
  await settle(s);
  assert.deepEqual([s.thumbs(), s.images()], [['next'], ['next']]);
});
