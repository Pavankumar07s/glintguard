// Contract tests for src/lib/roomLight.ts: the "turn the lights off" warning on the camera screens. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ROOM_LIGHT, addSample, classifyLight, median } from '../src/lib/roomLight.ts';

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
