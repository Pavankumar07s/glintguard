// The panel of a find and what comes after "It's a camera" (src/r3/panels): only measured facts, honest words for the AI,
// the buttons of every state, the way back between the panels, and the number to call. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildPrompt, validate } from '../src/lib/explain/core.ts';
import { AI, FIND, REPORT } from '../src/r3/data/copy.ts';
import { createDb } from '../src/r3/data/db.ts';
import { findView } from '../src/r3/data/records.ts';
import * as A from '../src/r3/panels/find/about.ts';
import * as E from '../src/r3/panels/safety/emergency.ts';
import { createPanels, topOf } from '../src/r3/shell/panelStack.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const FEATURES = {
  torchGain: 143, driftPx: 1.2, persistence: 0.8, viewsSeen: 4, viewsTotal: 5, areaPx: 9.4, circularity: 0.82, unlitLevel: 21, shape: 0.9, regionPx: 9,
  peak: 187, isolation: 1, crowd: 0, instability: 0.07,
};
const PAIR = [{ kind: 'torchOn', uri: 'on' }, { kind: 'torchOff', uri: 'off' }];
const glint = (verdict, over = {}) => ({
  verdict, score: 0.8765, band: 'look_closer', reasons: ['Seen in 4 of 5 views'], features: FEATURES, windows: 2, photos: PAIR,
  direction: { rel: -62, elevation: 11, heading: { bearing: 10, session: 'a:1' } }, ...over,
});
const NONE = { verdict: 'fine', score: 0, band: 'none', direction: null, reasons: [], features: null, windows: null, photos: [{ kind: 'closeUp', uri: 'wide' }] };

async function made(g, { spotKey = 'middle', label } = {}) {
  const time = fakeTime();
  const db = createDb(new Memory(), { now: time.now, after: time.after, zone: () => ({ name: 'Asia/Kolkata', offsetMin: 330 }) });
  await db.open();
  const { placeId, roomIds: [roomId] } = db.createPlace({ type: 'hotel', name: 'Sea View', unit: 'Room 71', rooms: [{ kind: 'bedroom' }] });
  const { findIds: [id], photos } = db.addFinds(placeId, roomId, { scanId: null, spotKey, label }, [g]);
  await photos;
  const look = async (x) => { time.pass(60_000); await db.addCloseUp(placeId, id, x).photos; };
  return { db, placeId, roomId, id, look, view: () => findView(db.getPlace(placeId).rec, id) };
}
const facts = (v) => Object.fromEntries(A.factsOf(v).map((f) => [f.label, f.value]));

test('facts: only what was measured, and a later look without a shine is not hidden', async () => {
  const s = await made(glint('unsure'));
  assert.deepEqual(facts(s.view()), { 'Shines back': 'Yes', 'Seen from': '1 side' });
  const weak = await made(glint('unsure', { features: { ...FEATURES, torchGain: 40 } }));
  assert.equal(facts(weak.view())['Shines back'], 'Faintly');
  await s.look(NONE);
  assert.equal(s.view().find.verdict, 'fine');
  assert.deepEqual(facts(s.view()), { 'Shines back': 'Sometimes', 'Looked at': '2 times' }, 'two looks are not two sides');
  assert.equal(A.standardText(s.view()), '', '"Nothing in it caught the light" would be wrong');
  const clean = await made(NONE, { spotKey: null });
  assert.deepEqual(facts(clean.view()), { 'Shines back': 'No', 'Seen from': '1 side' });
  assert.equal(A.standardText(clean.view()), FIND.fineText);
  assert.deepEqual(A.factsOf({ observations: [], torchOn: null }), []);
});

test('a look in which another thing may have shone back says nothing about the find', async () => {
  const s = await made(glint('unsure'));
  const before = [facts(s.view()), A.standardText(s.view())];
  await s.look({ ...NONE, verdict: 'unsure', elsewhere: 'beside' });
  assert.deepEqual([facts(s.view()), A.standardText(s.view())], before);
  assert.equal(s.view().find.verdict, 'unsure');
  assert.doesNotMatch(buildPrompt(A.explainFind(s.view()).facts), /not in the last one/);
  assert.deepEqual([s.view().torchOn.sha256, s.view().later.kind], ['sha-on', 'closeUp']);
});

test('more than one thing shone back: then "Shines back: No" is not said', async () => {
  const s = await made(NONE, { spotKey: null });
  await s.look({ ...NONE, verdict: 'unsure', elsewhere: 'several' });
  assert.deepEqual([s.view().find.verdict, facts(s.view())], ['unsure', { 'Seen from': '1 side' }]);
});

test('the panel says when its photos are from a later close-up', async () => {
  const s = await made(glint('unsure'));
  assert.equal(A.laterWords(s.view()), null);
  await s.look(glint('unsure', { windows: null, photos: [{ kind: 'torchOn', uri: 'on2' }, { kind: 'torchOff', uri: 'off2' }, { kind: 'closeUp', uri: 'wide2' }] }));
  assert.equal(A.laterWords(s.view()), REPORT.later);
  s.db.decide(s.placeId, s.id, 'confirmed');
  assert.deepEqual([A.laterWords(s.view()), s.view().later.sha256], [null, 'sha-wide2'], 'the first photo again, and the other one as a further picture');
  const panel = readFileSync(new URL('../src/r3/panels/find/FindPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /laterWords\(view\) \? <Txt/);
  assert.match(panel, /\{later \? <OnePhoto pictureId=\{later\.pictureId\}/);
});

test('something that shone back but not like a lens: neither "No" nor "Nothing in it caught the light"', async () => {
  const other = { ...NONE, otherShine: true };
  const s = await made(other, { spotKey: null });
  assert.deepEqual([facts(s.view()), A.standardText(s.view())], [{ 'Seen from': '1 side' }, FIND.otherShine]);
  const twice = await made(glint('likely', { direction: null }), { spotKey: null });
  await twice.look(other);
  assert.deepEqual(facts(twice.view()), { 'Looked at': '2 times' });
  assert.match(buildPrompt(A.explainFind(twice.view()).facts), /looked like a lens in one look, and not in the last one/);
});

test('the words: the standard ones first, none once the user has decided', async () => {
  const likely = await made(glint('likely', { direction: null }), { spotKey: null });
  assert.equal(A.standardText(likely.view()), FIND.because);
  const s = await made(glint('unsure'));
  assert.equal(A.standardText(s.view()), FIND.unsureText);
  assert.equal(A.explainFind(s.view()).text, FIND.unsureText);
  s.db.decide(s.placeId, s.id, 'mine');
  assert.deepEqual([A.standardText(s.view()), A.explainFind(s.view())], ['', null]);
});

test('facts for the AI: no score, no direction, no name nobody gave, and never more than the panel says', async () => {
  const s = await made(glint('unsure'));
  const p = buildPrompt(A.explainFind(s.view()).facts);
  assert.doesNotMatch(p, /0\.87|87|score|LOOK CLOSER|°|o’clock|Glint 1|Sea View|Room 71|Find it/);
  assert.match(p, /NOT SURE: it was only seen while turning round/);
  assert.match(p, /in 4 of 5 views/);

  const likely = await made(glint('likely', { direction: null }), { spotKey: null, label: 'Desk lamp' });
  const q = buildPrompt(A.explainFind(likely.view()).facts);
  assert.match(q, /“Desk lamp”/);
  assert.match(q, /LOOK CLOSER/);
  await likely.look(NONE);
  assert.equal(likely.view().find.verdict, 'unsure');
  assert.match(buildPrompt(A.explainFind(likely.view()).facts), /shone back in one look, and not in the last one/);

  const none = await made(NONE, { spotKey: null });
  assert.equal(A.explainFind(none.view()), null, 'nothing was measured, so there is nothing to explain');
  const bare = await made(glint('unsure', { features: null }));
  assert.equal(A.explainFind(bare.view()), null);
  assert.equal(A.standardText(bare.view()), FIND.unsureText, 'the standard words are still there');
});

test('what the AI wrote is checked against these facts', async () => {
  const s = await made(glint('unsure'));
  const { facts: f } = A.explainFind(s.view());
  const good = validate('This spot got much brighter when the torch came on and showed up in 4 of 5 views. It is tiny and round, and glass or a screw could do the same. Look at it again up close, a little from the side.', f);
  assert.equal(good.ok, true);
  assert.equal(validate('This is a hidden camera. The room is not safe. There is a camera here.', f).ok, false);
  const extra = validate('This spot got much brighter when the torch came on. It is 3 m away on the shelf. It could be glass or a screw, so it is worth another look. Look at it again up close, a little from the side.', f);
  assert.ok(!extra.ok || !/3 m/.test(extra.text), 'no distance');
});

test('the line under the words: who wrote it, or why not, with a way to ask again', () => {
  const note = (status, over = {}) => A.aiNote({ status, source: 'template', detail: null, errorCode: null, ...over });
  assert.deepEqual(note('done', { source: 'model' }), { text: AI.wrote, busy: false, retry: false });
  assert.deepEqual(note('skipped', { detail: 'Phone is warm' }), { text: 'Phone is warm, so the AI is resting', busy: false, retry: true });
  assert.deepEqual(note('skipped', { detail: 'Battery saver is on' }).text, 'Battery saver is on, so the AI is resting');
  for (const s of ['skipped', 'paused', 'error']) assert.equal(note(s).retry, true, s);
  for (const s of ['queued', 'loading', 'writing']) assert.deepEqual([note(s).busy, note(s).retry], [true, false], s);
  for (const s of ['off', 'unsupported', 'no-model', 'downloading', 'fallback']) assert.equal(note(s), null, s);
  assert.equal(note('error', { errorCode: 'E_AI_STUCK' }), null, 'asking again can’t help');
});

test('buttons of every state', async () => {
  const s = await made(glint('unsure'));
  const of = (o = {}) => A.actionsOf(s.view(), { way: false, readOnly: false, ...o });
  assert.deepEqual(of({ way: true }), { tiles: ['take', 'camera', 'fine'], rows: ['side'] });
  assert.deepEqual(of(), of({ way: true }), 'the same buttons in the same places, also when the direction means nothing now');
  assert.deepEqual(of({ way: true, readOnly: true }), { tiles: [], rows: [] });
  const caseId = s.db.decide(s.placeId, s.id, 'confirmed');
  assert.deepEqual(of({ way: true }), { tiles: ['what', 'report', 'fine'], rows: ['take'] });
  assert.deepEqual(of({ readOnly: true }).tiles, ['report']);
  s.db.closeCase(s.placeId, caseId, 'notCamera');
  assert.deepEqual(of(), { tiles: ['again', 'report', 'wrong'], rows: [] }, 'the corrected report');
  s.db.flagAgain(s.placeId, s.id);
  assert.deepEqual(of().tiles, ['take', 'camera', 'fine']);
  const fine = await made(NONE, { spotKey: null });
  assert.deepEqual(A.actionsOf(fine.view(), { way: false, readOnly: false }), { tiles: ['again', 'wrong'], rows: [] });
});

test('the way back: every safety panel leads to its parent, and the steps to the find', () => {
  const p = createPanels('room');
  const at = () => topOf(p.get()).id;
  const about = { findId: 'f' };
  p.open('find', about);
  p.open('safe', about);
  p.open('leaveFirst', about);
  p.open('call', about);
  assert.deepEqual([p.back() && at(), p.back() && at(), p.back() && at()], ['leaveFirst', 'safe', 'find']);
  p.open('safe', about);
  p.open('steps', about);
  p.open('tell', about);
  assert.deepEqual([p.back() && at(), p.back() && at()], ['steps', 'find'], 'not to the question that was answered');
  assert.deepEqual(topOf(p.get()).params, about);
  p.open('steps', about);
  p.open('policeRef', about);
  p.back();
  assert.equal(at(), 'steps');
  p.open('find', about);
  p.open('correct', { ...about, why: 'mine' });
  p.back();
  assert.equal(at(), 'find');
});

test('the number to call: what was chosen, else the network, else the SIM, else India', () => {
  const of = (...a) => { const e = E.emergencyOf(...a); return [e.country?.code ?? null, e.number]; };
  assert.deepEqual(of(null, '', ''), ['IN', '112']);
  assert.deepEqual(of(null, 'GB', 'IN'), ['GB', '999']);
  assert.deepEqual(of('JP', 'GB', 'IN'), ['JP', '110']);
  assert.deepEqual(of(null, 'FR', 'IN'), [null, '112'], 'never another country’s name');
  assert.deepEqual(of(E.OTHER_COUNTRY, 'US', 'US'), [null, '112']);
  assert.deepEqual(of('??', 'US', ''), ['US', '911'], 'a value nobody could choose is no choice');
  for (const now of [E.emergencyOf('US', '', ''), E.emergencyOf(E.OTHER_COUNTRY, '', '')]) {
    const on = E.countryChoices(now).filter((c) => c.on);
    assert.deepEqual([on.length, on[0].number], [1, now.number]);
  }
});

test('steps: the first one that isn’t ticked, in any order', () => {
  assert.equal(E.currentStep([true, true, false, false, false]), 3);
  assert.equal(E.currentStep([false, true, true, true, true]), 1);
  assert.equal(E.currentStep([true, true, true, true, true]), null);
});
