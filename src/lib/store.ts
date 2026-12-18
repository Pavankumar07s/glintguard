import { useSyncExternalStore } from 'react';

import type { AnalysisResult, NetworkScanResult, RoomResult } from '@glint';

/** In-memory session state for this room (nothing is persisted: privacy by default). */
export type ObjectRecord = {
  scanId: string;
  name: string;
  at: number;
  result: AnalysisResult;
};

type State = { objects: ObjectRecord[]; current: ObjectRecord | null; selectedSpot: number; network: (NetworkScanResult & { at: number }) | null; room: (RoomResult & { at: number }) | null; roomSpot: number };

let state: State = { objects: [], current: null, selectedSpot: 0, network: null, room: null, roomSpot: 0 };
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
  clear() {
    state = { objects: [], current: null, selectedSpot: 0, network: null, room: null, roomSpot: 0 };
    emit();
  },
  nextName() {
    return `Object ${state.objects.length + 1}`;
  },
};

export function useStore() {
  return useSyncExternalStore(store.subscribe, store.get);
}
