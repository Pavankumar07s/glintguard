import { useSyncExternalStore } from 'react';

import Glint, { type AiModelId } from '@glint';
import type { KeepFor } from '@/r3/data/types';

/** When a spoken find, or a beep that leads to one, may be heard. */
export type Loud = 'never' | 'headphones' | 'always';

export type IrAnswer = 'unknown' | 'seen' | 'no';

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
  irBackFirst: boolean; // since 30 December the back camera comes first; missing = a choice from before that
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
  irFront: IrAnswer; // the Round 3 Dark mode: did this camera see a TV remote? 'unknown' = not tried yet
  irBack: IrAnswer;
  twoLight: boolean; // offer the two-light test (Settings, Developer): it was never tried on a real camera
  appLock: boolean; // fingerprint, face or the phone's PIN to open the app (src/r3/lock)
  safetyRead: number; // the version of "Before your first scan" that was understood (SAFETY in src/r3/data/copyLegal.ts); 0 = none
  wifiRead: number; // the same for the question before the first Wi-Fi check (WIFI_ASK)
  askedNotes: boolean; // Android's question about notifications was asked: once, at the first paused scan
  askedDepth: boolean; // the 3D room was offered before a scan: once (src/r3/scan/depth.ts)
  updateLook: boolean; // once a day, ask GitHub for a new version of the app (src/r3/update)
  updateInstall: boolean; // install it while the app is put away, where Android allows that
  country: string | null; // for the emergency number, ISO capitals such as 'IN', 'ZZ' = another country; null = guess it (emergencyOf)
};

const AI_MODEL_IDS: readonly AiModelId[] = ['lfm25-350m-q8', 'lfm25-1.2b-q4'];

const LOUD: readonly Loud[] = ['never', 'headphones', 'always'];

const KEEP: readonly KeepFor[] = [7, 30, 'always'];

const IR: readonly IrAnswer[] = ['unknown', 'seen', 'no'];

const DEFAULTS: Settings = {
  onboarded: false,
  saveScans: __DEV__,
  vibration: true,
  voice: true,
  sensitivity: 'standard',
  views: 5,
  grid: false,
  previewTorch: false,
  irCamera: 'back',
  irBackFirst: true,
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
  irFront: 'unknown',
  irBack: 'unknown',
  twoLight: false,
  appLock: false,
  safetyRead: 0,
  wifiRead: 0,
  askedNotes: false,
  askedDepth: false,
  updateLook: true,
  updateInstall: false,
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
    if (saved.irBackFirst === undefined) s.irCamera = 'back';
    if (!IR.includes(s.irFront)) s.irFront = 'unknown';
    if (!IR.includes(s.irBack)) s.irBack = 'unknown';
    if (!KEEP.includes(s.keepFor)) s.keepFor = DEFAULTS.keepFor; // never delete because of a value nobody chose
    if (typeof s.safetyRead !== 'number') s.safetyRead = 0; // then it is shown again
    if (typeof s.wifiRead !== 'number') s.wifiRead = 0;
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
    state = { ...DEFAULTS, onboarded: true, onboarded3: state.onboarded3, irFront: state.irFront, irBack: state.irBack, appLock: state.appLock, safetyRead: state.safetyRead, wifiRead: state.wifiRead, askedNotes: state.askedNotes, askedDepth: state.askedDepth, updateLook: state.updateLook, updateInstall: state.updateInstall };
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
