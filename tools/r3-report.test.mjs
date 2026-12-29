// Round 3 reports (src/r3/report): the dot on the room picture, the summary and its standard sentences, and what may be sent.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildPrompt, validate } from '../src/lib/explain/core.ts';
import { AI } from '../src/r3/data/copy.ts';
import { createDb } from '../src/r3/data/db.ts';
import { drawnMarks, SMALL_PICTURE } from '../src/r3/data/records.ts';
import { reportOfFind, reportOfPlace, toSpec } from '../src/r3/data/report.ts';
import * as M from '../src/r3/report/mark.ts';
import * as S from '../src/r3/report/summary.ts';
import { placeInRoom, stageOf } from '../src/r3/shell/stage.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const zone = () => ({ name: 'Asia/Kolkata', offsetMin: 330 });
const HERE = { bearing: 20, session: 'a:1' };
const FEATURES = {
  torchGain: 143, driftPx: 1.2, persistence: 0.8, viewsSeen: 4, viewsTotal: 5, areaPx: 9.4, circularity: 0.82, unlitLevel: 21, shape: 0.9, regionPx: 9,
  peak: 187, isolation: 1, crowd: 0, instability: 0.07,
};
const glint = (over = {}) => ({
  verdict: 'unsure', score: 0.9, band: 'look_closer', reasons: [], features: FEATURES, windows: 2,
  photos: [{ kind: 'torchOn', uri: 'on' }, { kind: 'torchOff', uri: 'off' }], direction: { rel: 0, elevation: 0, heading: HERE }, ...over,
});

async function place(rooms = [{ kind: 'bedroom' }], unit = 'Room 71') {
  const time = fakeTime();
  const memory = new Memory();
  const db = createDb(memory, { now: time.now, after: time.after, zone });
  await db.open();
  const p = db.createPlace({ type: 'hotel', name: 'Sea View', unit, rooms });
  const scan = (roomId, states = ['done', 'done', 'done'], state = 'done') => {
    const spots = ['middle', 'bed', 'desk'].map((key, i) => ({
      key, state: states[i], startedAt: null, endedAt: null, coverage: new Array(72).fill(states[i] === 'done' ? 1 : 0), heading: states[i] === 'done' ? HERE : null,
    }));
    const id = db.startScan(p.placeId, roomId, { spots, appVersion: '1', phoneModel: 'x' });
    db.setScanState(p.placeId, id, state, state === 'paused' ? 'saved' : null);
    return id;
  };
  return { ...p, db, memory, time, scan, rec: () => db.getPlace(p.placeId).rec };
}

test('the dot is where the small room picture shows that direction', () => {
  // The old pictures: they can still be on a phone, so these never change
  assert.deepEqual(M.THUMB_VIEW, { yaw: -34, pitch: -33, back: 9, lookAt: 0.86, focal: 1.45 });
  const at = (rel, el) => M.onThumb(placeInRoom(rel, el));
  const [ahead, left, floor] = [at(0, 0), at(-90, 0), at(0, -80)];
  assert.ok(ahead[0] > 0.5 && ahead[1] < 0.5, 'the wall ahead is at the back, on the right');
  assert.ok(left[0] < 0.5 && left[1] < 0.5, 'the left wall is on the left');
  assert.ok(floor[1] > ahead[1], 'the floor is lower');
  for (const [rel, el] of [[90, 0], [180, 0], [0, 80]]) assert.equal(at(rel, el), null, 'that wall, or the ceiling, is not in the picture');
});

test('the dot on a new small picture is where the picture itself says', async () => {
  const kt = readFileSync(new URL('../modules/glint/android/src/main/java/expo/modules/glint/RoomSmall.kt', import.meta.url), 'utf8');
  assert.equal(Number(/const val VERSION = (\d+)/.exec(kt)[1]), SMALL_PICTURE, 'RoomSmall.kt and records.ts go up together');
  const look = { v: SMALL_PICTURE, from: 'shape', marks: [[359.9, 0.1, 0.4, 0.3], [90, -10, -1, -1], [2, 0, 0.6, 0.6]] };
  assert.deepEqual(M.onLook(look, 0, 0), [0.4, 0.3], 'the nearest, also across the 0');
  assert.equal(M.onLook(look, 90, -10), null, 'hidden in the picture');
  assert.equal(M.onLook(look, 45, 0), null, 'nobody worked it out: no dot rather than a wrong one');
  assert.equal(M.onLook({ ...look, marks: [] }, 0, 0), null);
  const s = await place();
  const [roomId] = s.roomIds;
  const scanId = s.scan(roomId);
  const { findIds: [id], photos } = s.db.addFinds(s.placeId, roomId, { scanId, spotKey: 'middle' }, [glint()]);
  await photos;
  const from = { scanId, spotKey: 'middle', heading: HERE };
  s.memory.entries.set('roompic.1', 'x');
  await s.db.linkRoomPicture(s.placeId, roomId, 'roompic.1', from, 'small', look);
  assert.deepEqual(M.markOf(s.rec(), id), [0.4, 0.3]);
  assert.deepEqual(s.db.smallPicturesToMake(), []);
  // Another find from the same spot, of a turn whose picture was not kept: its dot is missing until the picture is made again
  const more = s.db.addFinds(s.placeId, roomId, { scanId, spotKey: 'middle' }, [glint({ direction: { rel: -40, elevation: 5, heading: HERE } })]);
  await more.photos;
  assert.equal(M.markOf(s.rec(), more.findIds[0]), null);
  assert.deepEqual(s.db.smallPicturesToMake().map((r) => r.pictureId), ['roompic.1']);
  const marks = drawnMarks(stageOf(s.rec(), roomId));
  assert.equal(marks.length, 2);
  await s.db.renewThumb(s.placeId, roomId, 'roompic.1', { thumb: 'again', look: { ...look, marks: marks.map(([r, e], i) => [r, e, i ? -1 : 0.2, i ? -1 : 0.7]) } });
  assert.deepEqual([M.markOf(s.rec(), id), M.markOf(s.rec(), more.findIds[0]), s.db.smallPicturesToMake()], [[0.2, 0.7], null, []], 'one that is hidden in it is no reason to go on');
  s.memory.entries.set('roompic.2', 'x');
  await s.db.linkRoomPicture(s.placeId, roomId, 'roompic.2', from, 'small');
  assert.deepEqual(M.markOf(s.rec(), id), M.onThumb(placeInRoom(0, 0)), 'another picture, without places: nothing is left of the first');
});

test('the room picture of a report: the small one with a dot, or none', async () => {
  const s = await place();
  const [roomId] = s.roomIds;
  const scanId = s.scan(roomId);
  const { findIds: [id], photos } = s.db.addFinds(s.placeId, roomId, { scanId, spotKey: 'middle' }, [glint()]);
  await photos;
  assert.equal(M.markOf(s.rec(), id), null, 'no picture yet');
  s.memory.entries.set('roompic.1', 'x');
  await s.db.linkRoomPicture(s.placeId, roomId, 'roompic.1', { scanId, spotKey: 'middle', heading: HERE }, 'small');
  const mark = M.markOf(s.rec(), id);
  assert.equal(mark.length, 2);
  const [first] = reportOfFind(s.rec(), id, { mark }).pictures;
  assert.deepEqual([first.what, first.pictureId, first.mark], ['room', s.rec().rooms[0].thumbId, mark], 'the 3D file can’t be shown on a page');
  await s.db.linkRoomPicture(s.placeId, roomId, 'roompic.1', { scanId, spotKey: 'middle', heading: { ...HERE, session: 'b:1' } }, 'small');
  assert.equal(M.markOf(s.rec(), id), null, 'not comparable: no dot rather than a wrong one');
  await s.db.linkRoomPicture(s.placeId, roomId, 'roompic.1', { scanId, spotKey: 'middle', heading: HERE }, null);
  assert.ok(reportOfFind(s.rec(), id).pictures.every((p) => p.what === 'photo'));
});

const NEVER = /\bsafe\b|\bclear\b|camera-free|\byou\b|guarantee|LOOK CLOSER|score/i;

test('summary of a find: what was seen and what the guest said, never who did it', async () => {
  const s = await place();
  const { findIds: [id], photos } = s.db.addFinds(s.placeId, s.roomIds[0], { scanId: null, spotKey: 'middle' }, [glint()]);
  await photos;
  const ex = S.summaryOfFind(s.rec(), id);
  assert.equal(ex.text, 'Something in “Bedroom” shone back in the torch light. It got much brighter when the torch came on. It reflected the torch in 4 of 5 views. '
    + 'Glass, metal or a screw could do the same. The guest has not said what it is. The photos and times are on this page.');
  assert.equal(validate(ex.text, ex.facts).ok, true, 'the standard sentences pass the same check');
  assert.doesNotMatch(buildPrompt(ex.facts), /0\.9|LOOK CLOSER|Sea View|Room 71/);
  s.db.decide(s.placeId, id, 'confirmed');
  const c = S.summaryOfFind(s.rec(), id);
  assert.match(c.text, /The guest marked it as a camera\./);
  assert.equal(validate(c.text, c.facts).ok, true);
  assert.doesNotMatch(c.text, NEVER);
  const { findIds: [bare] } = s.db.addFinds(s.placeId, s.roomIds[0], { scanId: null, spotKey: null }, [glint({ features: null })]);
  assert.equal(S.summaryOfFind(s.rec(), bare), null);
});

test('summary of a place: every room that wasn’t scanned or finished is named', async () => {
  const s = await place([{ kind: 'bedroom' }, { kind: 'bathroom' }, { kind: 'living' }]);
  assert.equal(S.summaryOfPlace(s.rec()), null, 'nothing was scanned');
  const [bed, bath, living] = s.roomIds;
  s.scan(bed);
  let ex = S.summaryOfPlace(s.rec());
  assert.match(ex.text, /^1 of 3 rooms was scanned\. No mark is left to look at in what was scanned\. “Bathroom” and “Living room” were not scanned\. A scan can miss/);
  assert.equal(ex.facts.caveat.strict, true);
  s.scan(bath, ['done', 'todo', 'todo'], 'paused');
  s.scan(living, ['todo', 'todo', 'todo'], 'paused');
  const { findIds: [id] } = s.db.addFinds(s.placeId, bed, { scanId: null, spotKey: null }, [glint()]);
  ex = S.summaryOfPlace(s.rec());
  assert.match(ex.text, /^2 of 3 rooms were scanned\. Something in “Bedroom” still needs a closer look\. The last scan of “Bathroom” was not finished\. “Living room” was not scanned\./);
  assert.equal(validate(ex.text, ex.facts).ok, true);
  assert.doesNotMatch(ex.text, NEVER);
  s.db.decide(s.placeId, id, 'confirmed');
  assert.match(S.summaryOfPlace(s.rec()).text, /The guest marked something as a camera in “Bedroom”\. The last/);
});

test('the AI’s words go into a report only when they are finished and speak about the guest', () => {
  const template = 'The room was scanned.';
  assert.deepEqual(S.summaryText({ source: 'template', text: template, template }), { text: template, byAi: false });
  assert.deepEqual(S.summaryText({ source: 'draft', text: 'The guest', template }), { text: template, byAi: false });
  assert.deepEqual(S.summaryText({ source: 'model', text: 'You scanned your room.', template }), { text: template, byAi: false });
  assert.deepEqual(S.summaryText({ source: 'model', text: 'The guest scanned the room.', template }), { text: `The guest scanned the room. ${AI.wrote}.`, byAi: true });
});

test('hiding the room number hides it in the summary too, and in everything that is sent', async () => {
  const s = await place([{ kind: 'bedroom', name: 'Bedroom 71' }]);
  const { findIds: [id], photos } = s.db.addFinds(s.placeId, s.roomIds[0], { scanId: s.scan(s.roomIds[0]), spotKey: 'middle' }, [glint()]);
  await photos;
  for (const make of [(o) => reportOfFind(s.rec(), id, { ...o, summary: S.summaryOfFind(s.rec(), id).text }), (o) => reportOfPlace(s.rec(), { ...o, summary: S.summaryOfPlace(s.rec()).text })]) {
    const spec = (hideUnit) => JSON.stringify(toSpec(make({ hideUnit }), new Map()));
    assert.match(spec(false), /71/);
    assert.doesNotMatch(spec(true), /71/);
  }
});
