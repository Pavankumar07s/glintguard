// The first minute and the practice room: where the light, the view and the lens are, the walk, the order of the steps, what
// is stored, and that the practice scan only counts what was really turned past. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as Copy from '../src/r3/data/copy.ts';
import { createDb } from '../src/r3/data/db.ts';
import { LIMITS } from '../src/r3/data/scanMachine.ts';
import { createTarget } from '../src/r3/scan/target.ts';
import * as S from '../src/r3/screens/intro/scene.ts';
import * as T from '../src/r3/screens/intro/steps.ts';
import { createPractice, SHOW_DPS, START_YAW } from '../src/r3/screens/practice/practice.ts';
import { fakeTime, Memory } from './fixtures/r3Memory.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);
/** Width and height of a jpg or png in assets/r3/intro. */
function sizeOf(name) {
  const b = readFileSync(new URL(`../assets/r3/intro/${name}`, import.meta.url));
  if (b[0] === 0x89) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  for (let i = 2; i < b.length;) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xc3) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error(name);
}
const at = ({ inputRange: x, outputRange: y }, v) => {
  if (v <= x[0]) return y[0];
  if (v >= x.at(-1)) return y.at(-1);
  const i = x.findIndex((q) => q >= v);
  return y[i - 1] + ((v - x[i - 1]) / (x[i] - x[i - 1])) * (y[i] - y[i - 1]);
};

test('the pictures have the shape the numbers say, and are small enough to open', () => {
  const ratio = (name, w, h) => { const [a, b] = sizeOf(name); near(a / b, w / h, 0.004, name); return a * b * 4; };
  const f = S.FIND_PICTURE;
  let bytes = ratio('find.jpg', (f.right - f.left) * S.DP_PER_DEGREE, f.up + f.down);
  for (const w of S.WALK.slice(1)) bytes += ratio(`walk-${w.file}.jpg`, S.STAGE.w, S.STAGE.h);
  for (const n of ['clock', 'clock-soft']) bytes += ratio(`${n}.jpg`, S.CLOCK.w, S.CLOCK.h);
  for (const n of ['macro', 'macro-soft']) bytes += ratio(`${n}.jpg`, S.MACRO.w, S.MACRO.h);
  assert.ok(bytes < 30e6, `${bytes}`);
  const p = S.PRACTICE_PICTURE;
  assert.ok(ratio('practice.jpg', 360 * S.DP_PER_DEGREE, p.up + p.down) < 11e6);
});

test('the light: the view never shows an edge, and there is one place where it is on the lens', () => {
  const f = S.FIND_PICTURE;
  const [w, h] = [(f.right - f.left) * S.DP_PER_DEGREE, f.up + f.down];
  for (const x of [S.LIGHT.left, S.LIGHT.right]) for (const y of [S.LIGHT.top, S.LIGHT.bottom]) {
    const p = S.pictureAt({ x, y });
    assert.ok(p.x <= -20 && p.y <= 0 && p.x + w >= S.STAGE.w + 20 && p.y + h >= S.STAGE.h, `${x} ${y}`);
  }
  // "There it is" puts the lens in the middle: still no edge
  const light = { x: 100, y: 400 };
  const [pic, lens] = [S.pictureAt(light), S.lensAt(light)];
  assert.ok(pic.x + S.FRAMED.x - lens.x <= 0 && pic.y + S.FRAMED.y - lens.y <= 0 && pic.y + S.FRAMED.y - lens.y + h >= S.STAGE.h);
  const met = S.lensAt(S.MEET);
  near(met.x, S.MEET.x, 0.01);
  near(met.y, S.MEET.y, 0.01);
  near(S.MEET.x, 91, 3, 'the prototype’s place');
  assert.deepEqual(S.keepLight(S.MEET), S.MEET);
  assert.deepEqual(S.keepLight({ x: -50, y: 900 }), { x: 14, y: 560 });
});

test('the lens is found by holding the light on it, not by passing, and never by the wandering light', () => {
  const run = (light, held, seconds) => {
    const hunt = S.createHunt();
    let ticks = 0;
    for (let t = 0; t < seconds; t += 1 / 30) {
      const r = hunt(1 / 30, light, held);
      if (r.near !== null) ticks++;
      if (r.found) return { found: t, ticks, glow: r.glow };
    }
    return { found: null, ticks };
  };
  const on = run(S.MEET, true, 2);
  near(on.found, 0.28, 0.05);
  near(on.glow, 1, 0.01);
  assert.equal(run(S.MEET, false, 5).found, null);
  assert.deepEqual(run(S.LIGHT.start, true, 5), { found: null, ticks: 0 });
  const [close, far] = [{ x: S.MEET.x + 14, y: S.MEET.y }, { x: S.MEET.x + 45, y: S.MEET.y }].map((p) => run(p, false, 5).ticks);
  assert.ok(close > far && far > 0, 'faster when nearer');
  for (const p of S.DRIFT) { const l = S.lensAt(p); assert.ok(Math.hypot(p.x - l.x, p.y - l.y) > 60, JSON.stringify(p)); }
});

test('the walk: neighbouring pictures show the lens equally large while one fades into the other', () => {
  for (let k = 0; k < S.WALK_END; k++) {
    const [a, b] = [S.walkRanges(k), S.walkRanges(k + 1)];
    for (let w = k; w <= k + 1; w += 0.05) {
      near((at(a.scale, w) / at(b.scale, w)) * (S.WALK[k + 1].metres / S.WALK[k].metres), 1, 0.01, `${k} ${w}`);
      if (at(a.opacity, w) < 1) {
        assert.equal(at(b.opacity, w), 1, 'never see through to nothing');
        assert.ok(at(b.scale, w) * S.WALK[k + 1].wider >= 1, `edge of ${k + 1} at ${w}`);
      }
    }
    assert.ok(S.WALK[k + 1].metres < S.WALK[k].metres);
  }
  assert.ok(S.ARRIVED < S.WALK_END && S.ARRIVED > S.WALK_END - 0.3);
});

test('into the lens: the pictures cover the stage for as long as they are shown alone', () => {
  const r = S.LENS_RANGES;
  for (let z = 0; z <= 1; z += 0.1) {
    const [k, y] = [at(r.clockScale, z), at(r.clockY, z)];
    assert.ok(y - S.CLOCK.lens.y * k <= 0 && y + (S.CLOCK.h - S.CLOCK.lens.y) * k >= S.STAGE.h && (S.CLOCK.w / 2) * k >= S.STAGE.w / 2, `clock ${z}`);
  }
  for (let z = 1; z <= 3.4; z += 0.1) {
    const [k, x] = [at(r.macroScale, z), S.STAGE.w / 2 + at(r.macroX, z)];
    assert.ok(S.LENS_Y - S.MACRO.middle.y * k <= 0 && x - S.MACRO.middle.x * k <= 1 && x + (S.MACRO.w - S.MACRO.middle.x) * k >= S.STAGE.w - 1, `macro ${z}`);
    assert.ok(S.LENS_Y + (S.MACRO.h - S.MACRO.middle.y) * k >= 700, 'the rest is under the words');
  }
  near(at(r.clockY, 0), S.FRAMED.y, 0.01, 'starts where the walk ended');
  near(S.STAGE.w / 2 + at(r.glintX, 2), 166.5, 1.5, 'screen 004');
  near(S.LENS_Y + at(r.glintY, 2), 314, 1.5, 'screen 004');
  near(S.macroScale(2) * 62, S.HOLE, 1);
});

test('the stage covers every screen, and what matters stays above the words', () => {
  for (const [w, h] of [[393, 852], [360, 640], [360, 800], [412, 915], [800, 850]]) {
    for (const words of [h - 266, h - 420, h - 560]) {
      const top = 90;
      const p = S.stagePlace({ w, h, top, words }, S.FRAMED.y);
      assert.ok(p.x <= 0 && p.x + S.STAGE.w * p.scale >= w - 0.01 && p.y <= 0);
      const eye = p.y + S.FRAMED.y * p.scale;
      if (words - top > 130) assert.ok(eye <= words - 59 && eye >= top, `${w}x${h} words ${words}: ${eye}`);
      const back = S.toStage({ x: p.x + 100 * p.scale, y: p.y + 200 * p.scale }, p);
      near(back.x, 100, 1e-9);
      near(back.y, 200, 1e-9);
    }
  }
  assert.deepEqual(S.stagePlace({ w: 393, h: 852, top: 102, words: 586 }, S.FRAMED.y), { scale: 1, x: 0, y: 0 });
  const full = S.roomPlace('phone', { w: 393, top: 102, words: 586 });
  near(full.centreY, 330, 4, 'the design’s 330');
  assert.equal(full.size, 1);
  near(S.roomPlace('where', { w: 393, top: 102, words: 408 }).centreY, 252, 6, 'the design’s 252');
  const small = S.roomPlace('phone', { w: 360, top: 82, words: 340 });
  assert.ok(small.size < 1 && small.centreY - S.RING_RADIUS * small.size > 82 - 25 && small.distance > full.distance);
});

test('the steps: back and Skip follow the flow, and the tour ends after step 7', () => {
  const walk = (again) => { const out = []; for (let s = 'logo'; s; s = T.nextStep(s, again)) out.push(s); return out; };
  assert.deepEqual(walk(false), [...T.STEPS]);
  assert.equal(walk(true).at(-1), 'tell');
  assert.deepEqual(T.STEPS.filter(T.hasBack), ['lens', 'spots', 'phone', 'tell', 'where']);
  assert.deepEqual(T.STEPS.filter(T.hasSkip), ['find', 'lens', 'spots', 'phone', 'tell', 'where']);
  assert.deepEqual(T.STEPS.map(T.stepBefore), [null, null, 'find', 'find', 'lens', 'spots', 'phone', 'tell']);
  assert.deepEqual(T.STEPS.map((s) => T.mainLabel(s, false)), [null, 'Show me', null, 'Continue', 'Continue', 'Continue', 'Continue', 'Scan this room']);
  assert.equal(T.mainLabel('tell', true), 'Done');
  assert.equal(T.numberOf('where'), T.LAST);
  for (const s of T.STEPS.slice(1)) assert.ok(T.wordsOf(s, false).title && T.wordsOf(s, false).text, s);
  assert.match(T.wordsOf('find', false).title, /practice room/, 'ROUND3 decision 9');
});

test('what is stored: nothing from the tour, quiet unless "Out loud" was chosen', () => {
  assert.deepEqual(T.settingsAtEnd(true, 'loud'), {});
  assert.deepEqual(T.settingsAtEnd(false, null), { onboarded3: true });
  assert.deepEqual(T.settingsAtEnd(false, 'quiet'), { onboarded3: true, sayFinds: 'never' });
  assert.deepEqual(T.settingsAtEnd(false, 'loud'), { onboarded3: true, sayFinds: 'always' });
});

test('where they are becomes the type of place and the spots; discarding takes all of it away again', async () => {
  for (const [w, type, kinds] of [['hotel', 'hotel', ['bedroom', 'bathroom']], ['house', 'house', ['bedroom']], ['changing', 'shop', ['changing']]]) {
    const time = fakeTime();
    const db = createDb(new Memory(), { now: time.now, after: time.after });
    await db.open();
    const target = createTarget(db, { placeId: null, roomId: null, kind: T.WHERE[w].kind, type: T.WHERE[w].type });
    const t = target.ensure();
    const { rec } = db.getPlace(t.placeId);
    assert.equal(rec.place.type, type);
    assert.deepEqual(rec.rooms.map((r) => r.kind), kinds);
    assert.equal(rec.rooms.find((r) => r.id === t.roomId).kind, T.WHERE[w].kind);
    await target.undo();
    assert.equal(db.getPlaces().places.length, 0, w);
  }
});

// ---- the practice room ----

/** Turns at `dps` until it is over, and stops for "Hold still" when `stops`. */
function turnRound(p, { dps, stops = true, max = 60, yaw = START_YAW }) {
  const seen = [];
  const ms = 33;
  for (let t = 0; t < max * 1000 && p.get().phase !== 'done'; t += ms) {
    if (!(stops && p.get().phase === 'holding')) yaw += (dps * ms) / 1000;
    for (const e of p.step(ms, yaw)) if (e !== 'drop') seen.push(e);
  }
  return { seen, yaw };
}

test('practice: nothing counts before the start; a slow turn with one stop finishes it', () => {
  const p = createPractice();
  p.step(33, 50);
  assert.equal(p.progress(), 0);
  p.start();
  const { seen } = turnRound(p, { dps: SHOW_DPS });
  assert.deepEqual(seen.filter((e) => e !== 'nearly'), ['hold', 'found', 'done']);
  assert.ok(seen.includes('nearly') && p.get().found);
  assert.ok(p.progress() >= LIMITS.doneAt);
  p.start();
  assert.deepEqual([p.progress(), p.get().found], [0, false], 'again from nothing');
});

test('practice: turning the other way works the same', () => {
  const p = createPractice();
  p.start();
  assert.ok(turnRound(p, { dps: -SHOW_DPS }).seen.includes('done'));
});

test('practice: turning in steps of 10 degrees finishes it too (TalkBack, and "Show me" without animations)', () => {
  for (const every of [333, 1000]) {
    const p = createPractice();
    p.start();
    const seen = [];
    let yaw = START_YAW;
    for (let t = 0, last = 0; t < 60_000 && p.get().phase !== 'done'; t += 33) {
      if (p.get().phase === 'turning' && t - last > every) [yaw, last] = [yaw + 10, t];
      seen.push(...p.step(33, yaw));
    }
    assert.equal(seen.at(-1), 'done', `${every}`);
    assert.ok(!seen.includes('slow') && !seen.includes('moved'), `${every}`);
  }
});

test('practice: standing still or rushing checks nothing, and it can’t be finished without the find', () => {
  const p = createPractice();
  p.start();
  turnRound(p, { dps: 0, max: 20 });
  assert.ok(p.progress() < 0.1, 'only what is in front');
  p.start();
  const fast = turnRound(p, { dps: 200, max: 10 });
  assert.ok(fast.seen.includes('slow') && p.get().tooFast);
  assert.ok(p.progress() < 0.1);
  p.start();
  const past = turnRound(p, { dps: SHOW_DPS, stops: false, max: 40 });
  assert.ok(past.seen.includes('hold') && past.seen.includes('moved'));
  assert.ok(!past.seen.includes('found') && !past.seen.includes('done'));
  assert.ok(p.get().goBack || p.get().phase === 'holding');
  assert.ok(p.progress() < LIMITS.doneAt);
  const last = turnRound(p, { dps: SHOW_DPS, yaw: past.yaw });
  assert.equal(last.seen.at(-1), 'done');
});

test('practice can’t store anything: it never reaches the store', () => {
  for (const f of ['PracticeScreen.tsx', 'Pano.tsx', 'practice.ts']) {
    const code = readFileSync(new URL(`../src/r3/screens/practice/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /from '\.\.\/\.\.\/data'|data\/(db|store)|GlintCameraView|usePermission/, f);
  }
});

test('the first minute asks for no permission', () => {
  for (const f of ['IntroScreen.tsx', 'FindScene.tsx', 'RoomScene.tsx']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/r3/screens/intro/${f}`, import.meta.url), 'utf8'), /usePermission|PermissionsAndroid|GlintCameraView/, f);
  }
});

test('practice says it is one, and names no object the real app could not name', () => {
  for (const s of [Copy.PRACTICE.ready, Copy.PRACTICE.label('x'), Copy.PRACTICE.spot(1, 1), Copy.PRACTICE.saved]) assert.match(s, /practice/i);
  assert.match(Copy.PRACTICE.result, /can’t tell what/);
});
