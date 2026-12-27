import { useSyncExternalStore } from 'react';

import Glint, { type AiModelId } from '@glint';
import type { KeepFor } from '@/r3/data/types';

/** When a spoken find, or a beep that leads to one, may be heard. */
export type Loud = 'never' | 'headphones' | 'always';

/** User settings, persisted on the phone (SharedPreferences via the native module). */
export type Settings = {
  onboarded: boolean;
  saveScans: boolean; // export raw scans + labels for testing (privacy: off in release by default)
  vibration: boolean;
  voice: boolean;
  sensitivity: 'low' | 'standard' | 'high';
  views: number; // 3 | 4 | 5
  grid: boolean;
  previewTorch: boolean; // torch while framing
  irCamera: 'front' | 'back';
  aiExplain: boolean; // on-device AI explanations (nothing runs until a model is installed)
  aiModel: AiModelId | null; // null = the recommended model for this phone
  aiGpu: boolean; // experimental: try the GPU backend, falls back to CPU
  // Round 3 (docs/06-sound-and-touch.md of the handoff): quiet by default, because a hidden camera may also hear
  sayFinds: Loud; // words and sounds about a find
  beeps: Loud; // sounds that lead to a find
  sounds: boolean; // every other sound
  touch: boolean; // vibration of the Round 3 screens
  onboarded3: boolean; // the Round 3 first minute was seen or skipped (`onboarded` is the Round 2 one)
  round3: boolean; // open the Round 3 screens; false = the Round 2 app (Settings, Developer)
  keepFor: KeepFor; // "Keep scans for": days, or always
  country: string | null; // for the emergency number, ISO capitals such as 'IN', 'ZZ' = another country; null = guess it (emergencyOf)
};

const AI_MODEL_IDS: readonly AiModelId[] = ['lfm25-350m-q8', 'lfm25-1.2b-q4'];

const LOUD: readonly Loud[] = ['never', 'headphones', 'always'];

const KEEP: readonly KeepFor[] = [7, 30, 'always'];

const DEFAULTS: Settings = {
  onboarded: false,
  saveScans: __DEV__,
  vibration: true,
  voice: true,
  sensitivity: 'standard',
  views: 5,
  grid: false,
  previewTorch: false,
  irCamera: 'front',
  aiExplain: true,
  aiModel: null,
  aiGpu: false,
  sayFinds: 'never',
  beeps: 'headphones',
  sounds: true,
  touch: true,
  onboarded3: false,
  round3: true,
  keepFor: 'always',
  country: null,
};

function load(): Settings {
  try {
    const raw = Glint.getPref('settings');
    const saved: Partial<Settings> = raw ? JSON.parse(raw) : {};
    const s: Settings = { ...DEFAULTS, ...saved };
    if (saved.touch === undefined) s.touch = s.vibration; // vibration was already turned off before Round 3
    if (!LOUD.includes(s.sayFinds)) s.sayFinds = DEFAULTS.sayFinds;
    if (!LOUD.includes(s.beeps)) s.beeps = DEFAULTS.beeps;
    if (!KEEP.includes(s.keepFor)) s.keepFor = DEFAULTS.keepFor; // never delete because of a value nobody chose
    if (s.aiModel !== null && !AI_MODEL_IDS.includes(s.aiModel)) s.aiModel = null; // stale id from an older catalog
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}

let state: Settings = load();
const listeners = new Set<() => void>();

export const settings = {
  get: () => state,
  set(patch: Partial<Settings>) {
    state = { ...state, ...patch };
    try {
      Glint.setPref('settings', JSON.stringify(state));
    } catch {}
    listeners.forEach((l) => l());
  },
  reset() {
    state = { ...DEFAULTS, onboarded: true, onboarded3: state.onboarded3 };
    this.set({});
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useSettings() {
  return useSyncExternalStore(settings.subscribe, settings.get);
}
