// What the back button and the back gesture close first (handoff docs/08-behaviour.md, "Panel and back"). Pure: Node runs
// it directly (tools/r3-shell.test.mjs). useBack.ts connects it to Android.

/**
 * First in the list is closed first. `look`: only the room picture is on the screen, and back brings the rest again. `scan` asks
 * "Leave this scan?"; `screen` goes one level up.
 */
export const BACK_ORDER = ['menu', 'showMessage', 'report', 'photo', 'photos', 'look', 'panel', 'scan', 'screen'] as const;
export type BackLayer = (typeof BACK_ORDER)[number];

export type BackStack = {
  /** Returns the function that takes it away again. */
  add(layer: BackLayer, run: () => boolean | void): () => void;
  /** Runs the first one that has something to do. False = nobody did: Android's own back goes on. */
  press(): boolean;
  size(): number;
};

export function createBackStack(): BackStack {
  let list: { layer: BackLayer; run: () => boolean | void }[] = [];
  return {
    add(layer, run) {
      const x = { layer, run };
      list = [...list, x];
      return () => { list = list.filter((y) => y !== x); };
    },
    press() {
      for (const layer of BACK_ORDER) {
        // the newest of the same kind first
        for (const x of list.filter((y) => y.layer === layer).reverse()) if (x.run() !== false) return true;
      }
      return false;
    },
    size: () => list.length,
  };
}
