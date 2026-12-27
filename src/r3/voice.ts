import Glint from '@glint';
import { feedback } from '@/lib/feedback';
import { settings } from '@/lib/settings';

import { quietState, stopFx } from './fx';
import { type About, maySpeak } from './fxRules';

/** Longer than any sentence the app says. */
const SENTENCE_MS = 15_000;

let watch: { remove: () => void } | null = null;
let watchEnd: ReturnType<typeof setTimeout> | null = null;

function stopWatching() {
  watch?.remove();
  watch = null;
  if (watchEnd) clearTimeout(watchEnd);
  watchEnd = null;
}

/** Words that were allowed only because headphones are on stop at once when they come off. */
function watchHeadphones() {
  watch = Glint.addListener('onDeviceState', (e) => {
    if (e.headphones) return;
    stopTalking();
    stopFx();
  });
  watchEnd = setTimeout(stopWatching, SENTENCE_MS);
}

/**
 * Say something, if the settings let it be heard. Returns false when it stays quiet; the words must be on the screen
 * either way. Say `'find'` for anything that gives a find away: that there is one, what it is, where, or how far.
 */
export function sayAbout(text: string, about: About): boolean {
  if (!maySpeak(about, quietState())) return false;
  stopWatching();
  if (about === 'find' && settings.get().sayFinds === 'headphones') watchHeadphones();
  feedback.say(text);
  return true;
}

export function stopTalking(): void {
  stopWatching();
  feedback.stop();
}
