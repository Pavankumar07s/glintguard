// Which sounds and words may be heard. Pure: no imports, so Node runs it directly (tools/r3-parts.test.mjs).
// "A hidden camera may also hear" (docs/06-sound-and-touch.md of the handoff).

export type Loud = 'never' | 'headphones' | 'always';
export type About = 'find' | 'other';

export type QuietState = { sounds: boolean; voice: boolean; sayFinds: Loud; beeps: Loud; headphones: boolean };

const loudEnough = (l: Loud, headphones: boolean) => l === 'always' || (l === 'headphones' && headphones);

/**
 * What an event is about when the caller doesn't say. `found` is always about a find. `arrive` and `near` are also used
 * for the next spot to stand at, but count as a find unless the caller says otherwise: a missing word must not give a
 * find away.
 */
export function aboutOf(name: string, said?: About): About {
  if (name === 'found') return 'find';
  return said ?? (name === 'arrive' || name === 'near' ? 'find' : 'other');
}

/** Vibration is never held back by these rules, only by the Touch setting. */
export function maySound(name: string, about: About, s: QuietState): boolean {
  if (!s.sounds) return false;
  if (about === 'other') return true;
  return loudEnough(name === 'near' || name === 'turn' ? s.beeps : s.sayFinds, s.headphones);
}

export function maySpeak(about: About, s: QuietState): boolean {
  return s.voice && (about === 'other' || loudEnough(s.sayFinds, s.headphones));
}
