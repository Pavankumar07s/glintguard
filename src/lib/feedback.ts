import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';

import { settings } from './settings';

let lastSpoken = '';
let lastAt = 0;

export const feedback = {
  /** Speak a short prompt; identical prompts within 3 s are skipped. */
  say(text: string) {
    if (!settings.get().voice) return;
    const now = Date.now();
    if (text === lastSpoken && now - lastAt < 3000) return;
    lastSpoken = text;
    lastAt = now;
    Speech.stop();
    Speech.speak(text, { language: 'en-IN', rate: 1.0 });
  },
  stop() {
    Speech.stop();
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
