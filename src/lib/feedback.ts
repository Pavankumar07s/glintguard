import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';

import { settings } from './settings';
import { CLIPS } from './voice/clips';
import { clipFor } from './voice/phrases';

/** Identical prompts within this window are spoken once. */
const REPEAT_MS = 3000;

let lastSpoken = '';
let lastAt = 0;

/** The prompt now playing. Each prompt gets its own player, released when it ends or is cut off, which also hands
 *  audio focus back so music in another app is not left paused. */
let playing: AudioPlayer | null = null;
let modeSet = false;

/** Prompts mix with other apps' audio instead of taking focus from them (a focus request that fails would be silent). */
function ensureAudioMode() {
  if (modeSet) return;
  modeSet = true;
  // playsInSilentMode must be spelled out: expo-audio passes a missing value on as "false" and then skips every
  // prompt on a phone set to silent, without an error. The app's own Voice switch decides instead.
  setAudioModeAsync({ interruptionMode: 'mixWithOthers', shouldPlayInBackground: false, playsInSilentMode: true }).catch(() => {
    modeSet = false; // try again on the next prompt
  });
}

function release(player: AudioPlayer) {
  // On Android remove() alone leaves the player running, so the next prompt would talk over this one.
  for (const stop of [() => player.pause(), () => player.release()]) {
    try {
      stop();
    } catch {
      // already released
    }
  }
}

function speakWithSystemVoice(text: string) {
  Speech.speak(text, { language: 'en-IN', rate: 1.0 });
}

function stopAll() {
  Speech.stop();
  const player = playing;
  playing = null; // first, so a late event of the old player can't act on the new one
  if (player) release(player);
}

/** Plays the recorded clip for this prompt; false when there is none or it can't play. */
function playClip(text: string): boolean {
  const id = clipFor(text);
  const source = id === null ? undefined : CLIPS[id];
  if (source === undefined) return false;
  try {
    ensureAudioMode();
    const player = createAudioPlayer(source);
    player.addListener('playbackStatusUpdate', (status) => {
      if (!status.didJustFinish && !status.error) return;
      if (playing !== player) return; // already stopped or replaced
      playing = null;
      release(player);
      if (status.error) speakWithSystemVoice(text); // never leave a prompt silent
    });
    playing = player;
    player.play();
    return true;
  } catch {
    if (playing) release(playing);
    playing = null;
    return false;
  }
}

export const feedback = {
  /** Speak a short prompt (the recorded voice when there is a clip, else the system voice); identical prompts within 3 s are skipped. */
  say(text: string) {
    if (!settings.get().voice) return;
    const now = Date.now();
    if (text === lastSpoken && now - lastAt < REPEAT_MS) return;
    lastSpoken = text;
    lastAt = now;
    stopAll();
    if (!playClip(text)) speakWithSystemVoice(text);
  },
  stop() {
    stopAll();
  },
  tick() {
    if (settings.get().vibration) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  },
  step() {
    if (settings.get().vibration) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  },
  alert() {
    if (settings.get().vibration) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  },
  done() {
    if (settings.get().vibration) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  },
};
