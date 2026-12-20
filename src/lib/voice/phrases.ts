// Spoken prompts recorded with ElevenLabs (voice "Adil - Calm & Helpful", model eleven_v4), one mp3 per prompt in
// assets/voice/<id>.mp3. Text that is not in this table is spoken by the system voice instead (feedback.ts).
// Pure: no imports, so Node runs it directly through type stripping (tools/voice.test.mjs).

/** Counted prompts were recorded for 1 to MAX_COUNTED; larger counts use the system voice. */
export const MAX_COUNTED = 6;

const FIXED: Record<string, string> = {
  'Hold still.': 'hold_still',
  'Now move slowly to the right. Pause at each buzz.': 'scan_sweep',
  'Slow down.': 'slow_down',
  "Let's try again.": 'try_again',
  'No spots flagged in this scan.': 'scan_none',
  'The torch barely changes the picture. Move closer to the object.': 'torch_weak',
  'Now turn slowly in a full circle.': 'room_sweep',
  'Slower.': 'slower',
  'Room scan finished. No spots flagged.': 'room_none',
  'Possible infrared light. Look at the ring.': 'ir_seen',
  'Locked on. Centre the blue ring.': 'find_locked',
  'You are facing it. Look closely at the centre.': 'find_facing',
  'Turn the screen to face the object, a hand-span away. Hold still.': 'tl_start',
  'Too bright. Turn the lights off.': 'tl_bright',
  'Keep your fingers off the screen and try again.': 'tl_fingers',
  'Hold still and try again.': 'tl_still',
  'Something went wrong. Try again.': 'tl_error',
  "The camera wouldn't hold still.": 'tl_unstable',
  'Camera stopped.': 'tl_camera',
  'This phone has no front camera.': 'tl_nofront',
  'Done. The result is unclear.': 'tl_unclear',
  'Done. Only shiny surfaces.': 'tl_shiny',
  'Done. Something glows on its own.': 'tl_glows',
  'Done. Nothing lit up.': 'tl_nothing',
  'Turn the room lights off now.': 'dt_lights_off',
  'The room lights are on. Turn them off for better results.': 'lights_on',
  'Test done. You can turn the lights on. It reacted to our light': 'dt_reacted',
  'Test done. You can turn the lights on. It may have reacted': 'dt_possible',
  'Test done. You can turn the lights on. Infrared stayed on': 'dt_steady',
  'Test done. You can turn the lights on. No infrared light seen': 'dt_none',
  "Test done. You can turn the lights on. Can't tell": 'dt_inconclusive',
};

/** Prompts with a count, as the screens build them: `one` for 1, `many(n)` for 2 and up. */
const COUNTED: { prefix: string; one: string; many: (n: number) => string }[] = [
  { prefix: 'scan', one: 'One spot to check.', many: (n) => `${n} spots to check.` },
  { prefix: 'room', one: 'One spot to check in this room.', many: (n) => `${n} spots to check in this room.` },
  { prefix: 'wifi', one: 'One device to review.', many: (n) => `${n} devices to review.` },
  { prefix: 'tl_lens', one: 'Done. One spot behaves like a lens.', many: (n) => `Done. ${n} spots behave like a lens.` },
];

function countedEntries(): [string, string][] {
  return COUNTED.flatMap(({ prefix, one, many }) => {
    const rest = Array.from({ length: MAX_COUNTED - 1 }, (_, i) => i + 2);
    return [[one, `${prefix}_1`] as [string, string], ...rest.map((n) => [many(n), `${prefix}_${n}`] as [string, string])];
  });
}

/** Curly apostrophes and surrounding spaces must not stop a prompt from finding its clip. */
const normalize = (text: string) => text.replace(/[‘’]/g, "'").trim();

const TABLE: ReadonlyMap<string, string> = new Map([...Object.entries(FIXED), ...countedEntries()]);

/** Every recorded clip id; each has exactly one file, assets/voice/<id>.mp3. */
export const CLIP_IDS: readonly string[] = [...new Set(TABLE.values())];

/** The clip id recorded for this exact prompt, or null when it has none. */
export function clipFor(text: string): string | null {
  return TABLE.get(normalize(text)) ?? null;
}
