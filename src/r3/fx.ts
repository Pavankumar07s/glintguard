import Glint from '@glint';
import { settings } from '@/lib/settings';

import { type About, aboutOf, maySound, type QuietState } from './fxRules';
import { clamp } from './springMath';
import { EVENTS, type FxName } from './tokens';

/** The part of the native module this file calls (Fx.kt). Optional, so an older build stays silent instead of crashing. */
type FxNative = {
  /** plays one of the files, picked at random */
  fxPlay?: (files: readonly string[], volume: number, pan: number) => boolean;
  /** on-off-on milliseconds, and the event's name for phones with a better motor */
  fxVibrate?: (waveform: readonly number[], composition: string | null) => boolean;
  fxStop?: () => void;
  headphonesOn?: () => boolean;
};
const native = Glint as unknown as FxNative;

export function headphonesOn(): boolean {
  try {
    return typeof native.headphonesOn === 'function' && native.headphonesOn() === true;
  } catch {
    return false; // unknown counts as no headphones: quiet
  }
}

export function quietState(): QuietState {
  const { sounds, voice, sayFinds, beeps } = settings.get();
  return { sounds, voice, sayFinds, beeps, headphones: headphonesOn() };
}

export type FxOptions = {
  /** Is this about a find? Left out: `found`, `near` and `arrive` count as a find, everything else doesn't. */
  about?: About;
  /** 0 to 1 */
  gain?: number;
  /** -1 left to 1 right. Only used with headphones on. */
  pan?: number;
  /** For `near`: how close or well aimed, 0 far to 1 there. */
  level?: number;
};

/** `near` has one file for each distance; for the rest the native side picks one at random. */
function filesFor(name: FxName, level: number): readonly string[] {
  const files: readonly string[] = EVENTS[name].files;
  return name === 'near' ? [files[Math.min(files.length - 1, Math.floor(clamp(level) * files.length))]] : files;
}

/** Fire an event by its name: its sound and its vibration start together. Never throws. */
export function fx(name: FxName, { about, gain = 1, pan = 0, level = 0 }: FxOptions = {}): void {
  try {
    const q = quietState();
    if (maySound(name, aboutOf(name, about), q) && typeof native.fxPlay === 'function') {
      native.fxPlay(filesFor(name, level), clamp(gain), q.headphones ? clamp(pan, -1, 1) : 0);
    }
  } catch {
    // a missing sound must not stop a scan
  }
  buzz(name);
}

/** Only the vibration of an event. */
export function buzz(name: FxName): void {
  try {
    const wave: readonly number[] = EVENTS[name].vibrationMs;
    if (settings.get().touch && wave.length > 0 && typeof native.fxVibrate === 'function') native.fxVibrate(wave, name);
  } catch {
    // a missing vibration must not stop a scan either
  }
}

/** Cut every sound now. */
export function stopFx(): void {
  try {
    native.fxStop?.();
  } catch {
    // nothing was playing
  }
}
