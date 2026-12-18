import { useSyncExternalStore } from 'react';

import Glint, { type AiModelId } from '@glint';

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
};

const AI_MODEL_IDS: readonly AiModelId[] = ['lfm25-350m-q8', 'lfm25-1.2b-q4'];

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
};

function load(): Settings {
  try {
    const raw = Glint.getPref('settings');
    const s: Settings = raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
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
    state = { ...DEFAULTS, onboarded: true };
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
