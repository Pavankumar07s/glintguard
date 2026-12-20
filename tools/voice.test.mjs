// Contract tests for src/lib/voice/phrases.ts: every spoken prompt resolves to a recorded clip. Run: npm test
// Node 24 loads the .ts file directly through type stripping; phrases.ts has no imports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CLIP_IDS, clipFor } from '../src/lib/voice/phrases.ts';

const VOICE_DIR = fileURLToPath(new URL('../assets/voice/', import.meta.url));

/** Exactly what the screens pass to feedback.say(), copied from the call sites. */
const SPOKEN = {
  'Hold still.': 'hold_still',
  'Now move slowly to the right. Pause at each buzz.': 'scan_sweep',
  'Slow down.': 'slow_down',
  'Let’s try again.': 'try_again', // the app uses a curly apostrophe here
  'No spots flagged in this scan.': 'scan_none',
  'The torch barely changes the picture. Move closer to the object.': 'torch_weak',
  'One spot to check.': 'scan_1',
  'Now turn slowly in a full circle.': 'room_sweep',
  'Slower.': 'slower',
  'Room scan finished. No spots flagged.': 'room_none',
  'One spot to check in this room.': 'room_1',
  'Possible infrared light. Look at the ring.': 'ir_seen',
  'Locked on. Centre the blue ring.': 'find_locked',
  'You are facing it. Look closely at the centre.': 'find_facing',
  'One device to review.': 'wifi_1',
  'Turn the screen to face the object, a hand-span away. Hold still.': 'tl_start',
  "The camera wouldn't hold still.": 'tl_unstable',
  'Done. One spot behaves like a lens.': 'tl_lens_1',
  'Done. Nothing lit up.': 'tl_nothing',
  'Turn the room lights off now.': 'dt_lights_off',
  'The room lights are on. Turn them off for better results.': 'lights_on',
  "Test done. You can turn the lights on. Can't tell": 'dt_inconclusive',
  'Test done. You can turn the lights on. It reacted to our light': 'dt_reacted',
};

test('every fixed prompt the app speaks resolves to its clip', () => {
  for (const [text, id] of Object.entries(SPOKEN)) assert.equal(clipFor(text), id, text);
});

test('counted prompts resolve for 2 to 6 and fall back above that', () => {
  for (let n = 2; n <= 6; n++) {
    assert.equal(clipFor(`${n} spots to check.`), `scan_${n}`);
    assert.equal(clipFor(`${n} spots to check in this room.`), `room_${n}`);
    assert.equal(clipFor(`${n} devices to review.`), `wifi_${n}`);
    assert.equal(clipFor(`Done. ${n} spots behave like a lens.`), `tl_lens_${n}`);
  }
  assert.equal(clipFor('7 spots to check.'), null);
});

test('text with no recording returns null so the caller can use system speech', () => {
  assert.equal(clipFor('Something nobody recorded.'), null);
  assert.equal(clipFor(''), null);
});

test('resolution ignores surrounding spaces and apostrophe style', () => {
  assert.equal(clipFor('  Hold still.  '), 'hold_still');
  assert.equal(clipFor("Let's try again."), 'try_again');
  assert.equal(clipFor('The camera wouldn’t hold still.'), 'tl_unstable');
});

test('clips.ts bundles exactly the clip ids, each from its own file', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/lib/voice/clips.ts', import.meta.url)), 'utf8');
  const entries = [...src.matchAll(/^\s+(\w+): require\('\.\.\/\.\.\/\.\.\/assets\/voice\/(\w+)\.mp3'\),$/gm)];
  for (const [, key, file] of entries) assert.equal(key, file);
  assert.deepEqual(entries.map((m) => m[1]).sort(), [...CLIP_IDS].sort());
});

test('every clip id has an mp3 in assets/voice, and every mp3 is used', () => {
  const files = readdirSync(VOICE_DIR).filter((f) => f.endsWith('.mp3')).map((f) => f.slice(0, -4)).sort();
  assert.deepEqual([...CLIP_IDS].sort(), files);
});
