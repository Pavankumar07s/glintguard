// Round 3 data (src/r3/data): verdicts, the store with crashes at every write, names, dates, reports and wording.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as Copy from '../src/r3/data/copy.ts';
import * as Dates from '../src/r3/data/dates.ts';
import { createDb, UNDO_MS } from '../src/r3/data/db.ts';
import { glintOfCloseUp, glintsOfSweep } from '../src/r3/data/glints.ts';
import * as Rec from '../src/r3/data/records.ts';
import { exportEntries } from '../src/r3/data/exportFiles.ts';
import { hideUnits, reportOfFind, reportOfPlace, toSpec } from '../src/r3/data/report.ts';
import * as V from '../src/r3/data/verdict.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const IST = { name: 'Asia/Kolkata', offsetMin: 330 };
const DAY = 86_400_000;

let serial = 0;
function setup(memory = new Memory(), time = fakeTime()) {
  const db = createDb(memory, { now: time.now, after: time.after, zone: () => IST, newId: () => `x${++serial}` });
  return { db, memory, time };
}
async function opened(memory, time) {
  const s = setup(memory, time);
  await s.db.open();
  await s.db.flush();
  return s;
}

const visit = (key, state = 'todo') => ({ key, state, startedAt: null, endedAt: null, coverage: new Array(72).fill(state === 'done' ? 1 : 0), heading: null });
/** Ends every report. */
const KEEP = 'This is a note, not a certificate. Keep the phone and the original photos.';
const META = { appVersion: '1', phoneModel: 'test' };
const glint = (verdict = 'unsure', score = 0.5, photos = []) => ({
  verdict, score, band: verdict === 'likely' ? 'look_closer' : verdict === 'unsure' ? 'uncertain' : 'none', direction: null, reasons: ['r'], features: null, windows: null, photos,
});
const PAIR = [{ kind: 'torchOn', uri: 'on' }, { kind: 'torchOff', uri: 'off' }];

/** A place with one bedroom and a finished scan. */
function scanned(db, { name = 'Sea View', unit = 'Room 71', type = 'hotel', spots = ['done', 'done', 'done'], finds = [], state = 'done' } = {}) {
  const { placeId, roomIds: [roomId] } = db.createPlace({ type, name, unit, rooms: [{ kind: 'bedroom' }] });
  const scanId = db.startScan(placeId, roomId, { spots: ['middle', 'bed', 'desk'].map((k, i) => visit(k, spots[i])), ...META });
  const found = finds.length ? db.addFinds(placeId, roomId, { scanId, spotKey: 'middle' }, finds) : { findIds: [] };
  if (state !== 'running') db.setScanState(placeId, scanId, state, state === 'paused' ? 'call' : null);
  return { placeId, roomId, scanId, findIds: found.findIds };
}
const recOf = (db, id) => db.getPlace(id).rec;
const statusOf = (db, p) => V.roomStatus(recOf(db, p.placeId), p.roomId);

// ---- verdict ----

test('one that needs a closer look is never folded away, however many there are and whatever its score', async () => {
  const { db } = await opened();
  const g = (score, band) => ({ ...glint('unsure', score), windows: 3, band });
  const p = scanned(db, { finds: [...[0.9, 0.8, 0.7, 0.6, 0.55, 0.5].map((x) => g(x, 'uncertain')), ...[0.1, 0.2, 0.3, 0.4, 0.15, 0.25, 0.35].map((x) => g(x, 'look_closer'))] });
  const main = V.currentFinds(recOf(db, p.placeId), p.roomId).map((f) => f.id);
  const faint = V.fainterFinds(recOf(db, p.placeId), p.roomId).map((f) => f.id);
  assert.deepEqual(main, [9, 12, 8, 11, 7, 10, 6].map((i) => p.findIds[i]), 'the strong ones, the best first');
  assert.deepEqual(faint, [0, 1, 2, 3, 4, 5].map((i) => p.findIds[i]));
});

test('a room full of glints: the five strongest to look at, the rest behind one row, nothing decided is folded', async () => {
  const { db } = await opened();
  const g = (score) => ({ ...glint('unsure', score), windows: 3 });
  const p = scanned(db, { finds: [0.5, 0.9, 0.6, 0.8, 0.7, 0.55, 0.4, 0.3].map(g) });
  const main = () => V.currentFinds(recOf(db, p.placeId), p.roomId).map((f) => f.id);
  const faint = () => V.fainterFinds(recOf(db, p.placeId), p.roomId).map((f) => f.id);
  const ids = (...i) => i.map((k) => p.findIds[k]);
  assert.deepEqual([main(), faint()], [ids(1, 3, 4, 2, 5), ids(0, 6, 7)]);
  assert.equal(statusOf(db, p).unsure, V.MAX_UNSURE);
  db.decide(p.placeId, p.findIds[7], 'confirmed');
  assert.equal(main()[0], p.findIds[7], 'a faint one the user confirmed comes first');
  db.addCloseUp(p.placeId, p.findIds[6], glint('unsure', 0.1));
  assert.ok(main().includes(p.findIds[6]), 'and one that was looked at close up is not folded away');
});

test('a settled glint keeps its place among the five: the number goes down, and what is left is named', async () => {
  const { db } = await opened();
  const g = (score) => ({ ...glint('unsure', score), windows: 3 });
  const p = scanned(db, { finds: [0.9, 0.8, 0.7, 0.6, 0.55, 0.4, 0.3].map(g) });
  const faint = () => V.fainterFinds(recOf(db, p.placeId), p.roomId).map((f) => f.id);
  const rest = [p.findIds[5], p.findIds[6]];
  for (const [i, left] of [[0, 4], [3, 3], [1, 2]]) {
    db.decide(p.placeId, p.findIds[i], 'notCamera');
    assert.deepEqual([statusOf(db, p).unsure, faint()], [left, rest], 'no faint one comes up in its place');
  }
  db.addCloseUp(p.placeId, p.findIds[2], glint('unsure', 0.1));
  assert.deepEqual([statusOf(db, p).unsure, faint()], [2, rest], 'nor for one that was looked at close up');
  db.decide(p.placeId, p.findIds[2], 'notCamera');
  db.decide(p.placeId, p.findIds[4], 'mine');
  assert.deepEqual([statusOf(db, p).unsure, statusOf(db, p).words], [0, Copy.STATUS.fainterLeft(2)]);
  db.decide(p.placeId, p.findIds[0], 'none');
  assert.deepEqual([statusOf(db, p).unsure, faint()], [1, rest], 'taken back: it stands there again');
  db.decide(p.placeId, p.findIds[0], 'notCamera');
  rest.forEach((id) => db.decide(p.placeId, id, 'notCamera'));
  assert.equal(statusOf(db, p).words, Copy.STATUS.nothingLeft);
});

const spot = (id, score, band = 'look_closer', more = {}) => ({ id, score, band, dropped: null, ...more });

test('verdict: only the strongest look_closer of a close-up with 0.85 or more is likely', () => {
  const v = (source, ...s) => Object.fromEntries(V.verdictsOf(source, s));
  assert.deepEqual(v('object', spot(1, 0.85), spot(2, 0.84), spot(3, 0.2, 'uncertain')), { 1: 'likely', 2: 'unsure', 3: 'unsure' });
  assert.deepEqual(v('object', spot(1, 0.95), spot(2, 0.9)), { 1: 'likely', 2: 'unsure' }, 'the second strongest is not');
  assert.deepEqual(v('object', spot(1, 0.849)), { 1: 'unsure' });
  assert.deepEqual(v('object', spot(1, 0.9), spot(2, 0.95, 'uncertain')), { 1: 'unsure', 2: 'unsure' }, 'the strongest is uncertain');
  assert.deepEqual(v('object', spot(1, 0.9), spot(2, 0.9)), { 1: 'likely', 2: 'unsure' }, 'one winner on a tie');
  assert.deepEqual(v('object', spot(1, 0.99, 'ordinary'), spot(2, 0.99, 'look_closer', { dropped: 'moving' }), spot(3, 0.9)), { 3: 'likely' });
  assert.deepEqual(v('room', spot(1, 0.99), spot(2, 0.5, 'uncertain')), { 1: 'unsure', 2: 'unsure' }, 'never likely from a room sweep');
});

test('close-up: fine only when it could be judged; one clean look never clears a likely', () => {
  assert.deepEqual(V.closeUpVerdict({ spots: [], enoughViews: true }), { verdict: 'fine', spotId: null });
  assert.deepEqual(V.closeUpVerdict({ spots: [spot(4, 0.99, 'ordinary')], enoughViews: true }), { verdict: 'fine', spotId: null });
  assert.deepEqual(V.closeUpVerdict({ spots: [], enoughViews: false }), { verdict: null, spotId: null });
  assert.deepEqual(V.closeUpVerdict({ spots: [spot(4, 0.6), spot(5, 0.9)], enoughViews: true }), { verdict: 'likely', spotId: 5 });
  const table = { likely: ['likely', 'likely', 'unsure', 'likely'], unsure: ['likely', 'unsure', 'fine', 'unsure'], fine: ['likely', 'unsure', 'fine', 'fine'] };
  for (const [before, out] of Object.entries(table)) {
    ['likely', 'unsure', 'fine', null].forEach((now, i) => assert.equal(V.afterCloseUp(before, now), out[i], `${before} then ${now}`));
  }
});

test('the user always wins, in words and in the marker', () => {
  for (const verdict of ['likely', 'unsure', 'fine']) {
    const w = (userVerdict) => [V.shownAs({ verdict, userVerdict }), V.findWords({ verdict, userVerdict })];
    assert.deepEqual(w('confirmed'), ['confirmed', 'Confirmed camera']);
    assert.deepEqual(w('notCamera'), ['fine', 'Not a camera']);
    assert.deepEqual(w('mine'), ['fine', 'Yours']);
    assert.deepEqual(w('declared'), ['fine', 'Declared camera']);
    assert.deepEqual(w('none'), [verdict, Copy.FIND_WORDS[verdict]]);
  }
});

test('room status: words and colours in the order of docs/08', async () => {
  const { db } = await opened();
  const s = (o) => { const r = statusOf(db, scanned(db, o)); return [r.tone, r.words]; };
  assert.deepEqual(s({}), ['nothing', 'Nothing found']);
  assert.deepEqual(s({ finds: [glint('unsure'), glint('unsure')] }), ['amber', '2 not sure']);
  assert.deepEqual(s({ finds: [glint('likely', 0.9), glint('unsure')] }), ['orange', '1 to look at, 1 not sure']);
  assert.deepEqual(s({ spots: ['done', 'todo', 'todo'], state: 'paused' }), ['amber', 'Paused by a call, 1 of 3 spots']);
  assert.deepEqual(s({ spots: ['todo', 'todo', 'todo'], state: 'paused' }), ['amber', 'Paused by a call, only just started']);
  assert.deepEqual(s({ spots: ['todo', 'todo', 'todo'] }), ['amber', 'Only just started'], 'a scan that checked nothing found nothing out');
  assert.deepEqual(s({ spots: ['done', 'todo', 'todo'], state: 'running' }), ['amber', '1 of 3 spots']);

  const p = scanned(db, { finds: [glint('likely', 0.9)] });
  db.decide(p.placeId, p.findIds[0], 'confirmed');
  assert.deepEqual([statusOf(db, p).tone, statusOf(db, p).words], ['orange', 'Camera confirmed']);
  db.decide(p.placeId, p.findIds[0], 'mine');
  assert.deepEqual([statusOf(db, p).tone, statusOf(db, p).words], ['nothing', 'Nothing to look at']);
  const empty = db.addRoom(p.placeId, { kind: 'kitchen' });
  assert.equal(V.roomStatus(recOf(db, p.placeId), empty).words, 'Not scanned yet');
});

test('a place that something was turned past at is never overwritten by "nobody stood there"', async () => {
  const { db } = await opened();
  const p = scanned(db, { spots: ['todo', 'todo', 'skipped'] });
  const half = { ...visit('middle', 'todo'), coverage: new Array(72).fill(1).fill(0, 52) };
  db.saveSpot(p.placeId, p.scanId, half);
  const blank = (key) => ({ ...visit(key, 'skipped'), coverage: new Array(72).fill(0) });
  db.saveSpot(p.placeId, p.scanId, blank('middle'));
  db.saveSpot(p.placeId, p.scanId, blank('bed'));
  const { spots } = recOf(db, p.placeId).scans[0];
  assert.deepEqual([spots[0].state, spots[0].coverage, spots[1].state], ['todo', half.coverage, 'skipped']);
});

test('"Nothing found" is not said where something was marked once, or where the torch barely showed', async () => {
  const { db } = await opened();
  const p = scanned(db, { finds: [glint('unsure')] });
  db.addCloseUp(p.placeId, p.findIds[0], glint('fine'));
  assert.deepEqual([statusOf(db, p).tone, statusOf(db, p).words], ['nothing', 'Nothing to look at']);
  const rec = recOf(db, p.placeId);
  assert.equal(Rec.summarise(rec).status.words, 'Nothing to look at');
  assert.deepEqual(reportOfPlace(rec).checks[0][1], 'Nothing to look at, from 3 spots');

  const q = scanned(db, { name: 'Dim' });
  db.saveSpot(q.placeId, q.scanId, { ...visit('bed', 'done'), torchWeak: true });
  assert.deepEqual([statusOf(db, q).tone, statusOf(db, q).words], ['amber', 'The torch barely showed']);
  assert.deepEqual(Rec.summarise(recOf(db, q.placeId)).status, { tone: 'amber', words: 'The torch barely showed' });
  const report = reportOfPlace(recOf(db, q.placeId));
  assert.deepEqual([report.checks[0][1], report.footnote], ['The torch barely showed, from 3 spots', KEEP]);
  const dim = recOf(db, q.placeId);
  const skipped = { ...dim, scans: dim.scans.map((s) => ({ ...s, spots: s.spots.map((v) => (v.key === 'bed' ? { ...visit('bed', 'skipped'), torchWeak: true } : v)) })) };
  assert.equal(V.roomStatus(skipped, q.roomId).words, 'Nothing found', 'a skipped spot is not counted anyway');
});

test('a new scan hides old "not sure" finds but never a confirmed or likely one', async () => {
  const { db, time } = await opened();
  const p = scanned(db, { finds: [glint('likely', 0.9), glint('unsure'), glint('unsure')] });
  db.decide(p.placeId, p.findIds[2], 'confirmed');
  time.pass(DAY);
  const again = db.startScan(p.placeId, p.roomId, { spots: [visit('middle', 'todo')], ...META });
  assert.equal(statusOf(db, p).unsure, 1, 'a scan that has only begun replaces nothing');
  db.saveSpot(p.placeId, again, visit('middle', 'done'));
  db.setScanState(p.placeId, again, 'done', null);
  const s = statusOf(db, p);
  assert.deepEqual([s.confirmed, s.look, s.unsure], [1, 1, 0]);
  assert.deepEqual(V.currentFinds(recOf(db, p.placeId), p.roomId).map((f) => f.id), [p.findIds[2], p.findIds[0]]);
});

test('finds are sorted: confirmed, likely, not sure, fine, and the strongest first', () => {
  const f = (id, verdict, userVerdict = 'none', at = 0) => ({ id, verdict, userVerdict, at });
  const score = { a: 0.1, b: 0.9, c: 0.2, d: 0.4, e: 0.9 };
  const out = V.sortFinds([f('a', 'fine'), f('b', 'unsure'), f('c', 'unsure', 'confirmed'), f('d', 'unsure'), f('e', 'likely')], (id) => score[id]);
  assert.deepEqual(out.map((x) => x.id), ['c', 'e', 'b', 'd', 'a']);
});

test('place status counts rooms left and never hides a find', () => {
  const r = (o) => ({ confirmed: 0, look: 0, unsure: 0, unfinished: false, scannedAt: 1, ...o });
  const w = (...rooms) => V.placeStatus(rooms.map(r)).words;
  assert.equal(w(), 'Not scanned yet');
  assert.equal(w({ scannedAt: null }), 'Not scanned yet');
  assert.equal(w({}, { scannedAt: null }), '1 room left');
  assert.equal(w({}, { scannedAt: null }, { unfinished: true }), '2 rooms left');
  assert.equal(w({}, {}), 'Nothing found');
  assert.equal(w({}, { unsure: 2 }), '2 not sure');
  assert.equal(w({ look: 1 }, { look: 2, unsure: 1 }), '3 to look at');
  assert.equal(w({ look: 1 }, { confirmed: 1 }), 'Camera confirmed');
});

// ---- native results ----

const features = { torchGain: 1 };
const roomSpot = (id, rel, score = 0.9) => ({
  id, relBearing: rel, bearing: 0, elevation: 5, score, band: 'look_closer', windows: 2, lookWindows: 2, features, reasons: ['a'], cropLit: 'lit', cropUnlit: null,
});

test('a sweep gives "Not sure" finds with a direction from the spot’s 0', () => {
  const r = { spots: [roomSpot(0, 170), roomSpot(1, -20)] };
  const h = { bearing: 100, session: 's:1' };
  assert.deepEqual(glintsOfSweep(r, h).map((g) => [g.verdict, g.direction.rel]), [['unsure', 170], ['unsure', -20]]);
  assert.deepEqual(glintsOfSweep(r, h)[0].photos, [{ kind: 'torchOn', uri: 'lit' }]);
  const spot0 = { bearing: 60, session: 's:1' };
  assert.deepEqual(glintsOfSweep(r, h, spot0).map((g) => g.direction.rel), [-150, 20], 'the second sweep of a spot');
  assert.deepEqual(glintsOfSweep(r, h, { bearing: 60, session: 'old:1' })[0].direction, { rel: 170, elevation: 5, heading: h });
});

test('a close-up gives one answer, or none when it could not be judged', () => {
  const a = { overview: 'wide', enoughViews: true, spots: [{ id: 7, score: 0.91, band: 'look_closer', dropped: null, reasons: ['x'], features, cropLit: 'a', cropUnlit: 'b' }] };
  const g = glintOfCloseUp(a);
  assert.deepEqual([g.verdict, g.score, g.photos.map((p) => p.kind)], ['likely', 0.91, ['torchOn', 'torchOff', 'closeUp']]);
  assert.equal(glintOfCloseUp({ ...a, spots: [] }).verdict, 'fine');
  assert.equal(glintOfCloseUp({ ...a, enoughViews: false }), null);
});

// ---- the store ----

test('a new user starts with nothing', async () => {
  const { db, memory } = await opened();
  assert.deepEqual(db.getPlaces(), { state: 'ready', places: [], saveError: null, photosLost: 0 });
  assert.equal(memory.entries.size, 0, 'and nothing is written');
  assert.equal(db.getPlace('nope').state, 'missing');
});

test('before it is open nothing can be changed or lost', async () => {
  const { db } = setup();
  assert.equal(db.createPlace({ type: 'hotel', name: 'A', rooms: [] }), null);
  assert.equal(db.getPlaces().state, 'loading');
  assert.equal(db.getPlace('x').state, 'loading');
});

test('everything is there after a restart, and lists come from the index alone', async () => {
  const { db, memory } = await opened();
  const p = scanned(db, { finds: [glint('likely', 0.9, PAIR)] });
  const caseId = db.decide(p.placeId, p.findIds[0], 'confirmed');
  db.setStep(p.placeId, caseId, 2, true);
  db.setPoliceRef(p.placeId, caseId, ' KA-1 ');
  assert.equal(await db.flush(), true);
  const before = recOf(db, p.placeId);

  const again = setup(new Memory(memory));
  // the first start after changes looks at the changed places again
  await again.db.open();
  await again.db.flush();
  assert.deepEqual(again.db.getPlaces().places[0].status, { tone: 'orange', words: 'Camera confirmed' });
  await again.db.load(p.placeId);
  assert.deepEqual(recOf(again.db, p.placeId), before);
  assert.deepEqual(before.cases[0].steps, [false, false, true, false, false]);
  assert.equal(before.cases[0].policeRef, 'KA-1');

  const third = setup(new Memory(again.memory));
  const read = [];
  third.memory.fail = (op, name) => { if (op === 'read') read.push(name); return null; };
  await third.db.open();
  await third.db.flush();
  assert.deepEqual(read, ['index'], 'nothing was touched, so no place is opened');
  assert.equal(third.db.getPlaces().places[0].name, 'Sea View');
  assert.equal(third.db.getPlace(p.placeId).state, 'loading');
});

test('snapshots keep their identity until something changes', async () => {
  const { db } = await opened();
  const p = scanned(db);
  assert.equal(db.getPlaces(), db.getPlaces());
  const a = db.getPlace(p.placeId);
  assert.equal(db.getPlace(p.placeId), a);
  const other = scanned(db, { name: 'Other' });
  assert.equal(db.getPlace(p.placeId), a, 'another place changed');
  let calls = 0;
  const off = db.subscribe(() => calls++);
  db.renameFind(other.placeId, 'no such find', 'x');
  // the row of a place in the list is drawn again only when that place changed
  const row = (id) => db.getPlaces().places.find((x) => x.id === id);
  const [mine, others] = [row(p.placeId), row(other.placeId)];
  db.updateRoom(p.placeId, p.roomId, { name: 'Loft' });
  assert.equal(row(other.placeId), others);
  assert.notEqual(row(p.placeId), mine);
  assert.equal(row(p.placeId).rooms[0].name, 'Loft');
  assert.notEqual(db.getPlace(p.placeId), a);
  assert.ok(calls > 0);
  off();
});

test('photos are linked to their find, and a full phone keeps the find', async () => {
  const { db, memory } = await opened();
  const p = scanned(db);
  const a = db.addFinds(p.placeId, p.roomId, { scanId: p.scanId, spotKey: 'middle' }, [glint('unsure', 0.5, PAIR)]);
  assert.equal(await a.photos, true);
  let v = Rec.findView(recOf(db, p.placeId), a.findIds[0]);
  assert.deepEqual([v.torchOn.sha256, v.torchOff.sha256], ['sha-on', 'sha-off']);

  memory.fail = (op) => (op === 'putImage' ? 'E_VAULT_FULL' : null);
  const b = db.addFinds(p.placeId, p.roomId, { scanId: p.scanId, spotKey: 'bed' }, [glint('unsure', 0.5, PAIR)]);
  assert.equal(await b.photos, false);
  assert.equal(db.getPlaces().saveError, 'full');
  v = Rec.findView(recOf(db, p.placeId), b.findIds[0]);
  assert.equal(v.torchOn, null);
  assert.equal(v.find.label, 'Glint 2');
});

test('photos that could not be stored are kept, and stored by "Try again" or by the next save', async () => {
  for (const how of ['retry', 'next save']) {
    const { db, memory } = await opened();
    const p = scanned(db);
    await db.flush();
    memory.fail = (op) => (op === 'putImage' ? 'E_VAULT_FULL' : null);
    const a = db.addFinds(p.placeId, p.roomId, { scanId: p.scanId, spotKey: 'middle' }, [glint('unsure', 0.5, PAIR)]);
    assert.equal(await a.photos, false);
    assert.equal(await db.flush(), false);
    db.updatePlace(p.placeId, { name: 'Hill View' }); // the place fits, the photos still don't
    assert.equal(await db.flush(), false);
    assert.equal(db.getPlaces().saveError, 'full', `${how}: not cleared while photos wait`);
    assert.equal(await db.retry(), false);
    memory.fail = () => null;
    if (how === 'retry') assert.equal(await db.retry(), true);
    else {
      db.updatePlace(p.placeId, { name: 'Lake View' });
      assert.equal(await db.flush(), true);
    }
    assert.deepEqual([db.getPlaces().saveError, db.getPlaces().photosLost], [null, 0]);
    const t = await opened(new Memory(memory));
    await t.db.load(p.placeId);
    const v = Rec.findView(recOf(t.db, p.placeId), a.findIds[0]);
    assert.deepEqual([v.torchOn.sha256, v.torchOff.sha256, t.memory.images.size], ['sha-on', 'sha-off', 2], how);
  }
});

test('waiting photos follow their room to another place, and go with a find that is gone', async () => {
  const { db, memory } = await opened();
  const [a, b] = [scanned(db, { name: 'A' }), scanned(db, { name: 'B' })];
  await db.flush();
  memory.fail = (op) => (op === 'putImage' ? 'E_VAULT_FULL' : null);
  const f = db.addFinds(a.placeId, a.roomId, { scanId: a.scanId, spotKey: 'middle' }, [glint('unsure', 0.5, PAIR)]);
  const g = db.addFinds(b.placeId, b.roomId, { scanId: b.scanId, spotKey: 'middle' }, [glint('unsure', 0.5, PAIR)]);
  await Promise.all([f.photos, g.photos]);
  assert.equal(await db.moveRoom(a.placeId, a.roomId, b.placeId), true);
  db.discardScan(b.placeId, b.scanId);
  memory.fail = () => null;
  assert.equal(await db.retry(), true);
  assert.deepEqual([Rec.findView(recOf(db, b.placeId), f.findIds[0]).photos.length, recOf(db, b.placeId).photos.length, memory.images.size], [2, 2, 2]);
});

test('a photo that is given up is told as lost, not as something to try again', async () => {
  const { db, memory } = await opened();
  const p = scanned(db);
  await db.flush();
  memory.fail = (op) => (op === 'putImage' ? 'E_VAULT_IMAGE' : null);
  assert.equal(await db.addPhoto(p.placeId, { roomId: p.roomId, findId: null, kind: 'wide', uri: 'x' }), null);
  assert.deepEqual([db.getPlaces().saveError, db.getPlaces().photosLost], [null, 1]);
  memory.fail = (op) => (op === 'putImage' ? 'E_VAULT_FULL' : null);
  const big = 'x'.repeat(13_000_000);
  for (let i = 0; i < 2; i++) await db.addPhoto(p.placeId, { roomId: p.roomId, findId: null, kind: 'wide', uri: big });
  assert.deepEqual([db.getPlaces().saveError, db.getPlaces().photosLost], ['full', 2], 'the first waits, there is no room for the second');
  memory.fail = () => null;
  assert.equal(await db.retry(), true);
  assert.equal(recOf(db, p.placeId).photos.length, 1);
});

test('a failed save is shown, kept, and written with the next one or by "Try again"', async () => {
  const { db, memory } = await opened();
  const p = scanned(db);
  await db.flush();
  memory.fail = (op) => (op === 'write' ? 'E_VAULT_FULL' : null);
  db.updatePlace(p.placeId, { name: 'Hill View' });
  assert.equal(await db.flush(), false);
  assert.equal(db.getPlaces().saveError, 'full');
  assert.equal(recOf(db, p.placeId).place.name, 'Hill View', 'still there for the user');
  assert.equal(await db.retry(), false);
  memory.fail = () => null;
  assert.equal(await db.retry(), true);
  assert.equal(db.getPlaces().saveError, null);
  assert.match(memory.entries.get(`place-${p.placeId}`), /Hill View/);
});

test('one damaged place never takes the others with it, and is never written to', async () => {
  const { db, memory } = await opened();
  const [a, b, c] = ['A', 'B', 'C'].map((name) => scanned(db, { name, finds: [glint('unsure', 0.5, PAIR)] }));
  await db.flush();
  const kept = memory.entries.get(`place-${b.placeId}`);
  for (const [what, harm] of [
    ['can’t be opened', (m) => m.broken.add(`place-${b.placeId}`)],
    ['cut off', (m) => m.entries.set(`place-${b.placeId}`, kept.slice(0, 50))],
    ['another place', (m) => m.entries.set(`place-${b.placeId}`, memory.entries.get(`place-${a.placeId}`))],
    ['no index either', (m) => { m.broken.add(`place-${b.placeId}`); m.broken.add('index'); }],
  ]) {
    const m = new Memory(memory);
    harm(m);
    const text = m.entries.get(`place-${b.placeId}`);
    const s = await opened(m);
    for (const x of [a, b, c]) await s.db.load(x.placeId);
    assert.equal(s.db.getPlaces().places.length, 3, what);
    assert.equal(s.db.getPlace(b.placeId).state, 'damaged', what);
    assert.equal(s.db.getPlaces().places.find((x) => x.id === b.placeId).problem, 'damaged', what);
    assert.equal(recOf(s.db, a.placeId).place.name, 'A', what);
    assert.equal(s.db.updatePlace(b.placeId, { name: 'X' }), false, what);
    assert.equal(s.db.updatePlace(c.placeId, { name: 'C2' }), true, what);
    assert.equal(await s.db.flush(), true, what);
    assert.equal(m.entries.get(`place-${b.placeId}`), text, `${what}: left as it is`);
    assert.equal(m.images.size, 6, `${what}: no picture is lost`);
  }
});

test('a damaged place comes back when it can be read again, and can be deleted with its pictures', async () => {
  const { db, memory } = await opened();
  const p = scanned(db, { finds: [glint('unsure', 0.5, PAIR)] });
  await db.flush();
  memory.broken.add(`place-${p.placeId}`);
  const s = await opened(new Memory(memory));
  s.memory.broken.add(`place-${p.placeId}`);
  const t = setup(new Memory(memory));
  t.memory.broken.add(`place-${p.placeId}`);
  await t.db.open();
  assert.equal(t.db.getPlace(p.placeId).state, 'damaged');
  t.memory.broken.clear();
  await t.db.load(p.placeId);
  assert.equal(t.db.getPlace(p.placeId).state, 'ready');

  const u = setup(new Memory(memory));
  u.memory.broken.add(`place-${p.placeId}`);
  await u.db.open();
  await u.db.deletePlace(p.placeId).finish();
  assert.deepEqual([u.memory.images.size, [...u.memory.entries.keys()]], [0, ['index']]);
});

test('when the storage can’t be listed it says failed, not empty, and can try again', async () => {
  const { db, memory } = await opened();
  scanned(db);
  await db.flush();
  const s = setup(new Memory(memory));
  s.memory.fail = (op) => (op === 'list' ? 'E_VAULT_IO' : null);
  await s.db.open();
  assert.equal(s.db.getPlaces().state, 'failed');
  assert.equal(s.db.createPlace({ type: 'hotel', name: 'A', rooms: [] }), null);
  s.memory.fail = () => null;
  await s.db.open();
  assert.deepEqual([s.db.getPlaces().state, s.db.getPlaces().places.length], ['ready', 1]);
});

test('versions: older ones are brought up step by step, newer ones are left alone', async () => {
  const place = { id: 'p1', name: 'N' };
  const lists = { rooms: [], scans: [], finds: [], observations: [], photos: [], cases: [], reports: [] };
  const steps = { 1: (r) => ({ ...r, place: { ...r.place, name: `${r.place.name}2` } }), 2: (r) => ({ ...r, added: true }) };
  const parse = (v, schema = 3) => Rec.parseRecord(JSON.stringify({ v, place, ...lists }), 'p1', steps, schema);
  assert.deepEqual([parse(1).v, parse(1).place.name, parse(1).added], [3, 'N2', true]);
  assert.deepEqual([parse(2).place.name, parse(2).added], ['N', true]);
  assert.equal(parse(4), 'newer');
  assert.equal(parse(0), 'damaged', 'no step from 0');
  assert.equal(Rec.parseRecord(JSON.stringify({ v: 1, place, ...lists }), 'p1', { 1: () => { throw new Error('bug'); } }, 2), 'damaged');
  assert.equal(Rec.parseRecord('null', 'p1'), 'damaged');
  for (let v = 1; v < Rec.SCHEMA; v++) assert.equal(typeof Rec.MIGRATIONS[v], 'function', `a step from ${v}`);

  const { db, memory } = await opened();
  const p = scanned(db);
  await db.flush();
  const newer = JSON.stringify({ ...recOf(db, p.placeId), v: 99 });
  memory.entries.set(`place-${p.placeId}`, newer);
  const s = await opened(new Memory(memory));
  assert.equal(s.db.getPlace(p.placeId).state, 'newer');
  assert.equal(s.memory.entries.get(`place-${p.placeId}`), newer);
});

test('delete: hidden at once, undo for 5 s, then really gone', async () => {
  for (const kind of ['place', 'room', 'photo']) {
    const { db, memory, time } = await opened();
    const p = scanned(db, { finds: [glint('unsure', 0.5, PAIR)] });
    const bath = db.addRoom(p.placeId, { kind: 'bathroom' });
    await db.setRoomPicture(p.placeId, p.roomId, 'room');
    await db.flush();
    const before = recOf(db, p.placeId);
    const del = () => (kind === 'place' ? db.deletePlace(p.placeId) : kind === 'room' ? db.deleteRoom(p.placeId, p.roomId) : db.deletePhoto(p.placeId, before.photos[0].id));
    const hidden = () => (kind === 'place' ? db.getPlaces().places.length === 0 && db.getPlace(p.placeId).state === 'missing'
      : kind === 'room' ? recOf(db, p.placeId).rooms.length === 1 && recOf(db, p.placeId).finds.length === 0 : recOf(db, p.placeId).photos.length === 1);

    const d = del();
    assert.ok(hidden(), kind);
    time.pass(4900);
    assert.equal(d.undo(), true);
    await db.flush();
    assert.deepEqual(recOf(db, p.placeId), before, `${kind}: exactly as before`);
    assert.equal(d.undo(), false, 'only once');
    time.pass(60_000);
    await db.flush();
    assert.deepEqual(recOf(db, p.placeId), before);
    assert.equal(memory.images.size, 3);

    const e = del();
    time.pass(UNDO_MS);
    assert.equal(e.undo(), false, 'too late');
    await db.flush();
    assert.ok(hidden(), kind);
    assert.equal(memory.images.size, { place: 0, room: 0, photo: 2 }[kind], `${kind}: pictures too`);
    assert.deepEqual([...memory.entries.keys()].filter((n) => n.startsWith('trash')), []);
    if (kind === 'photo') assert.equal(recOf(db, p.placeId).observations[0].torchOnPhotoId, null);
    if (kind !== 'place') assert.ok(recOf(db, p.placeId).rooms.some((r) => r.id === bath));
  }
});

test('deleting the only room deletes the place, and undo brings both back', async () => {
  const { db } = await opened();
  const p = scanned(db);
  const d = db.deleteRoom(p.placeId, p.roomId);
  assert.equal(db.getPlaces().places.length, 0);
  assert.equal(d.undo(), true);
  assert.equal(db.getPlaces().places[0].rooms.length, 1);
  assert.equal(db.deleteRoom(p.placeId, 'nope'), null);
});

test('deleting a photo takes its blurred copy or its original with it', async () => {
  const { db, memory } = await opened();
  const p = scanned(db, { finds: [glint('unsure')] });
  const findId = p.findIds[0];
  const original = await db.addPhoto(p.placeId, { roomId: p.roomId, findId, kind: 'wide', uri: 'o' });
  const copy = await db.addPhoto(p.placeId, { roomId: p.roomId, findId, kind: 'wide', uri: 'b', blurredFrom: original });
  await db.deletePhoto(p.placeId, copy).finish();
  assert.deepEqual([recOf(db, p.placeId).photos, memory.images.size], [[], 0]);
});

test('changes made during the 5 s are kept', async () => {
  const { db, time } = await opened();
  const p = scanned(db);
  const bath = db.addRoom(p.placeId, { kind: 'bathroom' });
  db.deleteRoom(p.placeId, bath);
  db.updateRoom(p.placeId, p.roomId, { name: 'Loft' });
  time.pass(UNDO_MS);
  await db.flush();
  assert.deepEqual(recOf(db, p.placeId).rooms.map((r) => r.name), ['Loft']);
});

/** The app killed after every single write of `act`: opens what was left each time and checks it. */
async function killedEverywhere(prepare, act, check) {
  const s = await opened();
  const ctx = await prepare(s);
  await s.db.flush();
  s.memory.history = [{ entries: new Map(s.memory.entries), images: new Map(s.memory.images), n: s.memory.n, op: 'before' }];
  await act(s, ctx);
  await s.db.flush();
  const { history } = s.memory;
  assert.ok(history.length > 2, 'something was written');
  for (const [i, h] of history.entries()) {
    const label = `killed after step ${i} (${h.op} ${h.name ?? ''})`;
    const t = await opened(new Memory(h));
    for (const p of t.db.getPlaces().places) await t.db.load(p.id);
    await t.db.flush();
    // no picture without a place, no place without its pictures, no half-finished work left
    const used = t.db.getPlaces().places.flatMap((p) => Rec.picturesOf(recOf(t.db, p.id)));
    for (const id of used) assert.ok(t.memory.images.has(id), `${label}: picture ${id} is gone`);
    const loose = [...t.memory.images.keys()].filter((id) => !used.includes(id));
    // one picture can be cut off between the vault storing it and its name being written down
    assert.ok(loose.length <= (h.op === 'putImage' ? 1 : 0), `${label}: pictures left behind ${loose}`);
    assert.deepEqual([...t.memory.entries.keys()].filter((n) => /^(trash|move)-/.test(n)), [], label);
    assert.ok(t.db.getPlaces().places.every((p) => !p.problem), label);
    check(t, ctx, label, i, history.length);
  }
}

test('killed during a delete: the delete is finished on the next start', async () => {
  for (const kind of ['place', 'room', 'photo']) {
    await killedEverywhere(
      async ({ db }) => {
        const p = scanned(db, { finds: [glint('unsure', 0.5, PAIR)] });
        db.addRoom(p.placeId, { kind: 'bathroom' });
        const other = scanned(db, { name: 'Other', finds: [glint('unsure', 0.5, PAIR)] });
        await db.flush();
        return { ...p, other };
      },
      async ({ db, time }, p) => {
        if (kind === 'place') db.deletePlace(p.placeId);
        if (kind === 'room') db.deleteRoom(p.placeId, p.roomId);
        if (kind === 'photo') db.deletePhoto(p.placeId, recOf(db, p.placeId).photos[0].id);
        time.pass(UNDO_MS);
      },
      ({ db }, p, label, i) => {
        assert.equal(recOf(db, p.other.placeId).photos.length, 2, label);
        if (i === 0) return;
        if (kind === 'place') assert.equal(db.getPlace(p.placeId).state, 'missing', label);
        if (kind === 'room') assert.equal(recOf(db, p.placeId).rooms.length, 1, label);
        if (kind === 'photo') assert.equal(recOf(db, p.placeId).photos.length, 1, label);
      },
    );
  }
});

test('killed during a move: the room, its photos and its case are in exactly one place', async () => {
  await killedEverywhere(
    async ({ db }) => {
      const a = scanned(db, { name: 'A', finds: [glint('likely', 0.9, PAIR)] });
      db.addRoom(a.placeId, { kind: 'bathroom' });
      const caseId = db.decide(a.placeId, a.findIds[0], 'confirmed');
      db.addReport(a.placeId, { kind: 'find', caseId, findId: a.findIds[0], hidesUnit: false, replacesReportId: null });
      const b = scanned(db, { name: 'B' });
      await db.setRoomPicture(a.placeId, a.roomId, 'room');
      return { a, b };
    },
    async ({ db }, { a, b }) => assert.equal(await db.moveRoom(a.placeId, a.roomId, b.placeId), true),
    ({ db }, { a, b }, label) => {
      const homes = [a, b].map((p) => recOf(db, p.placeId)).filter((r) => r.rooms.some((x) => x.id === a.roomId));
      assert.equal(homes.length, 1, label);
      const [h] = homes;
      const find = Rec.findView(h, a.findIds[0]);
      assert.deepEqual([find.photos.length, find.case.steps.length, h.reports.length, h.scans.filter((s) => s.roomId === a.roomId).length], [2, 5, 1, 1], label);
      assert.equal(find.room.pictureId !== null, true, label);
      const other = [a, b].map((p) => recOf(db, p.placeId)).find((r) => r !== h);
      assert.deepEqual([other.finds.length, other.cases.length, other.reports.length, other.photos.length], [0, 0, 0, 0], label);
    },
  );
});

test('killed during a scan: finds are kept, the scan is paused and can be carried on', async () => {
  await killedEverywhere(
    async ({ db }) => scanned(db, { spots: ['todo', 'todo', 'todo'], state: 'running' }),
    async ({ db }, p) => {
      db.startSpot(p.placeId, p.scanId, 'middle');
      db.saveSpot(p.placeId, p.scanId, visit('middle', 'done'));
      const f = db.addFinds(p.placeId, p.roomId, { scanId: p.scanId, spotKey: 'middle' }, [glint('unsure', 0.5, PAIR)]);
      await f.photos;
    },
    ({ db }, p, label, i, n) => {
      const v = Rec.roomView(recOf(db, p.placeId), p.roomId);
      assert.deepEqual([v.openScan.state, v.openScan.pausedWhy], ['paused', 'closed'], label);
      if (i === n - 1) assert.deepEqual([v.finds.length, v.status.spotsDone, v.photos.length], [1, 1, 2], label);
    },
  );
});

test('one write fails, whichever it is: after "Try again" or a restart nothing is lost', async () => {
  for (const act of ['move', 'delete', 'photo']) {
    for (let k = 0; k < 40; k++) {
      const { db, memory, time } = await opened();
      const a = scanned(db, { name: 'A', finds: [glint('likely', 0.9, PAIR)] });
      db.addRoom(a.placeId, { kind: 'bathroom' });
      const b = scanned(db, { name: 'B', finds: [glint('unsure', 0.5, PAIR)] });
      await db.flush();
      let n = 0;
      let hit = false;
      memory.fail = (op) => (op !== 'read' && op !== 'list' && n++ === k ? ((hit = true), 'E_VAULT_IO') : null);
      if (act === 'move') await db.moveRoom(a.placeId, a.roomId, b.placeId);
      if (act === 'delete') { db.deleteRoom(a.placeId, a.roomId); time.pass(UNDO_MS); }
      if (act === 'photo') await db.addPhoto(a.placeId, { roomId: a.roomId, findId: a.findIds[0], kind: 'wide', uri: 'w' });
      await db.flush();
      memory.fail = () => null;
      const withRetry = k % 2 === 0;
      if (withRetry) await db.retry();
      const t = await opened(new Memory(memory));
      const label = `${act}, write ${k}${withRetry ? ', try again' : ''}`;
      const recs = [];
      for (const p of t.db.getPlaces().places) recs.push(await t.db.load(p.id));
      await t.db.flush();
      const used = recs.flatMap(Rec.picturesOf);
      for (const id of used) assert.ok(t.memory.images.has(id), `${label}: picture ${id} is gone`);
      assert.deepEqual([...t.memory.images.keys()].filter((id) => !used.includes(id)), [], label);
      const homes = recs.filter((x) => x.rooms.some((y) => y.id === a.roomId));
      // the only delete that may be forgotten is one whose note could not be written before the app was closed
      if (act !== 'delete') assert.equal(homes.length, 1, label);
      else assert.equal(homes.length, 0, label);
      if (act !== 'delete') assert.ok(homes[0].photos.filter((p) => p.findId === a.findIds[0]).length >= 2, label);
      assert.ok(recs.find((x) => x.place.id === b.placeId).photos.length >= 2, label);
      assert.deepEqual([...t.memory.entries.keys()].filter((x) => /^(trash|move)-/.test(x)), [], label);
      if (!hit) break;
    }
  }
});

test('moving: what can’t be saved goes back; the last room takes its place along', async () => {
  const { db, memory } = await opened();
  const a = scanned(db, { name: 'A', finds: [glint('unsure', 0.5, PAIR)] });
  const b = scanned(db, { name: 'B' });
  await db.flush();
  memory.fail = (op, name) => (op === 'write' && name === `place-${b.placeId}` ? 'E_VAULT_FULL' : null);
  assert.equal(await db.moveRoom(a.placeId, a.roomId, b.placeId), false);
  assert.deepEqual([recOf(db, a.placeId).finds.length, recOf(db, b.placeId).rooms.length], [1, 1]);
  memory.fail = () => null;
  assert.equal(await db.moveRoom(a.placeId, a.roomId, b.placeId), true);
  assert.equal(db.getPlace(a.placeId).state, 'missing', 'no empty place is left');
  assert.equal(memory.images.size, 2, 'the pictures moved along');
  assert.equal(await db.moveRoom(b.placeId, a.roomId, b.placeId), false);
  assert.equal(await db.moveRoom(b.placeId, a.roomId, 'nope'), false);
});

test('a photo deleted just before a move does not come back', async () => {
  const { db } = await opened();
  const a = scanned(db, { name: 'A', finds: [glint('unsure', 0.5, PAIR)] });
  const b = scanned(db, { name: 'B' });
  await db.flush();
  db.deletePhoto(a.placeId, recOf(db, a.placeId).photos[0].id);
  await db.moveRoom(a.placeId, a.roomId, b.placeId);
  assert.equal(recOf(db, b.placeId).photos.length, 1);
});

test('discard: the scan and its finds go, what the user decided stays', async () => {
  const { db, memory } = await opened();
  const p = scanned(db, { finds: [glint('unsure', 0.5, PAIR), glint('likely', 0.9)], state: 'running' });
  await db.flush();
  db.decide(p.placeId, p.findIds[1], 'confirmed');
  db.discardScan(p.placeId, p.scanId);
  await db.flush();
  const rec = recOf(db, p.placeId);
  assert.deepEqual([rec.scans.length, rec.finds.map((f) => f.id), memory.images.size], [0, [p.findIds[1]], 0]);
});

test('"Keep scans for" removes only old scans with nothing found', async () => {
  const { db, memory, time } = await opened();
  const clean = scanned(db, { name: 'Clean' });
  const unsure = scanned(db, { name: 'Unsure', finds: [glint('unsure', 0.5, PAIR)] });
  const fine = scanned(db, { name: 'Fine', finds: [glint('fine', 0, PAIR)] });
  const cam = scanned(db, { name: 'Camera', finds: [glint('unsure')] });
  db.decide(cam.placeId, cam.findIds[0], 'confirmed');
  const openCase = scanned(db, { name: 'Open case', finds: [glint('unsure')] });
  db.decide(openCase.placeId, openCase.findIds[0], 'confirmed');
  db.decide(openCase.placeId, openCase.findIds[0], 'notCamera'); // the case is still open
  const running = scanned(db, { name: 'Running', state: 'running' });
  const half = scanned(db, { name: 'Half' });
  db.addRoom(half.placeId, { kind: 'kitchen' });
  time.pass(8 * DAY);
  const recent = scanned(db, { name: 'Recent' });
  const scanLater = db.startScan(half.placeId, half.roomId, { spots: [visit('middle', 'done')], ...META });
  db.setScanState(half.placeId, scanLater, 'done', null);
  await db.flush();
  assert.equal(await db.cleanUp('always'), 0);
  assert.equal(await db.cleanUp(30), 0);
  assert.equal(await db.cleanUp(7), 3);
  await db.flush();
  assert.deepEqual(db.getPlaces().places.map((p) => p.name).sort(), ['Camera', 'Half', 'Open case', 'Recent', 'Running', 'Unsure']);
  assert.deepEqual(recOf(db, half.placeId).scans.map((s) => s.id), [scanLater]);
  assert.equal(recOf(db, half.placeId).rooms.length, 2, 'a room still to scan stays');
  assert.equal(memory.images.size, 2);
  for (const x of [clean, fine]) assert.equal(memory.entries.has(`place-${x.placeId}`), false);
  time.set(time.now() - 400 * DAY); // the clock was put back
  assert.equal(await db.cleanUp(7), 0);
  assert.ok(running && recent && unsure);
});

test('delete every scan: nothing is left, and nothing that was still being written comes back', async () => {
  const { db, memory, time } = await opened();
  const p = scanned(db, { finds: [glint('unsure', 0.5, PAIR)] });
  scanned(db, { name: 'Two' });
  db.deletePlace(p.placeId);
  assert.equal(await db.wipe(), true);
  time.pass(60_000);
  await db.flush();
  assert.deepEqual([memory.entries.size, memory.images.size, db.getPlaces().places.length, db.getPlaces().state], [0, 0, 0, 'ready']);
  assert.ok(db.createPlace({ type: 'house', name: 'New start', rooms: [] }));

  await db.flush();
  memory.fail = (op) => (op === 'wipe' ? 'E_VAULT_IO' : null);
  assert.equal(await db.wipe(), false);
  assert.deepEqual(db.getPlaces().places.map((x) => x.name), ['New start'], 'it shows what is still there');
});

test('places: names, another stay, changed rooms', async () => {
  const { db, time } = await opened();
  const first = scanned(db, { name: 'Hôtel Mer', unit: 'Room 71' });
  time.pass(DAY);
  const second = scanned(db, { name: 'hotel mer', unit: 'Room 90' });
  const house = scanned(db, { name: 'Hôtel Mer', type: 'house', unit: '' });
  const sum = (p) => db.getPlaces().places.find((x) => x.id === p.placeId);
  assert.deepEqual([sum(first).previousStayId, sum(second).previousStayId, sum(house).previousStayId], [null, first.placeId, null]);
  assert.equal(db.createPlace({ type: 'hotel', name: '  ', rooms: [] }) && db.getPlaces().places.at(-1).name, 'New place');
  db.updatePlace(second.placeId, { name: '   ' });
  assert.equal(sum(second).name, 'hotel mer', 'an empty name keeps the old one');

  const ids = db.changeUnit(second.placeId, 'Room 95');
  const rec = recOf(db, second.placeId);
  assert.deepEqual(rec.rooms.map((r) => [r.name, r.unit]), [['Bedroom', 'Room 90'], ['Bedroom', 'Room 95'], ['Bathroom', 'Room 95']]);
  assert.equal(rec.place.unit, 'Room 95');
  assert.equal(ids.length, 2);
  assert.equal(db.changeUnit(second.placeId, ' '), null);
});

test('names: one line, 40 characters, whole emoji, no hidden direction marks', () => {
  assert.equal(Rec.cleanName('  Kids’\n room\u202e '), 'Kids’ room');
  assert.equal(Rec.cleanName('शयनकक्ष'), 'शयनकक्ष');
  assert.equal(Array.from(Rec.cleanName('ab'.repeat(100))).length, 40);
  const family = '👨‍👩‍👧‍👦';
  for (let n = 34; n <= 41; n++) {
    const out = Rec.cleanName('a'.repeat(n) + family + 'b');
    assert.ok(out === 'a'.repeat(n) || out === 'a'.repeat(40) || out.startsWith('a'.repeat(n) + family), `${n}: ${out}`);
  }
  assert.equal(Rec.cleanName('👍🏽'.repeat(30)), '👍🏽'.repeat(20));
});

test('lists: search and the current place', async () => {
  const { db, time } = await opened();
  const old = scanned(db, { name: 'Café Blå', unit: 'Room 71' });
  time.pass(3 * DAY);
  const now = scanned(db, { name: 'Garden', unit: '' });
  const never = db.createPlace({ type: 'house', name: 'Later', rooms: [{ kind: 'kitchen', floor: 'Upstairs' }] });
  const { places } = db.getPlaces();
  const find = (q) => Rec.searchPlaces(places, q).map((p) => p.id);
  assert.deepEqual(find('cafe bla'), [old.placeId]);
  assert.deepEqual(find('71 bedroom'), [old.placeId]);
  assert.deepEqual(find('upstairs'), [never.placeId]);
  assert.deepEqual(find('zzz'), []);
  assert.equal(find(' ').length, 3);
  const s = Rec.splitPlaces(places, time.now());
  assert.equal(s.current.id, now.placeId);
  assert.equal(s.rest.at(-1).id, old.placeId);
  assert.equal(Rec.splitPlaces(places, time.now() + 3 * DAY).current, null);
});

test('200 places with 1,000 rooms: opening reads one entry and is quick', async () => {
  const { db, memory } = await opened();
  for (let i = 0; i < 200; i++) {
    const p = scanned(db, { name: `Place ${i}` });
    for (let k = 0; k < 4; k++) db.addRoom(p.placeId, { kind: 'bathroom' });
  }
  await db.flush();
  const s = await opened(new Memory(memory)); // looks at all it touched
  const t = setup(new Memory(s.memory));
  const start = performance.now();
  await t.db.open();
  assert.equal(t.db.getPlaces().places.length, 200);
  assert.ok(performance.now() - start < 500);
});

// ---- dates ----

test('dates are written in the zone they happened in', () => {
  const at = Date.UTC(2026, 11, 25, 17, 11); // 22:41 in India
  assert.equal(Dates.fullMoment(at, IST), '25 December 2026, 22:41 (Asia/Kolkata, UTC+05:30)');
  assert.equal(Dates.fullMoment(at, { name: '', offsetMin: -210 }), '25 December 2026, 13:41 (UTC-03:30)');
  assert.equal(Dates.fullMoment(Date.UTC(2026, 11, 31, 20), IST), '1 January 2027, 01:30 (Asia/Kolkata, UTC+05:30)');
  const d = (m, day, y = 2026) => Date.UTC(y, m, day, 6);
  const range = (a, b, long) => Dates.dateRange(a, b, IST, at, long);
  assert.equal(range(d(11, 12), d(11, 18)), '12 to 18 Dec');
  assert.equal(range(d(11, 12), d(11, 18), true), '12 to 18 December 2026');
  assert.equal(range(d(10, 30), d(11, 2)), '30 Nov to 2 Dec');
  assert.equal(range(d(11, 3), d(11, 3)), '3 Dec');
  assert.equal(range(d(11, 30, 2025), d(0, 2)), '30 Dec 2025 to 2 Jan');
  assert.equal(Dates.shortWhen(at, IST, at + 60_000), '22:41');
  assert.equal(Dates.shortWhen(at - 3 * DAY, IST, at), '22 Dec');
  assert.equal(Dates.historyWhen(at, IST, at), 'Tonight, 22:41');
  assert.equal(Dates.historyWhen(at - DAY, IST, at), 'Yesterday, 22:41');
  assert.equal(Dates.historyWhen(d(11, 25), IST, at), 'Today, 11:30');
  assert.equal(Dates.monthName(at, IST, at), 'December');
  assert.equal(Dates.monthName(d(11, 3, 2025), IST, at), 'December 2025');
  const z = Dates.zoneAt(at);
  assert.equal(z.offsetMin, -new Date(at).getTimezoneOffset());
});

// ---- report ----

async function reported(verdict = 'likely') {
  const s = await opened();
  const p = scanned(s.db, { finds: [], spots: ['done', 'done', 'skipped'] });
  const a = s.db.addFinds(p.placeId, p.roomId, { scanId: p.scanId, spotKey: 'middle', label: 'Desk clock' }, [glint(verdict, 0.9, [...PAIR, { kind: 'closeUp', uri: 'near' }])]);
  await a.photos;
  await s.db.setRoomPicture(p.placeId, p.roomId, 'room');
  return { ...s, ...p, findId: a.findIds[0] };
}
const rows = (r) => Object.fromEntries(r.rows);
const MADE = { appVersion: '2.1.0', phoneModel: 'vivo X', at: Date.UTC(2026, 11, 25, 17, 11), zone: { name: 'Asia/Kolkata', offsetMin: 330 } };

test('report of a find: only what is known', async () => {
  const s = await reported();
  const r = reportOfFind(recOf(s.db, s.placeId), s.findId);
  assert.equal(r.title, 'Possible hidden camera, not confirmed');
  assert.equal(r.note, Copy.REPORT.about);
  assert.equal(r.subtitle, 'Sea View, Room 71');
  assert.equal(r.date, '25 December 2026');
  assert.deepEqual(rows(r), {
    Found: '25 December 2026, 22:41 (Asia/Kolkata, UTC+05:30)',
    Where: 'Desk clock, Bedroom',
    Why: 'One small, bright point, only with the torch on. Glass, metal or a screw can do that too.',
    'Checked from': 'Middle, beside the bed',
    'Since then': 'Not confirmed by the guest',
  });
  assert.deepEqual(r.pictures.map((p) => [p.what, p.caption]), [['room', 'Shape is approximate'], ['photo', 'Torch on'], ['photo', 'Torch off'], ['photo', 'Close up']]);
  assert.deepEqual(r.hashes.map((h) => h.sha256), ['sha-on', 'sha-off', 'sha-near']);

  const images = new Map(r.pictures.slice(0, 2).map((p) => [p.pictureId, 'data:image/jpeg;base64,AA==']));
  const spec = toSpec(r, images);
  assert.deepEqual([spec.images.length, spec.sha256s.length], [2, 1], 'no fingerprint of a photo that isn’t shown');
  assert.deepEqual(JSON.parse(JSON.stringify(spec)).images[1].fit, 'cover');
  assert.equal(toSpec(r, new Map()).footnote, `A mark is a reason to look, not proof. ${KEEP}`);
  assert.equal(spec.note, Copy.REPORT.about);
  // Which app, which phone, and the time with its zone; and with what it was scanned, when that was something else
  const signed = reportOfFind(recOf(s.db, s.placeId), s.findId, { made: MADE });
  assert.ok(signed.footnote.endsWith('Made with GlintGuard 2.1.0 on vivo X, 25 December 2026, 22:41 (Asia/Kolkata, UTC+05:30).'));
  assert.equal(rows(signed)['Scanned with'], `GlintGuard ${META.appVersion} on ${META.phoneModel}`);
  assert.ok(!('Scanned with' in rows(reportOfFind(recOf(s.db, s.placeId), s.findId, { made: { ...MADE, ...META } }))));

  const caseId = s.db.decide(s.placeId, s.findId, 'confirmed');
  assert.equal(reportOfFind(recOf(s.db, s.placeId), s.findId).title, 'Possible hidden camera, reported by the guest');
  assert.equal(rows(reportOfFind(recOf(s.db, s.placeId), s.findId))['Since then'], 'Confirmed by the guest, 25 December 2026, 22:41 (Asia/Kolkata, UTC+05:30).');
  s.db.setStep(s.placeId, caseId, 1, true);
  s.db.setPoliceRef(s.placeId, caseId, 'KA-1');
  const c = rows(reportOfFind(recOf(s.db, s.placeId), s.findId, { summary: ' It shone. ' }));
  assert.match(c['Since then'], /The guest says it wasn’t touched\.$/);
  assert.deepEqual([c['Police report number'], c.Summary], ['KA-1', 'It shone.']);
  assert.equal(reportOfFind(recOf(s.db, s.placeId), 'nope'), null);
});

test('a confirmed find keeps the photo it was marked in; a later close-up is a further picture and says so', async () => {
  const s = await opened();
  const p = scanned(s.db, { finds: [], spots: ['done', 'done', 'skipped'] });
  const a = s.db.addFinds(p.placeId, p.roomId, { scanId: p.scanId, spotKey: 'middle' }, [glint('unsure', 0.9, PAIR)]);
  await a.photos;
  const [findId] = a.findIds;
  const view = () => Rec.findView(recOf(s.db, p.placeId), findId);
  // As an earlier version stored it: the cut-out of another thing as this find's own
  const other = [{ kind: 'torchOn', uri: 'can-on' }, { kind: 'torchOff', uri: 'can-off' }, { kind: 'closeUp', uri: 'whole' }];
  s.time.pass(60_000);
  await s.db.addCloseUp(p.placeId, findId, { ...glint('likely', 0.91, other), windows: null }).photos;
  assert.equal(view().torchOn.sha256, 'sha-can-on', 'not decided: the newest look');
  s.db.decide(p.placeId, findId, 'confirmed');
  assert.deepEqual([view().torchOn.sha256, view().torchOff.sha256, view().wide, view().later.sha256], ['sha-on', 'sha-off', null, 'sha-whole']);
  const r = reportOfFind(recOf(s.db, p.placeId), findId);
  assert.deepEqual(r.pictures.map((x) => x.caption), ['Torch on', 'Torch off', 'Later close-up']);
  assert.deepEqual(r.hashes.map((x) => x.sha256), ['sha-on', 'sha-off', 'sha-whole']);
  assert.equal(rows(r).Why, Copy.REPORT.whyUnsure, 'about the photo that is shown, not about the other thing');
  // Nothing is deleted, and the list of photos says which are from later
  const rec = recOf(s.db, p.placeId);
  assert.deepEqual(rec.photos.map((x) => Rec.photoLabel(rec, x)), ['Torch on', 'Torch off', 'Torch on, later close-up', 'Torch off, later close-up', 'Later close-up']);
  // A look that couldn't tell which it was does not take the place of one that could
  s.time.pass(60_000);
  await s.db.addCloseUp(p.placeId, findId, { ...glint('unsure', 0, [{ kind: 'closeUp', uri: 'whole2' }]), band: 'none', windows: null, elsewhere: 'several' }).photos;
  assert.deepEqual([view().torchOn.sha256, reportOfFind(recOf(s.db, p.placeId), findId).pictures.at(-1).caption], ['sha-on', Copy.REPORT.later]);
  assert.equal(view().later.sha256, 'sha-whole');
  // The files for other apps use the same words, in the text and in the names
  const files = exportEntries([recOf(s.db, p.placeId)]);
  const [{ text }] = files;
  const names = files.map((x) => x.name).join('\n');
  for (const words of [Copy.REPORT.later, Copy.REPORT.laterElsewhere]) {
    assert.ok(text.includes(`: ${words}, `), words);
    assert.ok(names.includes(words.toLowerCase()), words);
  }
});

test('a look that may show another thing: beside changes no verdict, several only takes "No lens seen" back', async () => {
  const s = await opened();
  const p = scanned(s.db, { finds: [] });
  const none = { ...glint('fine', 0, [{ kind: 'closeUp', uri: 'whole1' }]), band: 'none', windows: null };
  const a = s.db.addFinds(p.placeId, p.roomId, { scanId: null, spotKey: null }, [none]);
  await a.photos;
  const [id] = a.findIds;
  const look = async (elsewhere, uri) => {
    s.time.pass(60_000);
    await s.db.addCloseUp(p.placeId, id, { ...none, verdict: 'unsure', elsewhere, photos: [{ kind: 'closeUp', uri }] }).photos;
    return Rec.findView(recOf(s.db, p.placeId), id);
  };
  const beside = await look('beside', 'whole2');
  assert.deepEqual([beside.find.verdict, beside.later.sha256], ['fine', 'sha-whole1'], 'the look with an answer is the one to show');
  assert.equal((await look('several', 'whole3')).find.verdict, 'unsure');
  assert.equal(rows(reportOfFind(recOf(s.db, p.placeId), id)).Why, Copy.REPORT.whySeveral, 'not that this one shone back');
});

test('a find that began as an unsure close-up: the words stay those of its photo when a later one said "likely"', async () => {
  const s = await opened();
  const p = scanned(s.db, { finds: [] });
  const pair = (n) => [{ kind: 'torchOn', uri: `on${n}` }, { kind: 'torchOff', uri: `off${n}` }];
  const a = s.db.addFinds(p.placeId, p.roomId, { scanId: null, spotKey: null }, [{ ...glint('unsure', 0.6, pair(1)), windows: null }]);
  await a.photos;
  s.time.pass(60_000);
  await s.db.addCloseUp(p.placeId, a.findIds[0], { ...glint('likely', 0.95, pair(2)), windows: null }).photos;
  const why = () => rows(reportOfFind(recOf(s.db, p.placeId), a.findIds[0])).Why;
  assert.equal(why(), Copy.REPORT.whyLikely, 'not decided: the photo is that of the later look');
  s.db.decide(p.placeId, a.findIds[0], 'confirmed');
  assert.equal(why(), Copy.REPORT.whyUnsure);
});

test('a find from a close-up keeps its first photo too, with the whole picture it is from', async () => {
  const s = await opened();
  const p = scanned(s.db, { finds: [] });
  const of = (n) => [{ kind: 'torchOn', uri: `on${n}` }, { kind: 'torchOff', uri: `off${n}` }, { kind: 'closeUp', uri: `whole${n}` }];
  const a = s.db.addFinds(p.placeId, p.roomId, { scanId: null, spotKey: null }, [{ ...glint('likely', 0.9, of(1)), windows: null }]);
  await a.photos;
  s.time.pass(60_000);
  await s.db.addCloseUp(p.placeId, a.findIds[0], { ...glint('likely', 0.95, of(2)), windows: null }).photos;
  s.db.decide(p.placeId, a.findIds[0], 'confirmed');
  const r = reportOfFind(recOf(s.db, p.placeId), a.findIds[0]);
  assert.deepEqual(r.hashes.map((x) => x.sha256), ['sha-on1', 'sha-off1', 'sha-whole1', 'sha-whole2']);
  assert.deepEqual(r.pictures.map((x) => x.caption), ['Torch on', 'Torch off', 'Close up', 'Later close-up']);
  assert.equal(rows(r).Why, Copy.REPORT.whyLikely);
});

test('report: a "Not sure" is not called a possible camera; a blurred copy hides its original', async () => {
  const s = await reported('unsure');
  assert.equal(reportOfFind(recOf(s.db, s.placeId), s.findId).title, 'Something that shone back, not confirmed');
  const on = recOf(s.db, s.placeId).photos.find((p) => p.kind === 'torchOn');
  await s.db.addPhoto(s.placeId, { roomId: s.roomId, findId: s.findId, kind: 'torchOn', uri: 'blurred', blurredFrom: on.id });
  const r = reportOfFind(recOf(s.db, s.placeId), s.findId);
  assert.ok(!r.pictures.some((p) => p.pictureId === on.pictureId));
  assert.equal(r.hashes[0].sha256, 'sha-on', 'the fingerprint is the original’s');
});

test('corrected report: replaces the first, and never says "not a camera" about one that is', async () => {
  for (const [why, title, reason] of [
    ['notCamera', 'Not a camera', 'Looked again. It wasn’t a camera.'], ['mine', 'Not a hidden camera', 'It belongs to the guest.'], ['declared', 'Not a hidden camera', 'The guest had been told about it.'],
  ]) {
    const s = await reported();
    const caseId = s.db.decide(s.placeId, s.findId, 'confirmed');
    const first = reportOfFind(recOf(s.db, s.placeId), s.findId);
    const firstId = s.db.addReport(s.placeId, first.record);
    s.time.pass(29 * 60_000);
    assert.equal(s.db.closeCase(s.placeId, caseId, why), true);
    const r = reportOfFind(recOf(s.db, s.placeId), s.findId);
    assert.equal(r.title, title);
    assert.deepEqual(rows(r), {
      'First report': '25 December 2026, 22:41 (Asia/Kolkata, UTC+05:30)', Where: 'Desk clock, Bedroom',
      Closed: '25 December 2026, 23:10 (Asia/Kolkata, UTC+05:30), by the guest', Reason: reason, 'What changed': 'This page replaces the first report.',
    });
    assert.deepEqual([r.record.kind, r.record.replacesReportId, r.footnote], ['corrected', firstId, `If you sent the first report, send this one too. ${KEEP}`]);
    s.db.decide(s.placeId, s.findId, 'confirmed');
    assert.equal(reportOfFind(recOf(s.db, s.placeId), s.findId).title, 'Possible hidden camera, reported by the guest', 'confirmed again: a new case');
    assert.equal(recOf(s.db, s.placeId).cases.length, 2);
  }
  const s = await reported();
  s.db.closeCase(s.placeId, s.db.decide(s.placeId, s.findId, 'confirmed'), 'notCamera');
  const r = reportOfFind(recOf(s.db, s.placeId), s.findId);
  assert.ok(!('First report' in rows(r)) && !('What changed' in rows(r)) && r.footnote === KEEP, 'nothing was sent before');
});

test('report of a place: every room, also the ones not scanned', async () => {
  const { db, time } = await opened();
  const p = scanned(db, { unit: 'Room 71' });
  db.changeUnit(p.placeId, 'Room 95');
  const [bed2] = recOf(db, p.placeId).rooms.filter((r) => r.unit === 'Room 95');
  time.pass(2 * DAY);
  const scan = db.startScan(p.placeId, bed2.id, { spots: [visit('middle', 'done'), visit('bed')], ...META });
  db.setScanState(p.placeId, scan, 'paused', 'user');
  const r = reportOfPlace(recOf(db, p.placeId));
  assert.deepEqual(r.checks, [['Bedroom, Room 71', 'Nothing found, from 3 spots'], ['Bedroom, Room 95', '1 of 2 spots'], ['Bathroom, Room 95', 'Not scanned']]);
  assert.equal(r.date, '25 to 27 December 2026');
  assert.deepEqual(r.rows, [['Time zone', 'Asia/Kolkata, UTC+05:30']]);
  assert.equal(r.footnote, `“Nothing found” does not show that there is no camera. ${KEEP}`);
  assert.equal(r.note, Copy.REPORT.about);
  const f = db.addFinds(p.placeId, p.roomId, { scanId: null, spotKey: null }, [glint('unsure')]);
  assert.ok(f);
  assert.equal(reportOfPlace(recOf(db, p.placeId)).footnote, `A mark is a reason to look, not proof. ${KEEP}`);
  assert.equal(reportOfPlace(Rec.emptyRecord({ id: 'e', type: 'hotel', name: 'E', unit: '', previousStayId: null, createdAt: 0, note: '' })).date, '');
});

test('"Hide my room number" hides it everywhere it was typed', async () => {
  assert.equal(hideUnits('Sea View, room 71', ['Room 71']), 'Sea View');
  assert.equal(hideUnits('Clock in 71 (71)', ['Room 71']), 'Clock in');
  assert.equal(hideUnits('Bedroom 1, 712, 12B', ['Room 1', '12B']), 'Bedroom 1, 712');
  assert.equal(hideUnits('A+B 5.', ['A+B']), '5.');
  const s = await reported();
  s.db.updatePlace(s.placeId, { name: 'Sea View (Room 71)' });
  s.db.updateRoom(s.placeId, s.roomId, { name: 'Room 71' });
  s.db.renameFind(s.placeId, s.findId, 'Clock of 71');
  s.db.changeUnit(s.placeId, 'Room 95');
  const rec = recOf(s.db, s.placeId);
  for (const r of [reportOfFind(rec, s.findId, { hideUnit: true, summary: 'In room 71 or 95 a point shone.' }), reportOfPlace(rec, { hideUnit: true })]) {
    assert.equal(r.subtitle, 'Sea View');
    assert.equal(r.record.hidesUnit, true);
    assert.doesNotMatch(JSON.stringify([r.title, r.subtitle, r.rows, r.checks, r.footnote]), /\b(71|95)\b/);
  }
  assert.match(reportOfFind(rec, s.findId).subtitle, /Room 71/);
});

// ---- wording ----

/** Every string in copy.ts; functions are called with harmless values. */
function allCopy() {
  const out = [];
  const walk = (x) => {
    if (typeof x === 'string') out.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
    else if (typeof x === 'function') for (const args of [[0, 0], [1, 1], [2, 3], ['X', 'Y']]) walk(x(...args));
  };
  const { REWORDED, guessCountry, ...rest } = Copy;
  walk(rest);
  return out;
}

test('no banned words, no sample names, no promise', () => {
  const allowed = ['No scan finds every camera, so take a look around too.']; // the design's own, and it says no
  const banned = /safe room|all clear|guarantee|100 ?%|every camera|detects all|military|AI-powered|lorem|test results go here|threat|detected/i;
  const samples = /harbour|casa olive|northside|lakeside|miral|IPCAM|\b(412|305|518)\b|\d m\b|1\.8/i;
  for (const s of allCopy()) {
    if (allowed.includes(s)) continue;
    assert.doesNotMatch(s, banned);
    assert.doesNotMatch(s, samples);
    // "safe" only asks about the person, never says it about a room
    if (/\b(un)?safe(ly|ty)?\b/i.test(s)) assert.ok(['Are you safe right now?', 'I’m safe'].includes(s), s);
    assert.doesNotMatch(s, /\w'\w|undefined|NaN/);
  }
  assert.doesNotMatch(Copy.SCAN.turn, /every|surface/);
});

test('wording is the handoff’s, or listed with a reason', { skip: !existsSync(new URL('../../round3-handoff/glintguard-handoff/reference/wording.json', import.meta.url)) }, () => {
  const root = fileURLToPath(new URL('../../round3-handoff/glintguard-handoff/', import.meta.url));
  const w = JSON.parse(readFileSync(`${root}reference/wording.json`, 'utf8'));
  const official = new Set([...Object.values(w.screens).flat(), ...w.spoken, ...w.showMessage.flat()]);
  const prototype = readFileSync(`${root}design-source/readable/GlintGuard.logic.js`, 'utf8') + readFileSync(`${root}design-source/readable/GlintGuard.markup.html`, 'utf8');
  const fixed = [];
  const walk = (x) => { if (typeof x === 'string') fixed.push(x); else if (x && typeof x === 'object') Object.values(x).forEach(walk); };
  const { REWORDED, COUNTRIES, MESSAGES, SPOT_BY_KEY, ...rest } = Copy;
  walk(rest);
  const lowerSpots = new Set([...Object.values(Copy.SPOTS).flat(), Copy.EXTRA_SPOT].map((s) => s.short));
  // New: a place that was asked for has only a number (docs/ROOM3D.md)
  for (const s of Copy.LATER) for (const x of [s.key, s.name, s.short]) lowerSpots.add(x);
  for (const s of new Set(fixed)) {
    const ok = s === '' || official.has(s) || (s.endsWith('.') && [...official].some((o) => o.endsWith(s))) || s in REWORDED || lowerSpots.has(s) || s === 'Shape is approximate' || prototype.includes(`'${s}'`) || /^[a-z]+$/.test(s);
    assert.ok(ok, `not in the handoff and not in REWORDED: ${s}`);
  }
  // The languages of the handoff, with a softer sentence: a mark is no proof (tools/r3-legal.test.mjs)
  assert.deepEqual(MESSAGES.map((m) => m.language), w.showMessage.map(([language]) => language));
});

test('emergency numbers: India first, the network before the SIM, never another country’s name', () => {
  assert.deepEqual([Copy.COUNTRIES[0].code, Copy.COUNTRIES[0].number, Copy.COUNTRIES[0].helpline], ['IN', '112', '181']);
  assert.equal(Copy.guessCountry('', '').code, 'IN');
  assert.equal(Copy.guessCountry('jp', 'IN').number, '110');
  assert.equal(Copy.guessCountry('', 'gb').number, '999');
  assert.equal(Copy.guessCountry('FR', 'IN'), null);
  assert.deepEqual(Object.fromEntries(Copy.COUNTRIES.map((c) => [c.code, c.number])), { IN: '112', PT: '112', GB: '999', US: '911', JP: '110', AU: '000' });
});
