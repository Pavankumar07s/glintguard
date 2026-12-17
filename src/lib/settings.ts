import { useSyncExternalStore } from 'react';

import Glint from '@glint';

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
};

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
};

function load(): Settings {
  try {
    const raw = Glint.getPref('settings');
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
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
