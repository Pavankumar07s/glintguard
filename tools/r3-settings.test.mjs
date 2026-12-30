// Settings, Your data, Help, Plus and Photos of Round 3 (084 to 099): bringing back a backup with the real store, what an export
// has in it, permissions, the AI model, passwords, the grid and the fingers on a photo, back, and wording. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Copy from '../src/r3/data/copySettings.ts';
import { createDb } from '../src/r3/data/db.ts';
import { exportEntries, safeName } from '../src/r3/data/exportFiles.ts';
import { picturesOf } from '../src/r3/data/records.ts';
import { planRestore } from '../src/r3/data/restore.ts';
import * as S from '../src/r3/panels/settings/states.ts';
import { askedSweep, readRebuild, sweepsAsk } from '../src/r3/screens/dev/sweeps.ts';
import * as L from '../src/r3/screens/photos/list.ts';
import * as Z from '../src/r3/screens/photos/zoom.ts';
import * as P from '../src/r3/shell/panelStack.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const zone = () => ({ name: 'Asia/Kolkata', offsetMin: 330 });
let serial = 0;
async function opened(memory = new Memory(), time = fakeTime()) {
  const db = createDb(memory, { now: time.now, after: time.after, zone, newId: () => `x${++serial}` });
  await db.open();
  await db.flush();
  return { db, memory, time };
}
const visit = (key, state) => ({ key, state, startedAt: null, endedAt: null, coverage: new Array(72).fill(state === 'done' ? 1 : 0), heading: null });
const glint = (verdict, uris) => ({
  verdict, score: 0.71234, band: verdict === 'fine' ? 'none' : 'uncertain', direction: null, reasons: ['r'], features: null, windows: null,
  photos: [{ kind: 'torchOn', uri: uris[0] }, { kind: 'torchOff', uri: uris[1] }],
});
/** A place with one scanned room and one find with two photos. */
async function place(db, name = 'Sea View', verdict = 'unsure') {
  const { placeId, roomIds: [roomId] } = db.createPlace({ type: 'other', name, unit: 'Room 71', rooms: [{ kind: 'bedroom' }] });
  const scanId = db.startScan(placeId, roomId, { spots: [visit('middle', 'done'), visit('bed', 'todo')], appVersion: '1', phoneModel: 'x' });
  const made = db.addFinds(placeId, roomId, { scanId, spotKey: 'middle' }, [glint(verdict, [`on-${name}`, `off-${name}`])]);
  await made.photos;
  db.setScanState(placeId, scanId, 'done', null);
  await db.flush();
  return { placeId, roomId, scanId, findId: made.findIds[0] };
}
const recOf = (db, id) => db.getPlace(id).rec;

// ---- bringing back a backup ----

/** What Backup.kt makes of the vault: every entry that isn't of this phone only. */
const backupOf = (m) => ({ entries: new Map([...m.entries].filter(([n]) => !n.startsWith('local.'))), images: new Map(m.images) });
/** Vault.stageCommit with mode merge, prefer phone. */
function commit(m, backup, plan) {
  const skip = new Set(plan.skip);
  for (const [n, t] of [...backup.entries, ...Object.entries(plan.write)]) {
    if (!(n in plan.write) && (skip.has(n) || (m.entries.has(n) && !m.broken.has(n)))) continue;
    m.broken.delete(n);
    m.entries.set(n, plan.write[n] ?? t);
  }
  for (const [id, uri] of backup.images) if (!skip.has(id)) m.images.set(id, uri);
}
async function restore({ db, memory }, backup) {
  let plan;
  await db.outside(async () => {
    plan = await planRestore(
      { entries: [...backup.entries.keys()], images: [...backup.images.keys()], read: async (n) => backup.entries.get(n) ?? null },
      { places: db.getPlaces().places, read: (n) => memory.read(n) },
    );
    if (plan.places > 0) commit(memory, backup, plan);
  });
  await db.flush();
  return plan;
}
/** No picture that nothing uses, and none that is missing. */
async function exact({ db, memory }) {
  const used = new Set();
  for (const p of db.getPlaces().places) {
    const rec = await db.load(p.id);
    if (rec) picturesOf(rec).forEach((x) => used.add(x));
  }
  assert.deepEqual([...memory.images.keys()].sort(), [...used].sort());
}

test('restore: on an empty phone every place comes back, with its photos, and can be changed', async () => {
  const a = await opened();
  const p = await place(a.db);
  await place(a.db, 'Hill House');
  const b = await opened();
  const plan = await restore(b, backupOf(a.memory));
  assert.deepEqual([plan.places, plan.already, plan.unreadable], [2, 0, 0]);
  assert.deepEqual(b.db.getPlaces().places.map((x) => x.name).sort(), ['Hill House', 'Sea View']);
  assert.equal(b.db.getPlaces().state, 'ready');
  await b.db.load(p.placeId);
  assert.deepEqual(recOf(b.db, p.placeId), recOf(a.db, p.placeId));
  await exact(b);
  assert.ok(b.db.renameFind(p.placeId, p.findId, 'Clock'));
  await b.db.flush();
  const again = await opened(b.memory);
  await again.db.load(p.placeId);
  assert.equal(recOf(again.db, p.placeId).finds[0].label, 'Clock');
  await exact(again);
});

test('restore: what is on the phone stays as it is, and doing it twice adds nothing', async () => {
  const a = await opened();
  const p = await place(a.db);
  const backup = backupOf(a.memory);
  a.db.renameFind(p.placeId, p.findId, 'Newer name');
  const mine = await place(a.db, 'Only here');
  for (let i = 0; i < 2; i++) {
    const plan = await restore(a, backup);
    assert.deepEqual([plan.places, plan.already], [0, 1]);
  }
  await a.db.load(p.placeId);
  await a.db.load(mine.placeId);
  assert.equal(recOf(a.db, p.placeId).finds[0].label, 'Newer name', 'the change made just before was stored, not lost');
  assert.ok(recOf(a.db, mine.placeId));
  await exact(a);
});

test('restore: a room that was moved since doesn’t come back a second time with the same pictures', async () => {
  const a = await opened();
  const p = await place(a.db);
  const extra = a.db.addRoom(p.placeId, { kind: 'bathroom' });
  await a.db.flush();
  const backup = backupOf(a.memory);
  const q = await place(a.db, 'Hill House');
  assert.ok(await a.db.moveRoom(p.placeId, p.roomId, q.placeId));
  await a.db.deletePlace(p.placeId).finish();
  const plan = await restore(a, backup);
  assert.equal(plan.places, 1);
  await a.db.load(p.placeId);
  assert.deepEqual(recOf(a.db, p.placeId).rooms.map((r) => r.id), [extra], 'only the room that is nowhere else');
  await exact(a);
  await a.db.deletePlace(p.placeId).finish();
  await a.db.load(q.placeId);
  assert.equal(recOf(a.db, q.placeId).photos.length, 4);
  await exact(a); // deleting the one must not take the pictures of the other
  // All its rooms are somewhere else: then it is already here
  const only = await opened();
  const r = await place(only.db);
  const file = backupOf(only.memory);
  const s = await place(only.db, 'Hill House');
  await only.db.moveRoom(r.placeId, r.roomId, s.placeId);
  assert.deepEqual(await restore(only, file).then((x) => [x.places, x.already]), [0, 1]);
});

test('restore: a damaged place takes the one of the file; a damaged one in the file is counted', async () => {
  const a = await opened();
  const p = await place(a.db);
  const q = await place(a.db, 'Hill House');
  const backup = backupOf(a.memory);
  backup.entries.set(`place-${q.placeId}`, '{"v":1');
  const broken = new Memory(a.memory);
  broken.broken.add(`place-${p.placeId}`);
  broken.entries.delete(`place-${q.placeId}`);
  const b = await opened(broken);
  assert.equal(b.db.getPlaces().places.find((x) => x.id === p.placeId).problem, 'damaged');
  const plan = await restore(b, backup);
  assert.deepEqual([plan.places, plan.already, plan.unreadable], [1, 0, 1]);
  await b.db.load(p.placeId);
  assert.equal(recOf(b.db, p.placeId).place.name, 'Sea View');
  assert.equal(b.db.getPlaces().places.length, 1);
});

test('restore: what was being deleted when the backup was made stays deleted, and no strays come along', async () => {
  const a = await opened();
  const p = await place(a.db);
  const q = await place(a.db, 'Hill House');
  const photo = recOf(a.db, p.placeId).photos[0];
  a.db.deletePhoto(p.placeId, photo.id);
  a.db.deletePlace(q.placeId);
  await a.db.flush();
  const backup = backupOf(a.memory);
  backup.entries.set('roompic.stray', 'x');
  backup.images.set('stray', 'x');
  const b = await opened();
  const plan = await restore(b, backup);
  assert.equal(plan.places, 1);
  assert.ok(plan.skip.includes('index') && plan.skip.includes('roompic.stray') && plan.skip.includes('stray'));
  assert.deepEqual([...b.memory.entries.keys()].filter((n) => /^(trash|move|roompic)/.test(n)), []);
  await b.db.load(p.placeId);
  assert.deepEqual(recOf(b.db, p.placeId).photos.map((x) => x.kind), ['torchOff']);
  await exact(b);
});

test('store: outside() reads again also when it fails, refuses changes meanwhile, and never drops what isn’t stored', async () => {
  const a = await opened();
  const p = await place(a.db);
  let during;
  await assert.rejects(a.db.outside(async () => {
    during = a.db.renameFind(p.placeId, p.findId, 'x');
    throw Object.assign(new Error('no'), { code: 'E_BACKUP_FULL' });
  }), { code: 'E_BACKUP_FULL' });
  assert.equal(during, false);
  assert.equal(a.db.getPlaces().state, 'ready');
  assert.ok(await a.db.load(p.placeId));
  a.memory.fail = (op, n) => (op === 'write' && n.startsWith('place-') ? 'E_VAULT_FULL' : null);
  a.db.renameFind(p.placeId, p.findId, 'Kept in memory');
  let ran = false;
  await assert.rejects(a.db.outside(async () => { ran = true; }), { code: 'E_STORE_UNSAVED' });
  assert.equal(ran, false);
  a.memory.fail = () => null;
  assert.ok(await a.db.retry());
  assert.equal(recOf(a.db, p.placeId).finds[0].label, 'Kept in memory');
});

// ---- export ----

test('export: a text and the photos for each place, no name twice, no scores', async () => {
  const { db } = await opened();
  const p = await place(db);
  const q = await place(db, 'SEA VIEW');
  db.addFinds(p.placeId, p.roomId, { scanId: null, spotKey: null, label: 'Glint 1' }, [glint('fine', ['a', 'b'])]);
  db.updatePlace(p.placeId, { note: 'Near the lift' });
  db.decide(p.placeId, p.findId, 'confirmed');
  db.setPoliceRef(p.placeId, recOf(db, p.placeId).cases[0].id, 'AB 12');
  await db.flush();
  const recs = [recOf(db, p.placeId), recOf(db, q.placeId)];
  const files = exportEntries(recs);
  const names = files.map((f) => f.name);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length, names.join('\n'));
  assert.equal(names[0], 'Sea View, Room 71/What was found.txt');
  assert.ok(names.includes('SEA VIEW, Room 71 2/What was found.txt'));
  assert.ok(names.includes('Sea View, Room 71/Bedroom/Glint 1, torch on') && names.includes('Sea View, Room 71/Bedroom/Glint 1, torch off'));
  assert.deepEqual(files.filter((f) => 'image' in f).map((f) => f.image).sort(), recs.flatMap(picturesOf).sort(), 'every picture, once');
  const { text } = files[0];
  for (const x of ['Sea View, Room 71', 'Note: Near the lift', 'Glint 1: Marked as a camera by the guest', 'Police report number: AB 12', '1 of 2 spots, Middle of the room', 'SHA-256 sha-on-Sea View', 'UTC+05:30']) assert.ok(text.includes(x), `${x}\n${text}`);
  assert.doesNotMatch(text, /0\.71|undefined|null|NaN/);
});

test('export: names that every computer takes', () => {
  assert.equal(safeName('  a/b\\c:d*?"<>|\n e. ', 'x'), 'a b c d e');
  assert.equal(safeName('../..', 'Room'), 'Room');
  assert.equal(safeName('', 'Room'), 'Room');
  assert.equal(Array.from(safeName('🙂'.repeat(90), 'x')).length, 60);
});

// ---- what Settings says ----

test('permissions: only what Android says, and nothing where it says nothing', () => {
  const all = S.allPermissions({ camera: true, microphone: false, wifi: null, notifications: null, localNetwork: false });
  assert.deepEqual(all, { camera: 'allowed', microphone: 'notAllowed', wifi: 'notNeeded', notifications: 'unknown' });
  assert.deepEqual(Object.values(all).map(S.permissionWords), ['Allowed', 'Not allowed', 'Not needed', undefined]);
  assert.equal(S.allPermissions({ camera: true, microphone: null, wifi: false, notifications: true, localNetwork: true }).wifi, 'notAllowed');
});

/** Every file of Round 3, for what only the code can say. */
function sources(dir = join(root, 'src/r3')) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? sources(join(dir, f.name)) : /\.tsx?$/.test(f.name) ? [readFileSync(join(dir, f.name), 'utf8')] : []));
}
test('permissions: Settings lists what the app really asks for. Fails? Add the row to PERMISSION_ROWS in panels/settings/states.ts', () => {
  const code = sources().join('\n');
  assert.equal(S.PERMISSION_ROWS.includes('microphone'), /Glint\.startListening\(/.test(code), 'microphone');
  assert.equal(S.PERMISSION_ROWS.includes('notifications'), /Glint\.showScanPaused\(/.test(code), 'notifications');
  assert.equal(S.PERMISSION_ROWS.includes('wifi'), /Glint\.scanNetwork\(/.test(code), 'wifi');
});

test('backup: the password is long enough and typed twice the same; every error has words', () => {
  assert.equal(S.passwordProblem('', ''), 'At least 8 characters');
  assert.equal(S.passwordProblem('1234567', '1234567'), 'At least 8 characters');
  assert.equal(S.passwordProblem('12345678', ''), '');
  assert.equal(S.passwordProblem('12345678', '1234567'), Copy.BACKUP.differ);
  assert.equal(S.passwordProblem('12345678', '12345678'), null);
  assert.match(readFileSync(join(root, 'modules/glint/android/src/main/java/expo/modules/glint/Backup.kt'), 'utf8'), new RegExp(`MIN_PASSWORD = ${S.MIN_PASSWORD}\\b`));
  assert.equal(S.jobError('E_BACKUP_CANCELLED'), null);
  assert.equal(S.jobError('E_FILE_FULL'), 'Not enough space');
  for (const c of ['E_BACKUP_PASSWORD', 'E_BACKUP_DAMAGED', 'E_BACKUP_NEWER', 'E_BACKUP_NOT_BACKUP']) assert.notEqual(S.jobError(c), Copy.JOB.failed, c);
  assert.equal(S.jobError(''), 'That didn’t work');
  assert.deepEqual([null, { phase: 'key' }, { phase: 'write', done: 0, total: 0 }, { phase: 'read', done: 1, total: 4 }, { phase: 'save', replaces: true }].map(S.partDone), [null, null, null, 0.25, null]);
  // An older file that is being replaced: no Cancel, and a failure says what became of it
  assert.deepEqual([null, { phase: 'write', done: 1, total: 4 }, { phase: 'save', replaces: false }, { phase: 'save', replaces: true }].map(S.canStop), [true, true, true, false]);
  assert.match(S.jobError('E_BACKUP_HALF'), /before is gone/);
});

const model = (o = {}) => ({ id: 'lfm25-350m-q8', name: 'M', bytes: 400e6, partialBytes: 0, installed: false, recommended: true, ...o });
const status = (o = {}) => ({ supported: true, state: 'absent', models: [model(), model({ id: 'lfm25-1.2b-q4', recommended: false, bytes: 700e6 })], downloading: null, storageBytes: 0, stuck: false, ...o });
const ai = (o = {}) => S.aiView({ available: true, status: status(), chosen: null, explain: true, progress: null, starting: null, error: null, ...o });
test('AI: one state at a time, and an old event never shows a download that isn’t there', () => {
  const pick = (v) => [v.action, v.percent, v.short, v.canDiscard];
  assert.deepEqual(pick(ai()), ['download', null, 'Not downloaded', false]);
  assert.deepEqual(pick(ai({ available: false })), [null, null, 'Off', false]);
  assert.deepEqual(pick(ai({ status: status({ supported: false }) })), [null, null, 'Off', false]);
  const event = { modelId: 'lfm25-350m-q8', state: 'downloading', bytes: 100e6, total: 400e6 };
  assert.deepEqual(pick(ai({ progress: event })), ['download', null, 'Not downloaded', false], 'nothing runs');
  const v = ai({ progress: event, starting: 'lfm25-350m-q8' });
  assert.deepEqual(pick(v), ['cancel', 25, 'Downloading', false]);
  assert.equal(v.line, 'Downloading, 25%. 100 of 400 MB');
  assert.deepEqual(pick(ai({ starting: 'lfm25-350m-q8' })), [null, null, 'Downloading', false], 'no number before there is one');
  // It runs since before this page was opened
  assert.equal(ai({ status: status({ downloading: { modelId: 'lfm25-1.2b-q4', bytes: 350e6, total: 700e6 } }) }).percent, 50);
  const half = status({ models: [model({ partialBytes: 100e6 })] });
  assert.deepEqual(pick(ai({ status: half })), ['resume', null, 'Not downloaded', true]);
  assert.equal(S.actionWords(ai({ status: half })), 'Resume, 300 MB left');
  const failed = ai({ status: half, error: { modelId: 'lfm25-350m-q8', text: 'No space' } });
  assert.deepEqual([failed.line, failed.bad], ['No space', true]);
  const here = status({ state: 'unloaded', models: [model({ installed: true })], storageBytes: 400e6 });
  assert.deepEqual(pick(ai({ status: here })), ['remove', null, 'On', false]);
  assert.equal(ai({ status: here, explain: false }).short, 'Off');
});

const depth = (o = {}) => ({
  supported: true, installed: false, whyNot: 'absent', name: 'D', maker: 'M', bytes: 55_035_456, partialBytes: 0, license: 'L', licenseUrl: 'u', downloading: null, freeBytes: 9e9, metered: false, ...o,
});
const deep = (o = {}) => S.depthView({ available: true, status: depth(), progress: null, starting: false, error: null, ...o });
test('3D room: the same steps as the AI model, with the size the phone gives', () => {
  const pick = (v) => [v.action, v.percent, v.short, v.canDiscard, v.canChoose];
  assert.deepEqual(pick(deep()), ['download', null, 'Not downloaded', false, false]);
  assert.equal(S.actionWords(deep()), 'Download, 55 MB');
  assert.equal(S.actionWords(deep({ status: depth({ bytes: 70e6 }) })), 'Download, 70 MB', 'never typed in');
  assert.deepEqual([deep({ available: false }).action, deep({ status: null }).action, deep({ status: depth({ supported: false, whyNot: 'unsupported' }) }).action], [null, null, null]);
  const event = { state: 'downloading', bytes: 11e6, total: 55e6 };
  assert.equal(deep({ progress: event }).action, 'download', 'an old event: nothing runs');
  assert.deepEqual(pick(deep({ progress: event, starting: true })), ['cancel', 20, 'Downloading', false, false]);
  assert.equal(deep({ status: depth({ downloading: { bytes: 27.5e6, total: 55e6 } }) }).percent, 50, 'it runs since before the page was opened');
  assert.equal(deep({ progress: { ...event, state: 'verifying' }, starting: true }).line, 'Checking the download');
  const half = depth({ partialBytes: 15_035_456 });
  assert.deepEqual([...pick(deep({ status: half })), S.actionWords(deep({ status: half }))], ['resume', null, 'Not downloaded', true, false, 'Resume, 40 MB left']);
  const busy = deep({ error: 'A download is already running.' });
  assert.deepEqual([busy.line, busy.bad, busy.action], ['A download is already running.', true, 'download']);
  const here = { installed: true, whyNot: null };
  assert.deepEqual(pick(deep({ status: depth(here) })), ['remove', null, 'On', false, false]);
  assert.equal(deep({ status: depth({ ...here, whyNot: 'hot' }) }).short, 'On', 'heat passes');
  const broke = deep({ status: depth({ ...here, whyNot: 'failed' }) });
  assert.deepEqual([broke.line, broke.bad, broke.short, broke.action], [Copy.ROOM_3D.broke, true, 'Off', 'remove']);
  assert.equal(deep({ status: depth(here), error: 'No' }).line, 'No', 'removing it failed');
  const slow = deep({ status: depth({ ...here, whyNot: 'slow' }) });
  assert.deepEqual([slow.bad, slow.action], [true, 'remove']);
  assert.match(slow.line, /too slow on this phone/);
});

test('3D room: depthStatus has every field the app reads, and deleting all data leaves both models alike', () => {
  const kotlin = (f) => readFileSync(join(root, 'modules/glint/android/src/main/java/expo/modules/glint', f), 'utf8');
  const status = kotlin('DepthModel.kt').split('fun status(')[1].split('// ----')[0];
  for (const k of [...Object.keys(depth()), 'later', 'floor']) assert.ok(status.includes(`"${k}" to`), k);
  const wipe = kotlin('GlintModule.kt').split('Function("deleteAllData")')[1].split('// ----')[0];
  assert.doesNotMatch(wipe, /ModelStore|DepthModel|models/);
  for (const f of ['src/r3/data/store.ts', 'src/r3/panels/settings/jobs.ts']) assert.doesNotMatch(readFileSync(join(root, f), 'utf8'), /aiDelete|deleteDepth|aiActions/);
});

test('kept sweeps: a link builds only what is there, and only with the switch on', () => {
  const ids = ['r2', 'r1'];
  assert.deepEqual([askedSweep('newest', true, ids), askedSweep('r1', true, ids)], ['r2', 'r1']);
  for (const x of [askedSweep('newest', false, ids), askedSweep('r1', false, ids), askedSweep('../r1', true, ids), askedSweep('newest', true, []), askedSweep(undefined, true, ids)]) assert.equal(x, null);
});

test('kept sweeps: asked about once when the switch goes off, and only when there are any', () => {
  assert.equal(sweepsAsk(0), null);
  assert.equal(sweepsAsk(1).title, 'Delete 1 sweep?');
  assert.match(`${sweepsAsk(3).title} ${sweepsAsk(3).body}`, /3 sweeps.*not encrypted.*can’t be undone/);
  const page = readFileSync(join(root, 'src/app/settings.tsx'), 'utf8');
  assert.match(page, /on \? null : sweepsAsk\(keptSweeps\(\)\)/);
  assert.match(page, /no: 'Keep'.*roomRawDelete\(\)/);
  assert.match(readFileSync(join(root, 'src/r3/screens/dev/SweepsScreen.tsx'), 'utf8'), /label="Delete all"/);
});

test('kept sweeps: what the phone answers in a few lines, also when half of it is missing', () => {
  const slice = (wall, hidden) => ({ wall, hidden, behind: null, seen: 1 });
  const all = readRebuild(JSON.stringify({
    id: 'r1', depth: 'used', planMs: 6100, layout: { slices: [slice(1.8, 0), slice(4.2, 0.5), slice(null, 0)], floor: -1.5, ceiling: null },
    band: { seam: 0.4, seam90: 1.2, differ: 3, differ90: -1, depth: { views: 12, loadMs: 900, ms: [500, 700] } },
    spots: [{ id: 1, metres: 1.94 }, { id: 2, metres: null }], pictureId: 'room.a', sharp: true, ms: { views: 1200, band: 8300 },
  }));
  assert.equal(all.pictureId, 'room.a');
  assert.deepEqual(all.lines, [
    'Depth: 12 views, loaded in 0.9 s, 1.2 s in all', 'Times: views 1.2 s, band 8.3 s. Next place known after 6.1 s',
    'Seams: 0.4 px in the middle, 1.2 px at 90%. Grey levels 3 and ?',
    'Layout, estimated: floor -1.5 m, ceiling not known, walls in 2 of 3 directions, 1.8 to 4.2 m, something in the way in 1',
    'Marks: 1 about 1.9 m, 2 not known', 'Picture: sharp',
  ]);
  const none = readRebuild(JSON.stringify({ id: 'r1', depth: 'memory', planMs: -1, layout: null, error: 'no band', pictureId: null }));
  assert.deepEqual([none.pictureId, none.lines], [null, ['Error: no band', 'Depth: not used, memory', 'Layout: none', 'Picture: none']]);
  assert.match(readRebuild(JSON.stringify({ depth: 'used', band: { depth: { why: 'too slow, 900 ms a view' } } })).lines[0], /gave up, too slow/);
  assert.match(readRebuild(JSON.stringify({ layout: { slices: [slice(2, 0)], floor: -1.4, ceiling: null, sure: false } })).lines.join(), /the size is only a guess/);
  // a floor lap (RoomRebuild.kt, floor())
  const floor = (f) => readRebuild(JSON.stringify({ floor: f })).lines.filter((l) => l.startsWith('Floor'));
  const signs = { seen90: 4.2, apart: 9.3, area: 5.25 };
  assert.deepEqual(floor(undefined), []);
  assert.deepEqual(floor({ why: null, ms: 61200, signs, stored: true, room: 'stored' }), ['Floor: shown, 61.2 s. Steps 4 mm, halves 9 mm apart, 5.3 m²', 'Floor in the room of the app: shown']);
  assert.deepEqual(floor({ why: 'step', ms: 1000, signs: { ...signs, seen90: 17 }, room: 'none' }), ['Floor: not shown, step, 1.0 s. Steps 17 mm, halves 9 mm apart, 5.3 m²', 'Floor in the room of the app: no such room found']);
  assert.deepEqual(floor({ why: 'off' }), ['Floor: not shown, off']);
  assert.deepEqual(floor({ why: 'failed', error: 'parts' }), ['Floor: not shown, failed']);
  // the photos from inside, and the room from above made of them
  const both = (sphere, space) => readRebuild(JSON.stringify({ sphere, space })).lines.filter((l) => l.startsWith('From'));
  assert.deepEqual(both(undefined, undefined), []);
  assert.deepEqual(both({ alone: null, stored: true, ms: 63351 }, { why: null, stored: true, ms: 14200 }), ['From inside: shown, 63.4 s', 'From above: shown, 14.2 s']);
  assert.deepEqual(both({ alone: 'no lap', stored: true, ms: 9000 }, { why: 'skirting', stored: false, ms: 1900 }), ['From inside: shown, no lap, 9.0 s', 'From above: not shown, skirting, 1.9 s']);
  assert.deepEqual(both({ why: 'failed', error: 'camera' }, undefined), ['From inside: not shown, camera']);
  assert.equal(readRebuild('').pictureId, null);
  assert.equal(readRebuild('null').pictureId, null);
});

// ---- photos ----

test('photos: newest first, torch on before off, the blurred copy instead of its original; filters', async () => {
  const { db, time } = await opened();
  const p = await place(db);
  time.pass(1000);
  const late = db.addFinds(p.placeId, p.roomId, { scanId: null, spotKey: null, label: 'Clock' }, [glint('fine', ['c', 'd'])]);
  await late.photos;
  const [on] = recOf(db, p.placeId).photos;
  await db.addPhoto(p.placeId, { roomId: p.roomId, findId: p.findId, kind: 'torchOn', uri: 'blur', blurredFrom: on.id, at: on.at });
  await db.addPhoto(p.placeId, { roomId: p.roomId, findId: null, kind: 'wide', uri: 'room', at: 1 });
  const items = L.photoItems(recOf(db, p.placeId));
  assert.deepEqual(items.map((x) => [x.name, L.photoWords(x)]), [
    ['Clock', 'No lens seen, torch on'], ['Clock', 'No lens seen, torch off'], ['Glint 1', 'Not sure, torch on'], ['Glint 1', 'Not sure, torch off'], ['Bedroom', 'From further back'],
  ]);
  assert.ok(!items.some((x) => x.photo.id === on.id));
  const names = (f) => L.filterPhotos(items, f).map((x) => x.name);
  assert.deepEqual([names('all').length, names('look'), names('fine')], [5, ['Glint 1', 'Glint 1'], ['Clock', 'Clock']]);
});

test('photos: the grid shows each photo once, on every width', () => {
  for (const width of [320, 360, 393, 600, 840]) {
    for (let n = 0; n <= 23; n++) {
      const rows = L.gridRows(n, width);
      assert.deepEqual(rows.flatMap((r) => Array.from({ length: r.count }, (_, i) => r.from + i)), Array.from({ length: n }, (_, i) => i), `${n} on ${width}`);
      for (const r of rows) assert.ok(r.height >= 48 && r.count <= r.across && (r.kind === 'even' || r.count === 3));
    }
  }
  assert.deepEqual(L.gridRows(7, 393).map((r) => [r.kind, r.count]), [['lead', 3], ['even', 3], ['even', 1]], 'screen 096');
  assert.deepEqual([L.nextTo(['a', 'b', 'c'], 'b'), L.nextTo(['a', 'b'], 'b'), L.nextTo(['a'], 'a')], ['c', 'a', null]);
});

test('one photo: the fingers keep what they hold, and it never leaves the screen', () => {
  const box = { width: 400, height: 800 };
  const fit = Z.fitted(box, 1);
  assert.deepEqual(fit, { width: 400, height: 400 });
  assert.deepEqual(Z.fitted(box, 0.25), { width: 200, height: 800 });
  const z = Z.pinch(Z.NO_ZOOM, 2, { x: 50, y: 30 }, { x: 60, y: 30 });
  assert.deepEqual(z, { scale: 2, x: -40, y: -30 }); // the point at 50 is now at 60: 50 × 2 - 40
  assert.deepEqual(Z.settle({ scale: 0.7, x: 30, y: 9 }, box, fit), Z.NO_ZOOM);
  assert.deepEqual(Z.settle({ scale: 2, x: 900, y: 900 }, box, fit), { scale: 2, x: 200, y: 0 });
  assert.equal(Z.settle(Z.pinch(Z.NO_ZOOM, 99, { x: 0, y: 0 }, { x: 0, y: 0 }), box, fit).scale, Z.MAX_ZOOM);
  assert.equal(Z.tapZoom(Z.NO_ZOOM, { x: 0, y: 0 }, box, fit).scale, Z.TAP_ZOOM);
  assert.deepEqual(Z.tapZoom({ scale: 2, x: 3, y: 3 }, { x: 0, y: 0 }, box, fit), Z.NO_ZOOM);
  assert.deepEqual([Z.axisOf(3, 3), Z.axisOf(9, 2), Z.axisOf(2, -9)], [null, 'x', 'y']);
  assert.deepEqual([Z.turnBy(-100, 0, true, true), Z.turnBy(100, 0, true, true), Z.turnBy(-100, 0, true, false), Z.turnBy(-40, -0.6, true, true), Z.turnBy(-40, 0.6, true, true), Z.turnBy(30, 0, true, true)], [1, -1, 0, 1, 0, 0]);
  assert.deepEqual([Z.closes(100, 0), Z.closes(30, 1), Z.closes(30, 0), Z.closes(-200, -3)], [true, true, false, false]);
});

// ---- back ----

test('back: from every page of Settings to its parent, and to what was open before', () => {
  const path = (...ids) => {
    const s = P.createPanels('room');
    ids.forEach((id) => s.open(id, id === 'call' ? {} : undefined));
    const out = [];
    while (s.back()) out.push(P.topOf(s.get()).id);
    return out;
  };
  assert.deepEqual(path('settings', 'data', 'backup'), ['data', 'settings', 'room']);
  assert.deepEqual(path('settings', 'data', 'deleteAll'), ['data', 'settings', 'room']);
  assert.deepEqual(path('settings', 'help', 'foundCamera', 'call'), ['foundCamera', 'help', 'settings', 'room']);
  assert.deepEqual(path('settings', 'help', 'howWell'), ['help', 'settings', 'room']);
  assert.deepEqual(path('settings', 'room3d'), ['settings', 'room']);
  assert.deepEqual(path('find', 'settings', 'ai'), ['settings', 'find', 'room']);
  for (const id of ['backup', 'restore', 'exportAll', 'privacy', 'deleteAll']) assert.equal(P.PANEL_PARENTS[id], 'data', id);
});

// ---- wording ----

const strings = (x) => (typeof x === 'string' ? [x] : Array.isArray(x) ? x.flatMap(strings) : x && typeof x === 'object' ? Object.values(x).flatMap(strings)
  : typeof x === 'function' ? [[1, 1, '1 MB'], [2, 3, '2 MB'], ['X', 'Y', 'Z']].flatMap((a) => strings(x(...a))) : []);

test('wording: no promise, no price, no sample name', () => {
  const { REWORDED_SETTINGS, ...rest } = Copy;
  for (const s of strings(rest)) {
    assert.doesNotMatch(s, /\b(un)?safe|all clear|guarantee|100 ?%|detects|AI-powered|results go here|detected|hidden from/i, s);
    assert.doesNotMatch(s, /harbour|casa olive|northside|lakeside|IPCAM|\b412\b|1\.8/i, s);
    assert.doesNotMatch(s, /[€$£₹]|a month|a year|start plus|restore\b/i, s);
    assert.doesNotMatch(s, /\w'\w|undefined|NaN/, s);
  }
});

test('wording: from the handoff, or listed with a reason', { skip: !existsSync(join(root, '../round3-handoff/glintguard-handoff/reference/wording.json')) }, () => {
  const w = JSON.parse(readFileSync(join(root, '../round3-handoff/glintguard-handoff/reference/wording.json'), 'utf8'));
  const official = new Set([...Object.values(w.screens).flat(), ...w.spoken]);
  const { REWORDED_SETTINGS, ...rest } = Copy;
  const fixed = new Set();
  const walk = (x) => { if (typeof x === 'string') fixed.add(x); else if (x && typeof x === 'object') Object.values(x).forEach(walk); };
  walk(rest);
  const prototype = readFileSync(join(root, '../round3-handoff/glintguard-handoff/design-source/readable/GlintGuard.logic.js'), 'utf8');
  for (const s of fixed) assert.ok(official.has(s) || s in REWORDED_SETTINGS || prototype.includes(`'${s}'`), `not in the handoff and not in REWORDED_SETTINGS: ${s}`);
  for (const s of Object.keys(REWORDED_SETTINGS)) assert.ok(fixed.has(s), `listed, but not used: ${s}`);
});

test('"How well it works" says what docs/RESULTS.md and docs/ROUND3.md say', () => {
  const results = readFileSync(join(root, 'docs/RESULTS.md'), 'utf8');
  const round3 = readFileSync(join(root, 'docs/ROUND3.md'), 'utf8');
  const [found, alarms, flags, likely] = Copy.HOW_WELL.facts.map((f) => f.value);
  const phone = results.split('\n').find((l) => l.includes('quote this'));
  assert.ok(phone.includes(found.replace(' of ', ' / ')) && phone.includes(alarms));
  assert.match(results, /4 scans, 5 lenses/);
  assert.match(results, /Small sample: 10 scans, 10 lens instances, one room, two lens types/);
  assert.ok(round3.includes(`right ${flags} times`) && round3.includes(`right ${likely}`));
});

test('kept sweeps: a link may try other numbers, but only sensible ones', async () => {
  const { triedOf } = await import('../src/r3/screens/dev/sweeps.ts');
  assert.deepEqual(triedOf('14', '40000'), { views: 14, limitMs: 40000 });
  for (const [v, l] of [[undefined, undefined], ['', ''], ['3', '0'], ['99', '999999'], ['x', 'NaN'], ['6.5', '-1']]) assert.deepEqual(triedOf(v, l), {}, `${v} ${l}`);
});
