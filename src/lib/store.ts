import type { AnalysisResult } from '@glint';

/** In-memory session state (nothing is persisted: privacy by default). */
export type ObjectRecord = {
  scanId: string;
  name: string;
  at: number;
  result: AnalysisResult;
};

type State = {
  objects: ObjectRecord[];
  current: ObjectRecord | null;
  /** Dev: also save raw scans to app storage so they can be pulled for tuning. */
  saveScansForTesting: boolean;
};

// Raw-scan export is on while developing (data collection) and off by default in release builds (privacy).
const state: State = { objects: [], current: null, saveScansForTesting: __DEV__ };
const listeners = new Set<() => void>();

export const store = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  setCurrent(rec: ObjectRecord) {
    state.current = rec;
    state.objects = [rec, ...state.objects.filter((o) => o.scanId !== rec.scanId)];
    listeners.forEach((l) => l());
  },
  setSaveScans(v: boolean) {
    state.saveScansForTesting = v;
    listeners.forEach((l) => l());
  },
  clear() {
    state.objects = [];
    state.current = null;
    listeners.forEach((l) => l());
  },
};

import { useSyncExternalStore } from 'react';
export function useStore() {
  return useSyncExternalStore(store.subscribe, store.get);
}
