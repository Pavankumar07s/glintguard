import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';

let voiceOn = true;
let lastSpoken = '';
let lastAt = 0;

export const feedback = {
  setVoice(on: boolean) {
    voiceOn = on;
    if (!on) Speech.stop();
  },
  /** Speak a short prompt; identical prompts within 3 s are skipped. */
  say(text: string) {
    if (!voiceOn) return;
    const now = Date.now();
    if (text === lastSpoken && now - lastAt < 3000) return;
    lastSpoken = text;
    lastAt = now;
    Speech.stop();
    Speech.speak(text, { language: 'en-IN', rate: 1.0 });
  },
  tick() {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  },
  step() {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  },
  alert() {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  },
  done() {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  },
};
