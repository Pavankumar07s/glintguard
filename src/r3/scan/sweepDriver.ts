// Between the scan logic and GlintCameraView: one sweep at a time, and every sweep that was started ends in exactly one way,
// `lost` or a result that `complete` accepts. The native side ends a sweep without a word in some cases (it was asked to stop
// while the camera was already closed), and says 'cancelled' both when we cancel and when the camera goes away; this sorts
// that out. Pure: Node runs it directly (tools/r3-camera.test.mjs).

/**
 * cancelling: we stopped it and wait for the native side to say so; the next one starts after that.
 * finishing: asked to end, still the camera's. analysing: the camera is free, the result will come.
 */
export type SweepPhase = 'idle' | 'opening' | 'running' | 'finishing' | 'analysing' | 'cancelling';
export type LostWhy = 'camera' | 'failed';

export type SweepCamera = {
  start: () => Promise<unknown>;
  finish: () => Promise<unknown>;
  cancel: () => Promise<unknown>;
  /** While the result is worked out: without the room picture (`all`), or only without the sharp part of it, which takes longest. */
  skipPicture?: (all: boolean) => Promise<unknown>;
  /** While the result is worked out: the scan is thrown away, so neither picture nor distances. */
  dropPicture?: () => Promise<unknown>;
  /** While the result is worked out: the floor lap (floorLap.ts) begins, or doesn't. */
  startFloor?: (whole: boolean) => Promise<unknown>;
  skipFloor?: () => Promise<unknown>;
};

export type DriverEvents = {
  /** native 'metering': hold still */
  metering?: () => void;
  /** native 'scanning' */
  started: () => void;
  /** It ended without a result: nothing in it was checked. */
  lost: (why: LostWhy) => void;
  changed?: () => void;
};

export const WAIT = {
  /** metering takes 2.5 s at most */
  open: 12_000,
  /** from finishScan() to the first sign that it is being analysed */
  finish: 5_000,
  /** RoomProcessor gives up after 90 s; the picture comes after that */
  analyse: 150_000,
  cancel: 1_000,
  /** 'cancelled' can come just before the news that the app was hidden, which is the better reason */
  reason: 250,
} as const;

export type SweepDriver = ReturnType<typeof createSweepDriver>;

/** `after` runs something later and returns the function that calls it off. */
export function createSweepDriver(events: DriverEvents, after: (ms: number, run: () => void) => () => void) {
  let phase: SweepPhase = 'idle';
  let camera: SweepCamera | null = null;
  let queued: SweepCamera | null = null;
  let stopTimer: (() => void) | null = null;
  /** somebody waits for the result, though no sweep is queued yet */
  let waits = false;
  /** it is lost, but why is not told yet */
  let untold: LostWhy | null = null;

  function go(next: SweepPhase, wait?: number, late?: () => void) {
    stopTimer?.();
    stopTimer = wait !== undefined && late ? after(wait, late) : null;
    if (next !== phase) {
      phase = next;
      events.changed?.();
    }
  }
  function idle() {
    go('idle');
    if (!queued) return;
    const next = queued;
    queued = null;
    begin(next);
  }
  function lose(why: LostWhy) {
    untold = null;
    go('idle');
    events.lost(why);
  }
  function tell() {
    if (untold) lose(untold);
  }
  function hurry(all: boolean) {
    if (phase === 'analysing') void camera?.skipPicture?.(all).catch(() => undefined);
  }
  function stopLate() {
    void camera?.cancel().catch(() => undefined);
    lose('failed');
    go('cancelling', WAIT.cancel, idle);
  }
  function begin(c: SweepCamera) {
    camera = c;
    waits = false;
    untold = null;
    go('opening', WAIT.open, stopLate);
    c.start().catch(() => {
      if (camera === c && phase === 'opening') lose('camera');
    });
  }

  return {
    phase: () => phase,
    /** Starts when the one before has really ended. */
    start(c: SweepCamera) {
      if (phase === 'idle') return begin(c);
      queued = c;
      hurry(false); // somebody stands there with the phone up
    },
    /** Nobody wants the picture of the sweep that is being analysed: its result comes at once then. */
    skipPicture: () => hurry(true),
    /** The scan is thrown away. Unlike skipPicture nobody waits for the distances either. */
    drop() {
      if (phase !== 'analysing') return;
      if (camera?.dropPicture) void camera.dropPicture().catch(() => undefined);
      else hurry(true);
    },
    /** They carry on before the result is in: leave out what takes longest. */
    hurry() {
      waits = true;
      hurry(false);
    },
    startFloor: (whole: boolean) => void camera?.startFloor?.(whole).catch(() => undefined),
    skipFloor: () => void camera?.skipFloor?.().catch(() => undefined),
    /** The result waited for the floor lap: its time begins again. */
    floorEnded() {
      if (phase === 'analysing') go('analysing', WAIT.analyse, () => lose('failed'));
    },
    /** End it now, with a result. */
    finish() {
      if (untold) return tell();
      // Nothing is running, so no result can come: say so, or the scan would wait for ever.
      if (phase === 'idle' || phase === 'cancelling') return events.lost('failed');
      if (phase !== 'opening' && phase !== 'running') return;
      go('finishing', WAIT.finish, stopLate);
      camera?.finish().catch(() => undefined);
    },
    /** End it without a result. Once it is being analysed the result still comes. */
    cancel() {
      untold = null;
      queued = null;
      if (phase !== 'opening' && phase !== 'running' && phase !== 'finishing') return;
      go('cancelling', WAIT.cancel, idle);
      camera?.cancel().catch(() => undefined);
    },
    /** onState */
    state(s: string) {
      if (s === 'metering' && phase === 'opening') events.metering?.();
      if (s === 'scanning' && phase === 'opening') {
        go('running');
        events.started();
      }
      if (s === 'analysing' && phase !== 'idle' && phase !== 'opening') {
        go('analysing', WAIT.analyse, () => lose('failed'));
        if (queued || waits) hurry(false);
      }
      if (s === 'cancelled') {
        if (phase === 'cancelling') idle();
        else if (phase === 'opening' || phase === 'running' || phase === 'finishing') {
          untold = 'camera';
          go('idle');
          stopTimer = after(WAIT.reason, tell);
        }
      }
    },
    /** onCameraError. What is being analysed doesn't need the camera any more. */
    error() {
      if (phase === 'cancelling') idle();
      else if (phase === 'opening' || phase === 'running' || phase === 'finishing') lose('camera');
      else tell();
    },
    /** onScanComplete. False = it belongs to no sweep we still wait for: throw it away, with its picture. */
    complete(): boolean {
      const mine = phase === 'running' || phase === 'finishing' || phase === 'analysing';
      if (mine) go('idle');
      return mine;
    },
    /** After `complete` was dealt with: lets a sweep that was asked for in the meantime begin. */
    next() {
      if (phase === 'idle' && !untold) idle();
    },
    /** The app was hidden: the reason is known now. */
    tell,
    dispose() {
      queued = null;
      untold = null;
      stopTimer?.();
      stopTimer = null;
      if (phase === 'opening' || phase === 'running' || phase === 'finishing') camera?.cancel().catch(() => undefined);
      phase = 'idle';
    },
  };
}
