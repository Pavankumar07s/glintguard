import { useSyncExternalStore } from 'react';
import { AppState, Keyboard } from 'react-native';

import Glint from '@glint';
import { settings } from '@/lib/settings';

import { LOCK } from '../data/copyDevice';
import { fx } from '../fx';
import { message } from '../parts/Message';
import { lockAtStart, type LockEvent, type LockState, nextLock } from './lockRules';

// App lock (docs/09-data.md): Android's own page asks for a fingerprint, a face or the phone's PIN. Nothing here knows what it was.

const canLock = () => {
  try {
    return typeof Glint.unlock === 'function' && Glint.lockAvailable();
  } catch {
    return false;
  }
};
/** With the lock on: no screenshots, and blank among the recent apps. */
function secure(on: boolean) {
  try {
    Glint.setSecure(on);
  } catch {
    // an older build
  }
}
/** It counts sleep, which performance.now() doesn't, and nobody can turn it back, as the time of day can be. */
const now = () => Glint.clockMs();

// Started before the app is in front: Android's page waits for "active"
let state: LockState = { ...lockAtStart(settings.get().appLock), away: AppState.currentState === 'background' };
const listeners = new Set<() => void>();

function send(e: LockEvent) {
  const before = state;
  state = nextLock(state, e);
  if (state === before) return;
  if (state.locked && !before.locked) Keyboard.dismiss();
  if (state.on !== settings.get().appLock) settings.set({ appLock: state.on });
  if (state.on !== before.on) secure(state.on);
  listeners.forEach((l) => l());
}

if (state.on) secure(true);
AppState.addEventListener('change', (s) => {
  if (s === 'background') send({ type: 'hidden', t: now() });
  else if (s === 'active') send({ type: 'shown', t: now() });
});

export const lock = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  /** Android's page, by itself or with the button. */
  async open(): Promise<void> {
    if (!state.locked || state.asking) return;
    send({ type: 'asking' });
    const result = await Glint.unlock(LOCK.prompt).catch(() => 'failed' as const);
    const possible = result !== 'unavailable' || canLock();
    send({ type: 'answered', result, possible });
    if (result === 'ok') fx('on');
    else if (!possible) message.show({ text: LOCK.wentOff });
    else if (result !== 'cancelled') fx('no');
  },
};

let switching = false;
/** The switch in Settings. Both ways need the fingerprint or the PIN: on proves that it works, off that it is allowed. */
export async function setAppLock(on: boolean): Promise<void> {
  if (switching || on === state.on) return;
  if (!canLock()) {
    fx('no');
    message.show({ text: LOCK.noScreenLock });
    return;
  }
  switching = true;
  try {
    const result = await Glint.unlock(on ? LOCK.promptOn : LOCK.promptOff).catch(() => 'failed' as const);
    if (result === 'cancelled') return;
    if (result !== 'ok') {
      fx('no');
      message.show({ text: LOCK.failed, icon: 'bad' });
      return;
    }
    send({ type: 'switched', on });
    message.show({ text: on ? LOCK.on : LOCK.off, icon: 'ok' });
  } finally {
    switching = false;
  }
}

/** Locked: nothing may run behind the lock page, least of all the camera. */
export const useLocked = (): boolean => useSyncExternalStore(lock.subscribe, () => state.locked);
export const useLock = (): LockState => useSyncExternalStore(lock.subscribe, lock.get);
