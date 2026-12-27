import type { ScanRef } from './notice';

/** The room scan that is open in the camera now. The camera page fills it in; the note, and a second camera page, ask. */
export type LiveScan = ScanRef & {
  roomId: string;
  /** "Leave this scan?" is open */
  undecided: boolean;
  /** Saves it as it is and leaves the camera; resolves when everything of it is stored. */
  finish: () => Promise<void>;
};

let now: LiveScan | null = null;

export const liveScan = {
  get: () => now,
  set(s: LiveScan) {
    now = s;
  },
  /** Only by the page that filled it in. */
  clear(scanId: string) {
    if (now?.scanId === scanId) now = null;
  },
};
