// Contract tests for src/lib/roomLight.ts: the "turn the lights off" warning on the camera screens. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LIGHTS_ON_SAY, ROOM_LIGHT, addSample, classifyLight, holdLatest, median, seedWindow } from '../src/lib/roomLight.ts';
import { clipFor } from '../src/lib/voice/phrases.ts';

const samples = (luxes, step = 200) => luxes.map((lux, i) => ({ t: i * step, lux }));

test('median of an odd and an even list', () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([1, 2, 3, 4]), 2.5);
});

test('unknown until enough samples arrive', () => {
  assert.equal(classifyLight('unknown', samples([400])), 'unknown');
});

test('a lit room is bright', () => {
  assert.equal(classifyLight('unknown', samples([300, 320, 310, 305])), 'bright');
});

test('a dark room is dark', () => {
  assert.equal(classifyLight('unknown', samples([2, 3, 1, 4])), 'dark');
});

test('one bright spike does not trigger the warning', () => {
  assert.equal(classifyLight('dark', samples([3, 3, 900, 3, 3])), 'dark');
});

test('hysteresis: between the thresholds the level stays where it was', () => {
  const mid = (ROOM_LIGHT.BRIGHT_LUX + ROOM_LIGHT.DARK_LUX) / 2;
  const s = samples([mid, mid, mid]);
  assert.equal(classifyLight('bright', s), 'bright');
  assert.equal(classifyLight('dark', s), 'dark');
});

test('a mid level from unknown counts as dark (no warning on a dim room)', () => {
  const mid = (ROOM_LIGHT.BRIGHT_LUX + ROOM_LIGHT.DARK_LUX) / 2;
  assert.equal(classifyLight('unknown', samples([mid, mid, mid])), 'dark');
});

test('turning the lights off clears the warning', () => {
  assert.equal(classifyLight('bright', samples([2, 1, 2])), 'dark');
});

test('addSample keeps only the window and does not mutate its input', () => {
  const w = Object.freeze(samples([100, 100, 100], 1000));
  const next = addSample(w, { t: 2400, lux: 5 });
  assert.equal(w.length, 3);
  assert.deepEqual(next.map((s) => s.t), [1000, 2000, 2400]);
});

test('addSample drops bad readings', () => {
  const w = samples([10, 10]);
  assert.equal(addSample(w, { t: 500, lux: Number.NaN }), w);
  assert.equal(addSample(w, { t: 500, lux: -1 }), w);
});

// Android's light sensor is on-change: a room with steady light sends one reading and then nothing.
test('a steady lit room reported only once still turns bright', () => {
  let w = addSample([], { t: 0, lux: 300 });
  for (let t = 250; t <= 750; t += 250) w = holdLatest(w, t);
  assert.equal(classifyLight('unknown', w), 'bright');
});

test('holdLatest keeps a steady reading in the window after it ages out', () => {
  let w = addSample([], { t: 0, lux: 300 });
  for (let t = 250; t <= 5000; t += 250) w = holdLatest(w, t);
  assert.ok(w.length >= ROOM_LIGHT.MIN_SAMPLES);
  assert.ok(w.every((s) => 5000 - s.t < ROOM_LIGHT.WINDOW_MS && s.lux === 300));
});

test('holdLatest does nothing without a reading and does not mutate its input', () => {
  assert.deepEqual(holdLatest([], 1000), []);
  const w = Object.freeze(samples([100]));
  const next = holdLatest(w, 500);
  assert.equal(w.length, 1);
  assert.deepEqual(next, [{ t: 0, lux: 100 }, { t: 500, lux: 100 }]);
});

test('the lights-on warning is spoken with its recorded ElevenLabs clip', () => {
  assert.equal(clipFor(LIGHTS_ON_SAY), 'lights_on');
});

// Switching Object -> Room keeps the native sensor registered, so Android sends no fresh reading to the new screen.
test('a new screen starts from the last shared reading, so a steady lit room warns at once', () => {
  let w = seedWindow({ t: 1000, lux: 300 }, 1200);
  for (let t = 1450; t <= 1700; t += 250) w = holdLatest(w, t);
  assert.equal(classifyLight('unknown', w), 'bright');
});

test('seedWindow ignores a missing, stale or bad reading', () => {
  assert.deepEqual(seedWindow(null, 5000), []);
  assert.deepEqual(seedWindow({ t: 0, lux: 300 }, ROOM_LIGHT.SEED_MAX_AGE_MS + 1), []);
  assert.deepEqual(seedWindow({ t: 0, lux: Number.NaN }, 10), []);
});
