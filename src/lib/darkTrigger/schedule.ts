// Lights-off test schedule (docs/DARK_TRIGGER.md §6.1; review corrections win): a pure state machine driven by a
// 100 ms tick plus every native event. JS only decides WHEN our light switches; every measured time is the native
// timestamp that comes back (the torch/screen ack, the camera frames), so timer jitter never shifts a measurement.
// Node runs this file directly (tools/dark-trigger.test.mjs): only `import type` plus the core helpers.
import type { DarkLux, DarkSample, DarkStopReason } from '@glint';

// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { DT, anyOnAtEnd, candidateOnMs, darkThr, guardsFor, lightsOffAt, median, type EndReason, type Params, type Trace } from './core.ts';

export type Phase = 'arming' | 'waitDark' | 'D1' | 'S1' | 'D2' | 'S2' | 'D3' | 'done' | 'stopped';
export type Action =
  | { a: 'say'; text: string } | { a: 'haptic'; kind: 'tick' | 'step' | 'done' }
  | { a: 'stim'; k: 1 | 2; on: boolean } // no 'lockExposure' (per review 8)
  | { a: 'finish'; reason: EndReason };
export type Run = {
  phase: Phase; trace: Trace; phaseAt: number; jitter: [number, number];
  pendingStim: { k: 1 | 2; on: boolean; asked: number } | null;
  seed: number; perFrame: boolean; startedAt: number;
  /** native `ready` time; null until it arrives */
  readyAt: number | null;
  base: { meanOn: number; luxOn: number | null; alreadyDark: boolean } | null;
  /** ae-lock: brightness factor from the locked exposure to the manual reference (EXPOSURE_NS at ISO); 1 otherwise */
  expScale: number;
  /** last light number asked for (1 before S1) */
  k: 1 | 2;
  /** change time of the current dark window (lights-off or our light's off ack) */
  winChange: number | null;
  /** D2/D3: a glow was on at the end of the previous dark window, so wait up to D_MAX for it to come back */
  waitBack: boolean;
  p: Params;
};
export type StepInput = {
  now: number; samples?: DarkSample[]; lux?: DarkLux[]; ack?: { on: boolean; t: number };
  stopped?: { reason: DarkStopReason; message?: string };
  /** not in §5's signature: the native `ready` event, which starts the baseline and carries the exposure mode */
  ready?: { t: number; exposure: 'manual' | 'ae-lock'; perFrame: boolean; exposureNs?: number; iso?: number };
};

export const SAY_LIGHTS_OFF = 'Turn the room lights off now.';

/** mulberry32: small seeded PRNG, so the same seed always gives the same jitter (the seed is logged) */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function startRun(o: {
  mode: 'torch' | 'screen'; exposure: 'manual' | 'ae-lock'; perFrame: boolean; seed: number; now: number; p?: Params;
}): Run {
  const p = o.p ?? (DT as Params);
  const rnd = mulberry32(o.seed);
  return {
    phase: 'arming', phaseAt: o.now, startedAt: o.now, seed: o.seed, perFrame: o.perFrame,
    jitter: [Math.round(rnd() * p.S_JITTER), Math.round(rnd() * p.S_JITTER)],
    pendingStim: null, readyAt: null, base: null, expScale: 1, k: 1, winChange: null, waitBack: false, p,
    trace: { version: 1, mode: o.mode, exposure: o.exposure, samples: [], lux: [], events: [] },
  };
}

const terminal = (r: Run) => r.phase === 'done' || r.phase === 'stopped';

/** Every exit path: our light off, then finish (the abort invariant, §4.7). */
function finish(r: Run, reason: EndReason, now: number, acts: Action[]) {
  r.trace.events.push({ kind: 'end', t: now, reason });
  r.phase = reason === 'done' ? 'done' : 'stopped';
  r.phaseAt = now;
  r.pendingStim = null;
  acts.push({ a: 'stim', k: r.k, on: false }, { a: 'finish', reason });
}

function askStim(r: Run, k: 1 | 2, on: boolean, now: number, acts: Action[]) {
  r.k = k;
  r.pendingStim = { k, on, asked: now };
  r.phase = on ? (k === 1 ? 'S1' : 'S2') : k === 1 ? 'D2' : 'D3';
  r.phaseAt = now; // provisional: the window starts at the native ack
  acts.push({ a: 'stim', k, on });
}

const NATIVE_STOP: Record<DarkStopReason, EndReason> = { user: 'user', closed: 'error', error: 'error', background: 'background' };

/** Advance the run. `r` is updated in place (the trace can be long) and returned. */
export function step(r: Run, i: StepInput): { r: Run; actions: Action[] } {
  const acts: Action[] = [];
  if (terminal(r)) return { r, actions: acts };
  const p = r.p, tr = r.trace, now = i.now;
  if (i.samples?.length) for (const s of i.samples) tr.samples.push(s);
  if (i.lux?.length) for (const l of i.lux) tr.lux.push(l);
  if (i.ready && r.readyAt === null) {
    r.readyAt = i.ready.t;
    r.perFrame = i.ready.perFrame;
    tr.exposure = i.ready.exposure;
    // ae-lock meters a dark room up to a normal picture before the lock: judge "already dark" at the manual
    // reference exposure instead (the room's light, not the picture's brightness)
    const { exposureNs, iso } = i.ready;
    if (i.ready.exposure === 'ae-lock' && exposureNs && iso && exposureNs > 0 && iso > 0) {
      r.expScale = (p.EXPOSURE_NS * p.ISO) / (exposureNs * iso);
    }
  }
  if (i.stopped) {
    finish(r, NATIVE_STOP[i.stopped.reason] ?? 'error', now, acts);
    return { r, actions: acts };
  }
  if (i.ack && r.pendingStim && i.ack.on === r.pendingStim.on) {
    const { k, on } = r.pendingStim;
    tr.events.push({ kind: 'stim', k, on, t: i.ack.t, source: tr.mode, perFrame: tr.mode === 'screen' ? true : r.perFrame });
    r.pendingStim = null;
    r.phaseAt = i.ack.t;
    if (!on) r.winChange = i.ack.t;
  }
  if (r.pendingStim && now - r.pendingStim.asked > p.ACK_TIMEOUT_MS) {
    finish(r, 'error', now, acts);
    return { r, actions: acts };
  }

  switch (r.phase) {
    case 'arming': {
      // per review 12: `ready` must arrive within READY_TIMEOUT_MS, else stop instead of waiting forever
      if (r.readyAt === null) {
        if (now - r.startedAt >= p.READY_TIMEOUT_MS) finish(r, 'error', now, acts);
        break;
      }
      const from = r.readyAt;
      const bs = tr.samples.filter((s) => s.t >= from && s.ex === 0);
      if (bs.length && bs[bs.length - 1].t - bs[0].t >= p.BASELINE_MS) {
        const t = bs[bs.length - 1].t;
        const lx = tr.lux.filter((l) => l.t >= bs[0].t && l.t <= t).map((l) => l.lux);
        const luxOn = lx.length ? median(lx) : null;
        // the user may switch the lights off during arming or the baseline ("Tap Start, then turn the room lights
        // off"): a lit-to-dark run inside the baseline is the lights-off itself, judged against the lit part
        const off = baselineDrop(bs, p);
        const meanOn = off ? off.meanOn : median(bs.map((s) => s.mean));
        // already dark only when every baseline sample is dark, as seen or at the manual reference exposure
        const dark = (m: number) => m < p.DARK_ABS || m * r.expScale < p.DARK_ABS;
        const alreadyDark = !off && bs.every((s) => dark(s.mean)) && (luxOn === null || luxOn < p.LUX_DARK_ABS);
        r.base = { meanOn, luxOn, alreadyDark };
        tr.events.push({
          kind: 'baseline', t, meanOn: Math.round(meanOn * 10) / 10, luxOn, alreadyDark,
          ...(r.expScale !== 1 ? { meanRef: Math.round(meanOn * r.expScale * 10) / 10 } : {}),
        });
        if (off) {
          tr.events.push({ kind: 'lightsOff', t: off.t, source: 'camera' });
          r.phase = 'D1';
          r.phaseAt = r.winChange = off.t;
          r.waitBack = false;
        } else if (alreadyDark) {
          // a real D1 from the baseline start, so a camera that went dark just before Start can still come on
          // and end D1 'on'. The L transition is not scored; the best band stays `possible`.
          r.phase = 'D1';
          r.phaseAt = now;
          r.winChange = bs[0].t;
          r.waitBack = false;
        } else {
          r.phase = 'waitDark';
          r.phaseAt = now;
          acts.push({ a: 'say', text: SAY_LIGHTS_OFF });
        }
      } else if (now - from >= p.BASELINE_MS + p.ACK_TIMEOUT_MS) finish(r, 'error', now, acts); // no frames
      break;
    }
    case 'waitDark': {
      const bt = tr.events.find((e) => e.kind === 'baseline')!.t;
      const lo = lightsOffAt(tr.samples.filter((s) => s.t > bt), tr.lux, r.base!, p);
      if (lo) {
        tr.events.push({ kind: 'lightsOff', t: lo.t, source: lo.source });
        r.phase = 'D1';
        r.phaseAt = r.winChange = lo.t;
        r.waitBack = false;
      } else if (now - r.phaseAt >= p.WAIT_DARK_TIMEOUT_MS) finish(r, 'no_dark', now, acts);
      break;
    }
    case 'D1': case 'D2': case 'D3': {
      if (r.pendingStim || r.winChange === null) break; // waiting for the off ack
      const change = r.winChange;
      const lastStim = r.phase === 'D1' ? undefined : [...tr.events].reverse().find((e) => e.kind === 'stim');
      const guardAfter = guardsFor(lastStim, p).after;
      const el = now - r.phaseAt;
      const minMs = r.phase === 'D1' ? p.D1_MIN : p.D_MIN;
      const maxMs = r.phase === 'D1' ? p.D1_MAX : r.waitBack ? p.D_MAX : p.D_IDLE;
      let end = el >= maxMs;
      if (!end && el >= minMs) {
        const win = samplesSince(tr.samples, change);
        // per review 3: only a candidate (absent after the change) can end a window early
        end = candidateOnMs(win, change, guardAfter, now, p) >= p.D_HOLD_ON;
      }
      if (!end) break;
      const last = tr.samples.length ? tr.samples[tr.samples.length - 1].t : now;
      r.waitBack = anyOnAtEnd(samplesSince(tr.samples, change), change + guardAfter, last, p);
      if (r.phase === 'D3') {
        acts.push({ a: 'haptic', kind: 'done' });
        finish(r, 'done', now, acts);
      } else askStim(r, r.phase === 'D1' ? 1 : 2, true, now, acts);
      break;
    }
    case 'S1': case 'S2': {
      if (r.pendingStim) break; // waiting for the on ack: the S window starts there
      const k = r.phase === 'S1' ? 1 : 2;
      // jitter breaks alignment with periodic sources and with anticipation
      if (now - r.phaseAt >= p.S_BASE + r.jitter[k - 1]) askStim(r, k, false, now, acts);
      break;
    }
  }
  return { r, actions: acts };
}

/**
 * A lights-off inside the baseline: the first sample from which every later one is below the dark threshold of the
 * samples before it, for at least DARK_CONFIRM_MS, after a part that was itself lit.
 */
function baselineDrop(bs: DarkSample[], p: Params): { t: number; meanOn: number } | null {
  const last = bs[bs.length - 1].t;
  for (let i = 2; i < bs.length; i++) {
    if (last - bs[i].t < p.DARK_CONFIRM_MS) break;
    const lit = median(bs.slice(0, i).map((s) => s.mean));
    if (lit < p.DARK_ABS) return null; // dark from the start: not a drop
    const thr = darkThr(lit, p);
    if (bs[i].mean < thr && bs.slice(i).every((s) => s.mean < thr)) return { t: bs[i].t, meanOn: lit };
  }
  return null;
}

/** Samples from `t` on (the trace is in time order, so scan back from the end). */
function samplesSince(s: DarkSample[], t: number): DarkSample[] {
  let i = s.length;
  while (i > 0 && s[i - 1].t >= t) i--;
  return s.slice(i);
}

/**
 * Stop from any phase: our light off, then finish. Does nothing once the run is done or stopped: pushing /guide from
 * the result blurs the screen and must not rewrite the verdict (per review 12).
 */
export function abort(r: Run, reason: 'user' | 'blur' | 'background' | 'error', now: number): { r: Run; actions: Action[] } {
  const acts: Action[] = [];
  if (terminal(r)) return { r, actions: acts };
  finish(r, reason, now, acts);
  return { r, actions: acts };
}
