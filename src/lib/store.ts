import { useSyncExternalStore } from 'react';

import type { AnalysisResult, NetworkScanResult, RoomResult, TwoLightCompleteEvent } from '@glint';
import type { Verdict } from '@/lib/darkTrigger';

/** In-memory session state for this room (nothing is persisted: privacy by default). */
export type ObjectRecord = {
  scanId: string;
  name: string;
  at: number;
  result: AnalysisResult;
};

/** Two-light test opened from a spot: the rear-camera crop shown on its intro (docs/TWO_LIGHT.md §3). */
export type TwoLightRef = { crop: string | null; title: string };

type State = {
  objects: ObjectRecord[]; current: ObjectRecord | null; selectedSpot: number;
  network: (NetworkScanResult & { at: number }) | null; room: (RoomResult & { at: number }) | null; roomSpot: number;
  /** last Lights-off test (docs/DARK_TRIGGER.md §9 step 9) */
  light: (Verdict & { at: number }) | null;
  twoLightRef: TwoLightRef | null;
  twoLight: (TwoLightCompleteEvent & { at: number }) | null;
};

const EMPTY: State = { objects: [], current: null, selectedSpot: 0, network: null, room: null, roomSpot: 0, light: null, twoLightRef: null, twoLight: null };
let state: State = EMPTY;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const store = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  setCurrent(rec: ObjectRecord) {
    state = { ...state, current: rec, selectedSpot: 0, objects: [rec, ...state.objects.filter((o) => o.scanId !== rec.scanId)] };
    emit();
  },
  open(scanId: string) {
    const rec = state.objects.find((o) => o.scanId === scanId) ?? null;
    state = { ...state, current: rec, selectedSpot: 0 };
    emit();
  },
  rename(scanId: string, name: string) {
    const objects = state.objects.map((o) => (o.scanId === scanId ? { ...o, name } : o));
    state = { ...state, objects, current: state.current?.scanId === scanId ? { ...state.current, name } : state.current };
    emit();
  },
  selectSpot(i: number) {
    state = { ...state, selectedSpot: i };
    emit();
  },
  setRoom(r: RoomResult) {
    state = { ...state, room: { ...r, at: Date.now() }, roomSpot: 0 };
    emit();
  },
  selectRoomSpot(i: number) {
    state = { ...state, roomSpot: i };
    emit();
  },
  setNetwork(n: NetworkScanResult) {
    state = { ...state, network: { ...n, at: Date.now() } };
    emit();
  },
  setLight(v: Verdict) {
    state = { ...state, light: { ...v, at: Date.now() } };
    emit();
  },
  setTwoLightRef(ref: TwoLightRef | null) {
    state = { ...state, twoLightRef: ref };
    emit();
  },
  setTwoLight(r: TwoLightCompleteEvent) {
    state = { ...state, twoLight: { ...r, at: Date.now() } };
    emit();
  },
  clear() {
    state = EMPTY;
    emit();
  },
  nextName() {
    return `Object ${state.objects.length + 1}`;
  },
};

export function useStore() {
  return useSyncExternalStore(store.subscribe, store.get);
}
