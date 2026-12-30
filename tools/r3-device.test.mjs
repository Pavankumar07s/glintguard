// Talking to the app (046 to 049), App lock, and what is seen outside the app (101 and 103): which questions are understood, that
// the answers come from the scan, one turn at a time, when the app locks, the note about a paused scan with the real store, the
// widget, and wording. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as Copy from '../src/r3/data/copyDevice.ts';
import { SCAN, SPOTS } from '../src/r3/data/copy.ts';
import { createDb } from '../src/r3/data/db.ts';
import { gapsOf } from '../src/r3/data/gaps.ts';
import { roomView } from '../src/r3/data/records.ts';
import { newScan, next } from '../src/r3/data/scanMachine.ts';
import { pageOf } from '../src/r3/lock/lateLink.ts';
import { LOCK_AFTER_MS, lockAtStart, nextLock } from '../src/r3/lock/lockRules.ts';
import { createNotice, endScan, idOf, noticeOf, refOf } from '../src/r3/outside/notice.ts';
import { widgetOf } from '../src/r3/outside/widget.ts';
import { answerTo, sceneOf } from '../src/r3/talk/answers.ts';
import { heard, intentOf, spokenWords } from '../src/r3/talk/intents.ts';
import { CHIPS_MS, createTalk } from '../src/r3/talk/talk.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const { TALK } = Copy;
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(root + p, 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---- what was asked ----

test('questions: the short list, in the ways people say it', () => {
  const says = {
    check: ['Can you check the smoke alarm too?', 'check this lamp', 'Please look at that', 'can you scan the clock', 'have a look at the mirror', 'Check behind the TV', 'check it'],
    why: ['Why do I have to move?', 'why should I go there', 'Why must I stand by the bed', 'why three spots', 'why do I need to turn'],
    recording: ['Is it recording me right now?', 'is it recording', 'am I being filmed', 'Can it see me?', 'can they hear me', 'is somebody watching me', 'has it recorded me'],
    where: ['Where do I go?', 'where should I go now', 'Where next?', 'what now', 'where do I stand', 'which way', 'What’s next?', 'what do I do now', 'where should I look'],
    found: ['What did you find?', 'did you find anything', 'found anything?', 'Anything so far?', 'what have you found', 'can you see anything', 'is there a camera in here', 'how many things did you find'],
    far: ['How far is it?', 'how far away', 'how close am I', 'How many metres', 'what is the distance'],
    stop: ['Stop', 'stop.', 'Pause', 'please stop now', 'Stop scanning', 'OK stop', 'pause the scan'],
  };
  for (const [intent, list] of Object.entries(says)) for (const s of list) assert.equal(intentOf(s), intent, s);
});

test('questions: never a guess', () => {
  const none = [
    '', '   ', '?!', 'hello', 'What time is it', 'Is this room safe?', 'am I safe', 'is it safe here', 'call the police', 'who put it there',
    'where is it', 'where is the camera', 'don’t stop', 'do not check that', 'never stop scanning', 'stop recording me', 'the bus stop is far', 'I can’t stop thinking',
    'are you recording me', 'is this app recording me', 'is my phone listening', 'do you watch me', 'did you check the lamp', 'have you checked it',
    'what should I check', 'how do I check the lamp', 'scan the room', 'check the whole house', 'check the time', 'check', 'how long does it take', 'how many rooms', 'tell me a joke', 'नमस्ते',
  ];
  for (const s of none) assert.equal(intentOf(s), null, s);
});

test('questions: another way it may have been meant only counts when nothing else is possible', () => {
  assert.deepEqual(heard('how far', ['stop']), { intent: 'far', text: 'how far' });
  assert.deepEqual(heard('how fur', ['how far', 'how far is it']), { intent: 'far', text: 'how far' });
  assert.equal(heard('blah', ['stop', 'how far']).intent, null);
  assert.deepEqual(heard('blah'), { intent: null, text: 'blah' });
  assert.equal(spokenWords(' is it recording me '), 'Is it recording me');
});

// ---- the answers ----

const scene = (o = {}) => ({ phase: 'scanning', checking: false, go: '', arrow: false, marks: 0, kept: 0, torchWeak: false, ...o });
const said = (intent, o) => answerTo(intent, scene(o)).text;

test('answers: from the state of the scan', () => {
  const A = TALK.answers;
  assert.deepEqual([said('check'), said('check', { phase: 'paused' }), said('check', { phase: 'moving' }), said('check', { checking: true })], [A.check, A.checkLater, A.checkNext, A.checkOver]);
  assert.equal(said('where', { phase: 'moving', go: 'Now stand beside the bed.' }), 'Now stand beside the bed.');
  assert.deepEqual([said('where'), said('where', { arrow: true }), said('where', { phase: 'paused' }), said('where', { phase: 'lost' }), said('where', { checking: true }), said('where', { phase: 'holdStill' })],
    [A.whereTurn, A.whereArrow, A.wherePaused, SCAN.lost, A.whereWait, SCAN.hold]);
  assert.deepEqual([said('found'), said('found', { torchWeak: true }), said('found', { marks: 1 }), said('found', { kept: 1, marks: 1 }), said('found', { kept: 3 }), said('found', { phase: 'holdStill' })],
    [A.foundNone, A.foundWeak, A.foundMark, A.foundSome(1), A.foundSome(3), A.foundHold]);
  assert.match(A.foundSome(1), /1 thing shone back.*it is\./);
  assert.match(A.foundSome(3), /3 things shone back.*they are\./);
  assert.deepEqual([said('recording'), said('recording', { kept: 1 })], [A.recording, A.recordingFound]);
  assert.deepEqual([said('far'), said('far', { marks: 1 })], [A.far, A.far]);
  assert.equal(answerTo('stop', scene()).act, 'pause');
});

test('answers: whether something was found is never given away by what is said aloud', () => {
  for (const intent of ['found', 'recording', 'far']) {
    for (const o of [{}, { marks: 1 }, { kept: 2 }, { torchWeak: true }]) assert.equal(answerTo(intent, scene(o)).about, 'find', `${intent} ${JSON.stringify(o)}`);
  }
  for (const intent of ['check', 'why', 'where', 'stop']) assert.equal(answerTo(intent, scene()).about, 'other', intent);
});

let serial = 0;
const zone = () => ({ name: 'Asia/Kolkata', offsetMin: 330 });
async function opened(memory = new Memory(), time = fakeTime()) {
  const db = createDb(memory, { now: time.now, after: time.after, zone, newId: () => `x${++serial}` });
  await db.open();
  await db.flush();
  return { db, memory, time };
}
const visit = (key, state = 'todo', done = 0) => ({ key, state, startedAt: null, endedAt: null, coverage: Array.from({ length: 72 }, (_, i) => (i < done ? 1 : 0)), heading: null });
const BED = () => SPOTS.bedroom.map((s) => visit(s.key));
const glint = (verdict = 'unsure') => ({ verdict, score: 0.7, band: 'uncertain', direction: null, reasons: [], features: null, windows: 3, photos: [] });
async function scanned(s, spots = BED(), name = 'Sea View') {
  const { placeId, roomIds: [roomId] } = s.db.createPlace({ type: 'other', name, unit: 'Room 71', rooms: [{ kind: 'bedroom' }] });
  const scanId = s.db.startScan(placeId, roomId, { spots, appVersion: '1', phoneModel: 'x' });
  await s.db.flush();
  return { placeId, roomId, scanId };
}

test('answers: only what this scan has stored counts, and nothing the user called harmless', async () => {
  const s = await opened();
  const p = await scanned(s);
  const old = s.db.addFinds(p.placeId, p.roomId, { scanId: null, spotKey: null }, [glint('likely')]);
  const made = s.db.addFinds(p.placeId, p.roomId, { scanId: p.scanId, spotKey: 'middle' }, [glint(), glint(), glint()]);
  assert.ok(old);
  s.db.decide(p.placeId, made.findIds[0], 'mine');
  const machine = next(newScan('bedroom'), { type: 'start', device: { battery: 80, charging: false, freeBytes: 5e9, torch: true, orientation: true } }).machine;
  const rec = s.db.getPlace(p.placeId).rec;
  const of = (at) => sceneOf({ machine, sweep: 'running', marks: [] }, rec, at, null);
  assert.deepEqual([of(p).kept, of(null).kept, of(p).phase, of(p).arrow, of(p).checking], [2, 0, 'scanning', false, false]);
});

test('"stop" pauses a scan wherever it is, and is never taken for "I’m there"', () => {
  let m = next(newScan('bedroom'), { type: 'start', device: { battery: 80, charging: false, freeBytes: 5e9, torch: true, orientation: true } }).machine;
  const paused = next(m, { type: 'interrupt', why: 'user' }).machine;
  assert.deepEqual([paused.phase, paused.paused.why], ['paused', 'user']);
  m = { ...m, phase: 'moving', at: 1, sweep: null };
  const still = next(m, { type: 'interrupt', why: 'user' }).machine;
  assert.deepEqual([still.phase, still.at, still.paused.from], ['paused', 1, 'moving']);
  assert.equal(next(still, { type: 'interrupt', why: 'user' }).machine, still);
});

// ---- one turn ----

function turn(o = {}) {
  const time = fakeTime();
  const log = [];
  const at = { place: 'scanning 0', allowed: true, here: true, fail: {}, aloud: true, ...o };
  const talk = createTalk({
    available: () => at.here,
    permit: async () => { log.push('permit'); return at.allowed; },
    start: async (l) => { log.push(`start ${l}`); if (at.fail[l]) throw Object.assign(new Error('x'), { code: at.fail[l] }); },
    stop: () => log.push('stop'), cancel: () => log.push('cancel'), languages: ['en-IN', 'en-US'],
    answer: (intent) => answerTo(intent, scene()), pause: () => log.push('pause'),
    say: (text, about, { stay } = {}) => { log.push(`${about}: ${text}${stay ? ' (stays)' : ''}`); return at.aloud; },
    show: (t) => log.push(`you: ${t}`), clear: () => log.push('clear'), hush: () => log.push('hush'), fx: (n) => log.push(`fx ${n}`),
    after: time.after, place: () => at.place,
  });
  const go = async (...events) => { talk.tap(); await tick(); events.forEach((e) => talk.event(e)); };
  return { talk, log, time, at, go, phase: () => talk.get().phase };
}
const FINAL = (text, alternatives = []) => ({ kind: 'final', text, alternatives });

test('a turn: nothing before the tap; then listening, the question, its answer, and the line back to the scan', async () => {
  const { talk, log, time, go, phase } = turn();
  talk.event({ kind: 'ready' });
  talk.event(FINAL('stop'));
  assert.deepEqual([phase(), log], ['off', []], 'a result that nobody asked for');
  await go();
  assert.deepEqual([phase(), log], ['opening', ['permit', 'hush', 'clear', 'fx listen', 'start en-IN']]);
  talk.event({ kind: 'ready' });
  assert.equal(phase(), 'listening');
  talk.event({ kind: 'level', level: 0.8 });
  const first = talk.level();
  assert.ok(first > 0 && first < 0.8 && talk.level() > first, 'it follows the voice, softly');
  talk.line('Hold on', 'other');
  talk.line(SCAN.nearly, 'other');
  talk.event({ kind: 'end' });
  assert.equal(phase(), 'thinking');
  talk.event(FINAL('why do I have to move'));
  assert.equal(log.at(-1), 'you: Why do I have to move');
  time.pass(2600);
  assert.deepEqual([talk.get(), log.at(-1)], [{ phase: 'answering', aloud: true }, `other: ${TALK.answers.why}`]);
  assert.ok(!log.some((x) => x.includes('Hold on') || x.includes(SCAN.nearly)), 'the scan waits');
  time.pass(10_000);
  assert.deepEqual([phase(), log.slice(-2)], ['off', ['clear', `other: ${SCAN.nearly}`]]);
  talk.line('Next', 'other');
  assert.equal(log.at(-1), 'other: Next');
  assert.ok(!log.includes('cancel'), 'the microphone was let go by itself');
});

test('a turn: a line of the scan that is no longer true is dropped', async () => {
  const { talk, log, at, go } = turn();
  await go({ kind: 'ready' });
  talk.line(SCAN.nearly, 'other');
  at.place = 'moving 1';
  talk.close();
  assert.ok(log.includes('cancel') && !log.some((x) => x.includes(SCAN.nearly)));
});

test('a turn: not understood gives the two questions, and tapping one answers it', async () => {
  const { talk, log, time, go, phase } = turn();
  await go({ kind: 'ready' }, FINAL('tell me a joke'));
  time.pass(2600);
  assert.deepEqual([phase(), log.at(-1)], ['missed', `other: ${TALK.sorry} (stays)`]);
  talk.choose('check');
  assert.equal(log.at(-1), 'you: Can you check the smoke alarm too?');
  time.pass(2600);
  assert.equal(log.at(-1), `other: ${TALK.answers.check}`);
  time.pass(CHIPS_MS * 2);
  assert.equal(phase(), 'off');
  for (const code of ['no-speech', 'no-match', 'timeout', 'failed']) {
    await go({ kind: 'ready' }, { kind: 'error', code });
    assert.equal(phase(), 'missed', code);
  }
  time.pass(CHIPS_MS);
  assert.equal(phase(), 'off', 'they don’t stay for ever');
});

test('a turn: refused, taken, or not possible: it says which, and never listens', async () => {
  let x = turn({ allowed: false });
  await x.go();
  assert.deepEqual([x.phase(), x.log.some((l) => l.startsWith('start'))], ['refused', false]);
  x = turn({ here: false });
  await x.go();
  assert.deepEqual([x.phase(), x.log.includes('permit')], ['unable', false], 'then the microphone isn’t even asked for');
  x = turn({ fail: { 'en-IN': 'E_SPEECH_UNAVAILABLE' } });
  await x.go();
  assert.equal(x.phase(), 'unable');
  x = turn({ fail: { 'en-IN': 'E_SPEECH_PERMISSION' } });
  await x.go();
  assert.equal(x.phase(), 'refused');
  x = turn();
  await x.go({ kind: 'error', code: 'microphone' });
  assert.equal(x.phase(), 'busy');
});

test('a turn: another kind of English when the phone lacks one, then it says it can’t', async () => {
  const { talk, log, go, phase } = turn();
  await go({ kind: 'error', code: 'language' });
  await tick();
  assert.deepEqual([phase(), log.at(-1)], ['opening', 'start en-US']);
  talk.event({ kind: 'error', code: 'language' });
  assert.equal(phase(), 'unable');
});

test('a turn: a second tap ends the question; back, another page and the end of the app let go of the microphone', async () => {
  let x = turn();
  await x.go({ kind: 'ready' });
  x.talk.tap();
  assert.deepEqual([x.phase(), x.log.at(-1)], ['thinking', 'stop']);
  x.talk.event(FINAL('stop'));
  x.time.pass(2600);
  assert.ok(x.log.includes('pause'));
  x = turn();
  await x.go({ kind: 'ready' });
  x.talk.hidden();
  assert.deepEqual([x.phase(), x.log.includes('cancel')], ['off', true]);
  x = turn();
  await x.go({ kind: 'ready' });
  x.talk.dispose();
  assert.equal(x.log.at(-1), 'cancel');
  x.talk.event(FINAL('stop'));
  x.time.pass(60_000);
  assert.equal(x.log.at(-1), 'cancel', 'nothing after it');
  // Android's own question hides the app: that is no reason to give up
  x = turn();
  x.talk.tap();
  x.talk.hidden();
  await tick();
  assert.equal(x.phase(), 'opening');
});

test('the words that were said go nowhere but the screen, and the microphone opens from one place only', () => {
  const talk = ['src/r3/talk/talk.ts', 'src/r3/talk/intents.ts', 'src/r3/talk/answers.ts', 'src/r3/screens/camera/Talk.tsx'].map(read).join('\n');
  assert.doesNotMatch(talk, /console\.|setPref|vaultWrite|aiGenerate|darkLog|fetch\(/);
  assert.equal([...talk.matchAll(/startListening\(/g)].length, 1);
  assert.equal([...read('src/r3/talk/talk.ts').matchAll(/deps\.start\(/g)].length, 1);
});

// ---- App lock ----

const steps = (s, ...events) => events.reduce(nextLock, s);
const open = steps(lockAtStart(true), { type: 'asking' }, { type: 'answered', result: 'ok', possible: true });

test('lock: at the start, and after 30 seconds away', () => {
  assert.deepEqual([lockAtStart(true).locked, lockAtStart(true).ask, lockAtStart(false).locked], [true, true, false]);
  assert.deepEqual([open.locked, open.ask, open.asking], [false, false, false]);
  const away = (ms, from = open) => steps(from, { type: 'hidden', t: 1000 }, { type: 'shown', t: 1000 + ms });
  assert.equal(away(LOCK_AFTER_MS - 1).locked, false);
  assert.deepEqual([away(LOCK_AFTER_MS).locked, away(LOCK_AFTER_MS).ask], [true, true]);
  assert.equal(steps(open, { type: 'hidden', t: 0 }).away, true, 'nothing is drawn while it is away');
  assert.equal(away(1e9, lockAtStart(false)).locked, false, 'only when it is on');
  // Two short times don't add up
  assert.equal(steps(away(20_000), { type: 'hidden', t: 50_000 }, { type: 'shown', t: 70_000 }).locked, false);
});

test('lock: "cancel" leaves the page with its button, and never opens Android’s page in a circle', () => {
  const asked = steps(lockAtStart(true), { type: 'asking' });
  // On Android 10 the PIN page hides the app, and comes back before or after its answer
  for (const back of [
    [{ type: 'hidden', t: 0 }, { type: 'answered', result: 'cancelled', possible: true }, { type: 'shown', t: 5 }],
    [{ type: 'hidden', t: 0 }, { type: 'shown', t: 5 }, { type: 'answered', result: 'cancelled', possible: true }],
  ]) {
    const s = steps(asked, ...back);
    assert.deepEqual([s.locked, s.ask, s.asking, s.failed], [true, false, false, false]);
    assert.equal(steps(s, { type: 'hidden', t: 9 }, { type: 'shown', t: 10 }).ask, true, 'opened anew, it asks by itself');
  }
  // A long time on the PIN page is not a long time away
  const slow = steps(asked, { type: 'hidden', t: 0 }, { type: 'answered', result: 'ok', possible: true }, { type: 'shown', t: 90_000 });
  assert.deepEqual([slow.locked, slow.ask, slow.away], [false, false, false]);
  assert.deepEqual([steps(asked, { type: 'answered', result: 'failed', possible: true })].map((s) => [s.locked, s.failed]), [[true, true]]);
  assert.equal(steps(asked, { type: 'answered', result: 'unavailable', possible: true }).locked, true, 'only for now');
});

test('lock: without a screen lock on the phone it goes off, or nobody could ever come in', () => {
  const s = steps(lockAtStart(true), { type: 'asking' }, { type: 'answered', result: 'unavailable', possible: false });
  assert.deepEqual([s.on, s.locked], [false, false]);
  assert.deepEqual([steps(lockAtStart(false), { type: 'switched', on: true })].map((x) => [x.on, x.locked, x.ask]), [[true, false, false]]);
});

test('lock: no camera and no back button behind it, and "reset" can’t take it away', () => {
  for (const f of ['CameraScreen', 'GuideScreen', 'MessageScreen', 'practice/PracticeScreen', 'tests/LightsOffScreen', 'tests/TwoLightScreen']) {
    assert.match(read(`src/r3/screens/${f}.tsx`), /const inFront = useInFront\(\)/, f);
  }
  assert.match(read('src/r3/shell/useBack.ts'), /useInFront\(\)/);
  assert.match(read('src/lib/settings.ts'), /reset\(\) \{[^}]*appLock: state\.appLock/);
  assert.match(read('src/r3/lock/lock.ts'), /Glint\.setSecure\(/);
});

test('a link that comes while it is locked', () => {
  assert.equal(pageOf('glintguard://r3/camera?placeId=a&resume=1'), '/r3/camera?placeId=a&resume=1');
  assert.equal(pageOf('glintguardr3:///r3/home'), '/r3/home');
  assert.deepEqual([pageOf('glintguard://'), pageOf('nonsense')], [null, null]);
});

// ---- the note about a paused scan ----

function note(s, o = {}) {
  const log = [];
  const at = { on: true, may: false, answer: true, undecided: false };
  const n = createNotice({
    db: s.db, show: (x) => { log.push(x); return at.on; }, hide: () => log.push('hide'),
    ask: async () => { log.push('ask'); at.may = false; at.on = at.answer; return at.answer; }, mayAsk: () => at.may, undecided: () => at.undecided,
    remember: (id) => log.push(`remember ${id}`),
  }, o.up ?? null);
  s.db.subscribe(n.look);
  const settle = async () => { for (let i = 0; i < 5; i++) { await s.db.flush(); await tick(); } return log.splice(0); };
  return { n, at, settle };
}

test('the note: which spot is next, how much of it is done, and no name of a place or room', async () => {
  const s = await opened();
  const p = await scanned(s, [visit('middle', 'done', 72), visit('bed', 'todo', 5), visit('desk')]);
  const scan = (o = {}) => ({ ...s.db.getPlace(p.placeId).rec.scans[0], ...o });
  const n = noticeOf(p.placeId, scan({ pausedWhy: 'hidden' }));
  assert.deepEqual([n.id, n.spot, n.total, n.nextSpot], [idOf(p), 2, 3, 'stand beside the bed']);
  assert.ok(n.part > 0 && n.part < 0.5);
  assert.equal(n.page, `/r3/camera?placeId=${p.placeId}&roomId=${p.roomId}&resume=1`);
  assert.match(n.page, /^\/[A-Za-z0-9._~/?&=%+-]{0,400}$/, 'AppLinks.kt');
  assert.doesNotMatch(JSON.stringify(n), /Sea|View|71|Bedroom/);
  assert.equal(noticeOf(p.placeId, scan({ pausedWhy: 'saved' })).part, 0, 'that spot starts over');
  const all = noticeOf(p.placeId, scan({ spots: [visit('middle', 'done', 72), visit('bed', 'skipped')] }));
  assert.deepEqual([all.spot, all.part, all.nextSpot], [2, 1, '']);
  assert.deepEqual(refOf(n.id), { placeId: p.placeId, scanId: p.scanId });
  for (const bad of [null, '', 'a', 'a.b.c', '.b']) assert.equal(refOf(bad), null);
  assert.deepEqual(Object.keys(Copy.NOTICE_SPOT).sort(), ['bed', 'bench', 'corner', 'desk', 'middle', 'people', ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `place${n}`), 'shower', 'toilet']);
  // Of a scan without a list nobody knows how many places it takes: the bar is the round, and it never says "1 of 3"
  const part = noticeOf(p.placeId, scan({ spots: [visit('middle', 'todo', 36)] }));
  assert.deepEqual([part.spot, part.total, part.part], [1, 1, 0.5]);
  const more = noticeOf(p.placeId, scan({ spots: [visit('middle', 'done', 72), { ...visit('place2'), asked: { why: 'hidden', rel: 90, metres: 1 } }] }));
  assert.deepEqual([more.spot, more.total, more.part, more.nextSpot], [1, 1, 0, 'look from one more place']);
  // A part of the first turn that was given up: the scan goes on at the next place, and so does the note
  const left = noticeOf(p.placeId, scan({ spots: [visit('middle', 'todo', 62), { ...visit('place2'), asked: { why: 'hidden', rel: 90, metres: 1 } }], pausedWhy: 'hidden' }));
  assert.deepEqual([left.nextSpot, left.part], ['look from one more place', 0]);
});

test('the note: there while the scan is paused, gone when it runs, is finished, or was deleted', async () => {
  const s = await opened();
  const p = await scanned(s);
  const { n, settle } = note(s);
  n.follow(p);
  assert.deepEqual(await settle(), [], 'it runs');
  s.db.setScanState(p.placeId, p.scanId, 'paused', 'user');
  const [shown, kept, ...more] = await settle();
  assert.deepEqual([shown.spot, kept, more], [1, `remember ${idOf(p)}`, []]);
  s.db.updatePlace(p.placeId, { note: 'x' });
  assert.deepEqual(await settle(), [], 'once is enough');
  s.db.setScanState(p.placeId, p.scanId, 'running', null);
  assert.deepEqual(await settle(), ['hide', 'remember null']);
  s.db.setScanState(p.placeId, p.scanId, 'paused', 'call');
  assert.equal((await settle()).length, 2);
  s.db.deletePlace(p.placeId);
  assert.deepEqual(await settle(), ['hide', 'remember null']);
  assert.equal(n.following(), null);
});

test('the note: asked for once, after the scan is stored, and not over "Leave this scan?"', async () => {
  const s = await opened();
  const p = await scanned(s);
  const { n, at, settle } = note(s);
  Object.assign(at, { on: false, may: true, undecided: true });
  n.follow(p);
  s.db.setScanState(p.placeId, p.scanId, 'paused', 'user');
  assert.deepEqual(await settle(), [], 'the question is open');
  at.undecided = false;
  n.look();
  const log = await settle();
  assert.deepEqual(log.map((x) => (typeof x === 'string' ? x : 'show')), ['show', 'ask', 'show', `remember ${idOf(p)}`]);
  // paused because the app was hidden, by Android's question about the microphone for example: not one question after another
  const h = await opened();
  const r = await scanned(h);
  const w = note(h);
  Object.assign(w.at, { on: false, may: true });
  w.n.follow(r);
  h.db.setScanState(r.placeId, r.scanId, 'paused', 'hidden');
  assert.deepEqual((await w.settle()).filter((x) => x === 'ask'), []);
  w.n.retry();
  assert.deepEqual((await w.settle()).filter((x) => x === 'ask'), []);
  // refused: not again and again
  const t = await opened();
  const q = await scanned(t);
  const m = note(t);
  Object.assign(m.at, { on: false, may: true, answer: false });
  m.n.follow(q);
  t.db.setScanState(q.placeId, q.scanId, 'paused', 'user');
  assert.deepEqual((await m.settle()).map((x) => (typeof x === 'string' ? x : 'show')), ['show', 'ask']);
  t.db.updatePlace(q.placeId, { note: 'x' });
  assert.deepEqual(await m.settle(), []);
  m.at.on = true; // turned on in Android's settings
  m.n.retry();
  assert.equal((await m.settle()).length, 2);
});

test('the note: nothing is said before it is stored', async () => {
  const s = await opened();
  const p = await scanned(s);
  const { n, settle } = note(s);
  n.follow(p);
  await settle();
  s.memory.fail = (op) => (op === 'write' ? 'E_VAULT_FULL' : null);
  s.db.setScanState(p.placeId, p.scanId, 'paused', 'user');
  assert.deepEqual(await settle(), []);
  s.memory.fail = () => null;
  await s.db.retry();
  assert.equal((await settle()).length, 2);
});

test('the note: one from before the app was started again stays, until its scan goes on or is gone', async () => {
  const a = await opened();
  const p = await scanned(a);
  a.db.setScanState(p.placeId, p.scanId, 'paused', 'saved');
  await a.db.flush();
  const s = await opened(a.memory);
  const { n, settle } = note(s, { up: { placeId: p.placeId, scanId: p.scanId } });
  await s.db.load(p.placeId);
  n.look();
  assert.deepEqual(await settle(), [], 'it is there already, or the user swiped it away');
  s.db.setScanState(p.placeId, p.scanId, 'running', null);
  assert.deepEqual(await settle(), ['hide', 'remember null']);
  const t = await opened(a.memory);
  const gone = note(t, { up: { placeId: 'nowhere', scanId: 'x' } });
  gone.n.look();
  assert.deepEqual(await gone.settle(), ['hide', 'remember null']);
});

test('End: what was not stood at is skipped, what was left halfway stays open, what was found stays, and it is never called "Nothing found" without a spot', async () => {
  const s = await opened();
  const p = await scanned(s, [visit('middle', 'done', 72), visit('bed', 'todo', 5), visit('desk')]);
  s.db.addFinds(p.placeId, p.roomId, { scanId: p.scanId, spotKey: 'middle' }, [glint()]);
  s.db.setScanState(p.placeId, p.scanId, 'paused', 'user');
  assert.equal(endScan(s.db, p), true);
  const view = roomView(s.db.getPlace(p.placeId).rec, p.roomId);
  assert.deepEqual([view.scans[0].state, view.scans[0].spots.map((v) => v.state), view.openScan, view.finds.length], ['done', ['done', 'todo', 'skipped'], null, 1]);
  assert.equal(endScan(s.db, p), true, 'twice is fine');
  assert.equal(endScan(s.db, { placeId: 'nowhere', scanId: 'x' }), true);
  const q = await scanned(s, BED(), 'Other');
  s.db.setScanState(q.placeId, q.scanId, 'paused', 'hidden');
  endScan(s.db, q);
  const none = roomView(s.db.getPlace(q.placeId).rec, q.roomId).status;
  assert.deepEqual([none.words, none.unfinished], ['Only just started', true]);
});

test('End: what the first turn could not see is named, as when the scan ends by itself', async () => {
  const s = await opened();
  const slices = Array.from({ length: 72 }, (_, i) => ({ wall: 2.5, behind: 1.5, seen: 1, hidden: i < 8 || (i >= 32 && i < 42) ? 0.6 : 0 }));
  const first = { ...visit('middle', 'done', 72), layout: { slices, floor: -1.4, ceiling: null } };
  const end = async (spots, name) => {
    const p = await scanned(s, spots, name);
    s.db.setScanState(p.placeId, p.scanId, 'paused', 'hidden');
    assert.equal(endScan(s.db, p), true);
    const rec = s.db.getPlace(p.placeId).rec;
    return [rec.scans[0].spots, gapsOf(rec, p.roomId)];
  };
  const [lone, two] = await end([first], 'Closed before the result');
  assert.deepEqual([lone.map((v) => v.state), two.map((g) => [g.kind, g.rel, g.spot])], [['done', 'skipped', 'skipped'], [['skipped', -175, 'place2'], ['skipped', 20, 'place3']]]);
  const asked = { ...visit('place2'), asked: { why: 'hidden', rel: -175, metres: 1.5 } };
  const [way] = await end([first, asked], 'On the way');
  assert.deepEqual(way.map((v) => [v.state, v.asked?.rel]), [['done', undefined], ['skipped', -175], ['skipped', 20]]);
  // The scan's own end writes the same
  const ended = next(next(newScan('bedroom', [first, asked]), { type: 'start', device: { battery: 80, charging: false, freeBytes: 5e9, torch: true, orientation: true } }).machine, { type: 'finishNow' }).machine;
  assert.deepEqual(ended.visits.map((v) => [v.key, v.state, v.asked]), way.map((v) => [v.key, v.state, v.asked]));
  const [open] = await end([{ ...first, state: 'todo', coverage: new Array(72).fill(1).fill(0, 40) }], 'Halfway');
  assert.equal(open.length, 1, 'of a half turn the open part is named');
});

// ---- the widget ----

test('the widget: the newest place, true for as long as it hangs there, and empty with App lock on', async () => {
  const s = await opened();
  assert.equal(widgetOf(s.db.getPlaces().places, false), null);
  const p = await scanned(s);
  s.time.pass(1000);
  const { placeId } = s.db.createPlace({ type: 'other', name: 'Aunt’s house', rooms: [{ kind: 'bedroom' }, { kind: 'bathroom' }] });
  const places = () => s.db.getPlaces().places;
  let w = widgetOf(places(), false);
  assert.deepEqual([w.title, w.line, w.page], ['Aunt’s house', '2 rooms, not scanned yet', `/r3/place/${placeId}`]);
  s.time.pass(1000);
  s.db.setScanState(p.placeId, p.scanId, 'paused', 'user');
  s.db.deletePlace(placeId);
  w = widgetOf(places(), false);
  assert.deepEqual([w.title, w.line], ['Sea View', '1 room, last scan 25 December 2026']);
  assert.equal(w.scanPage, `/r3/camera?placeId=${p.placeId}&roomId=${p.roomId}&resume=1`);
  for (const page of [w.page, w.scanPage]) assert.match(page, /^\/[A-Za-z0-9._~/?&=%+-]{0,400}$/, 'AppLinks.kt');
  assert.deepEqual(widgetOf(places(), true), { title: '', line: '', hidden: true });
  assert.equal(widgetOf(places().map((x) => ({ ...x, problem: 'damaged' })), false), null);
});

// ---- permissions and wording ----

test('app.json asks for the microphone, and the note’s permission comes with the module', () => {
  assert.ok(JSON.parse(read('app.json')).expo.android.permissions.includes('android.permission.RECORD_AUDIO'));
  const manifest = read('modules/glint/android/src/main/AndroidManifest.xml');
  for (const x of ['permission.POST_NOTIFICATIONS', 'permission.USE_BIOMETRIC', 'android.speech.RecognitionService']) assert.ok(manifest.includes(x), x);
  assert.match(manifest, /android\.hardware\.microphone" android:required="false"/);
});

const strings = (x) => (typeof x === 'string' ? [x] : typeof x === 'function' ? [...strings(x(1, 'X')), ...strings(x(2, 'X'))] : x && typeof x === 'object' ? Object.values(x).flatMap(strings) : []);

test('wording: no promise, no sample name, and the handoff’s words or a reason', () => {
  const { REWORDED_DEVICE, ...rest } = Copy;
  for (const s of strings(rest)) {
    assert.doesNotMatch(s, /\bsafe|all clear|guarantee|100 ?%|every camera|threat|detected|harbour|casa olive|\b412\b|undefined|NaN|\w'\w/i, s);
  }
  const wording = root + '../round3-handoff/glintguard-handoff/reference/wording.json';
  if (!existsSync(wording)) return;
  const w = JSON.parse(readFileSync(wording, 'utf8'));
  const official = new Set([...Object.values(w.screens).flat(), ...w.spoken]);
  const fixed = (x) => (typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(fixed) : []);
  const { NOTICE_SPOT, ...named } = rest;
  for (const s of fixed(named)) assert.ok(official.has(s) || s in REWORDED_DEVICE, `not in the handoff and not in REWORDED_DEVICE: ${s}`);
  assert.ok(official.has(`Next, ${NOTICE_SPOT.bed}`));
  const all = new Set(fixed(rest));
  for (const s of Object.keys(REWORDED_DEVICE)) assert.ok(all.has(s), `listed but not used: ${s}`);
});
