// When the app is locked, and when Android's page to unlock it comes up by itself. Pure: Node runs it
// (tools/r3-device.test.mjs). lock.ts connects it to the app.
import type { UnlockResult } from '@glint';

/** Away for this long, and the app is locked when it comes back. */
export const LOCK_AFTER_MS = 30_000;

export type LockState = {
  /** the setting */
  on: boolean;
  locked: boolean;
  /** the app isn't in front: with the lock on, nothing of it is drawn then */
  away: boolean;
  /** when it went away while it was open, on a clock that counts sleep too */
  leftAt: number | null;
  /** Android's page is open */
  asking: boolean;
  /** Android's page is to come up by itself: each time the app is locked or opened, but not after "cancel" */
  ask: boolean;
  /** the last try went wrong; not for "cancel" */
  failed: boolean;
};

export type LockEvent =
  | { type: 'hidden'; t: number } | { type: 'shown'; t: number }
  | { type: 'asking' }
  /** `possible`: the phone has a screen lock to unlock with */
  | { type: 'answered'; result: UnlockResult; possible: boolean }
  | { type: 'switched'; on: boolean };

export const lockAtStart = (on: boolean): LockState => ({ on, locked: on, away: false, leftAt: null, asking: false, ask: on, failed: false });

export function nextLock(s: LockState, e: LockEvent): LockState {
  switch (e.type) {
    case 'switched':
      // Turned on by someone who has just shown that they can unlock it
      return { ...lockAtStart(false), on: e.on, away: s.away };
    case 'hidden':
      // Coming back brings Android's page up, unless it was that page that hid the app: or "cancel" would open it for ever
      return { ...s, away: true, leftAt: s.on && !s.locked ? e.t : null, ask: s.locked && !s.asking };
    case 'shown': {
      const long = s.on && !s.locked && s.leftAt !== null && e.t - s.leftAt >= LOCK_AFTER_MS;
      if (long) return { ...s, away: false, leftAt: null, locked: true, ask: true, failed: false };
      return { ...s, away: false, leftAt: null };
    }
    case 'asking':
      return { ...s, asking: true, ask: false, failed: false };
    case 'answered': {
      const done = { ...s, asking: false, ask: false };
      if (e.result === 'ok') return { ...done, locked: false, leftAt: null, failed: false };
      if (e.result === 'cancelled') return done;
      // Taking the screen lock away needs the PIN, so whoever did it may come in; and nobody could unlock this any more
      if (e.result === 'unavailable' && !e.possible) return { ...lockAtStart(false), away: s.away };
      return { ...done, failed: true };
    }
  }
}
