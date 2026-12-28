// The note about a paused scan (101), kept true from the store: it is there while that scan is paused and nowhere else. Pure,
// over the store: Node runs it (tools/r3-device.test.mjs). index.ts connects it to Android.
import type { ScanPausedNotice } from '@glint';

import type { Db } from '../data/db';
import type { Machine } from '../data/scanMachine';
import type { PauseWhy, Scan } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { NOTICE_SPOT } from '../data/copyDevice.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { nextOpen, progressOf } from '../data/scanMachine.ts';

/** Stopped by something else than the person or the scan: they were away, or came back from another question of Android's. */
const AWAY: readonly (PauseWhy | null)[] = ['hidden', 'call', 'screenOff', 'closed'];

export type ScanRef = { placeId: string; scanId: string };

/** The ids of the store are letters and digits, so a dot keeps them apart. */
export const idOf = (s: ScanRef) => `${s.placeId}.${s.scanId}`;
export function refOf(id: string | null): ScanRef | null {
  const [placeId, scanId, more] = (id ?? '').split('.');
  return placeId && scanId && more === undefined ? { placeId, scanId } : null;
}

/** What the note says. No name of a place or a room is in it, because it can be read on the lock screen. */
export function noticeOf(placeId: string, scan: Pick<Scan, 'id' | 'roomId' | 'spots' | 'pausedWhy'>): ScanPausedNotice {
  const todo = nextOpen(scan.spots); // the same rule as the scan's own
  const at = todo < 0 ? scan.spots.length - 1 : todo;
  // "Saved for later" starts that spot over, so nothing of it counts
  const half = scan.pausedWhy === 'saved' || todo < 0 ? 0 : progressOf({ visits: scan.spots, at, sweep: null } as unknown as Machine);
  // Only a scan from before had a list of spots. Of any other nobody knows how many places it will take: the bar is this round
  const listed = scan.spots.length > 1 && !scan.spots.some((v) => v.asked);
  return {
    id: idOf({ placeId, scanId: scan.id }), spot: listed ? at + 1 : 1, total: listed ? scan.spots.length : 1, nextSpot: todo < 0 ? '' : NOTICE_SPOT[scan.spots[at].key],
    part: todo < 0 ? 1 : half, page: `/r3/camera?placeId=${placeId}&roomId=${scan.roomId}&resume=1`,
  };
}

/** End: what was not stood at is skipped, never counted as checked. What was found stays. False = it could not be stored. */
export function endScan(db: Db, { placeId, scanId }: ScanRef): boolean {
  const scan = db.getPlace(placeId).rec?.scans.find((s) => s.id === scanId);
  if (!scan || scan.state === 'done') return true;
  // One that was left halfway stays open, and the result says how much of it is
  const left = scan.spots.filter((v) => v.state === 'todo' && !v.coverage.some((c) => c > 0));
  return left.every((v) => db.saveSpot(placeId, scanId, { ...v, state: 'skipped' })) && db.setScanState(placeId, scanId, 'done', null);
}

export type NoticeDeps = {
  db: Db;
  /** false = notifications are off */
  show: (n: ScanPausedNotice) => boolean;
  hide: () => void;
  /** Android's own question, once ever. True = allowed now */
  ask: () => Promise<boolean>;
  /** may it be asked: not asked before, and the app is in front */
  mayAsk: () => boolean;
  /** "Leave this scan?" is open in front of the user: the scan is stored as paused, but nothing is decided */
  undecided: () => boolean;
  /** which note is up, for the next start of the app */
  remember: (id: string | null) => void;
};

export function createNotice(deps: NoticeDeps, up: ScanRef | null = null) {
  const { db } = deps;
  let now: ScanRef | null = up;
  /** what the note says now; null = there is none. After a restart: one is up, and we don't know its words */
  let shown: string | null = up ? 'before' : null;
  let working = false;
  let again = false;

  /** words that Android would not show: not tried again until the app was away, where that can be changed */
  let refused: string | null = null;

  function away() {
    if (shown === null) return;
    deps.hide();
    shown = null;
    deps.remember(null);
  }

  async function check(): Promise<void> {
    if (!now) return;
    const mine = now;
    const { state, rec } = db.getPlace(mine.placeId);
    if (state === 'loading' || db.getPlaces().state !== 'ready') return;
    const scan = rec?.scans.find((s) => s.id === mine.scanId);
    // A place that can't be opened now may be there tomorrow, but nothing can be carried on in it
    if (!scan || scan.state === 'done') {
      away();
      now = null;
      return;
    }
    if (scan.state === 'running') return away();
    if (shown === 'before' || deps.undecided()) return;
    const n = noticeOf(mine.placeId, scan);
    const words = JSON.stringify(n);
    if (shown === words || refused === words) return;
    // First stored, then said: "paused" must be true also when the app is stopped now
    if (!(await db.flush()) || now !== mine) return;
    const still = db.getPlace(mine.placeId).rec?.scans.find((s) => s.id === mine.scanId);
    if (still?.state !== 'paused' || deps.undecided()) return;
    let ok = deps.show(n);
    if (!ok && !AWAY.includes(still.pausedWhy) && deps.mayAsk() && (await deps.ask())) {
      // The answer can take a while, and the scan may have gone on
      if (now !== mine || db.getPlace(mine.placeId).rec?.scans.find((s) => s.id === mine.scanId)?.state !== 'paused') return;
      ok = deps.show(n);
    }
    if (!ok) away(); // an older one of this scan
    refused = ok ? null : words;
    if (!ok) return;
    shown = words;
    deps.remember(n.id);
  }

  /** One look at a time; what changes meanwhile is looked at after it. */
  function look(): void {
    if (working) {
      again = true;
      return;
    }
    working = true;
    void check().catch(() => undefined).then(() => {
      working = false;
      if (!again) return;
      again = false;
      look();
    });
  }

  return {
    look,
    /** The app is in front again: notifications may have been turned on. */
    retry() {
      refused = null;
      look();
    },
    /** From here on the note is about this scan. */
    follow(s: ScanRef) {
      if (now?.placeId === s.placeId && now.scanId === s.scanId) {
        if (shown === 'before') shown = ''; // the scan is open again: from here on we know its words
        return look();
      }
      away();
      now = s;
      look();
    },
    /** What it follows; null = nothing. */
    following: () => now,
  };
}
