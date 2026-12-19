// Simulated world for tools/dark-trigger.test.mjs (docs/DARK_TRIGGER.md §8a): drives the real schedule.ts and core.ts
// end to end. At 30 Hz it makes DarkSamples from the room light, our light (it changes at the native ack, 100-270 ms
// after the request for the torch, 20-50 ms for the screen, per reviews 2 and 11), IR source models at set positions,
// per-frame detection probability, false weak dets and gyro. mean: lit room 210, dark 12, our light on 150.
import * as Core from '../../src/lib/darkTrigger/core.ts';
import * as Sch from '../../src/lib/darkTrigger/schedule.ts';

export const FRAME_MS = 1000 / 30;
/** an elapsedRealtime-like origin, so no time is ever 0 */
export const T0 = 5_000_000;

const uni = (rnd, a, b) => a + (b - a) * rnd();
const gauss = (rnd) => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());

// ---- IR source models. update(w) returns whether the IR is on at w.t. ----

/**
 * A night-vision camera with a photoresistor: night after `night` ms of continuous dark, day after `day` ms of
 * continuous light. It sees the room light and our light (`reach`: our light gets to its sensor).
 */
export function nightCamera({ x, y, night = 2000, day = 1500, reach = true }) {
  let state = null, since = null, lit = null;
  return {
    x, y, kind: 'camera',
    update(w) {
      const sensed = w.roomLit || (reach && w.ourLight);
      if (state === null) { state = sensed ? 'day' : 'night'; lit = sensed; since = w.t - 60_000; }
      if (sensed !== lit) { lit = sensed; since = sensed ? w.lightOnT(w.t) : w.lightOffT(w.t); }
      if (state === 'day' && !lit && w.t - since >= night) state = 'night';
      if (state === 'night' && lit && w.t - since >= day) state = 'day';
      return state === 'night';
    },
  };
}

/** A TV remote held down the whole run. pDet < 1: a pulsed remote that the camera catches on some frames only. */
export const remoteHeld = ({ x, y, pDet }) => ({ x, y, pDet, kind: 'remote', update: () => true });

/**
 * A remote timed by hand: pressed `lo..hi` ms after the room goes dark or our light goes off, released `rel` ms after
 * our light comes on (a person counting to 2). `delays` records the press delays that really happened.
 */
export function remoteHandTimed({ x, y, lo = 1600, hi = 2400, relLo = 200, relHi = 600 }) {
  let pressAt = null, releaseAt = null, on = false, seen = { off: null, on: null, room: null };
  const src = {
    x, y, kind: 'hand', delays: [],
    update(w) {
      if (w.roomOffT !== null && w.roomOffT !== seen.room) { seen.room = w.roomOffT; pressAt = w.roomOffT + uni(w.rnd, lo, hi); }
      if (w.lastOn !== null && w.lastOn !== seen.on) { seen.on = w.lastOn; releaseAt = w.lastOn + uni(w.rnd, relLo, relHi); pressAt = null; }
      if (w.lastOff !== null && w.lastOff !== seen.off) { seen.off = w.lastOff; pressAt = w.lastOff + uni(w.rnd, lo, hi); }
      if (pressAt !== null && w.t >= pressAt) {
        src.delays.push(pressAt - (seen.off !== null && seen.off > (seen.on ?? -1) ? seen.off : seen.room));
        pressAt = null; on = true; releaseAt = null;
      }
      if (releaseAt !== null && w.t >= releaseAt) { on = false; releaseAt = null; }
      return on;
    },
  };
  return src;
}

/** A remote pressed at random: press starts are a Poisson process (`rate` per s), each held U(0.3, holdMax) s. */
export function remoteRandom({ x, y, rate, holdMax, seed }) {
  const rnd = Sch.mulberry32(seed ^ 0x9e3779b9);
  const presses = [];
  let t = T0;
  while (t < T0 + 200_000) {
    t += (-Math.log(1 - rnd()) / rate) * 1000;
    presses.push([t, t + uni(rnd, 300, holdMax * 1000)]);
  }
  let i = 0;
  return {
    x, y, kind: 'random',
    update(w) {
      while (i < presses.length && presses[i][1] < w.t) i++;
      for (let j = i; j < presses.length && presses[j][0] <= w.t; j++) if (w.t <= presses[j][1]) return true;
      return false;
    },
  };
}

/** Something blinking on its own clock (on for half of each period). */
export const blinker = ({ x, y, periodMs = 1000, phase = 0 }) => ({
  x, y, kind: 'blinker', update: (w) => (((w.t - T0 + phase) % periodMs) + periodMs) % periodMs < periodMs / 2,
});

/** A glow that is on for `durMs`, `afterMs` after the room goes dark, then gone for good (seen once). */
export const glowOnce = ({ x, y, afterMs = 1000, durMs = 3000 }) => ({
  x, y, kind: 'once', update: (w) => w.roomOffT !== null && w.t >= w.roomOffT + afterMs && w.t < w.roomOffT + afterMs + durMs,
});

// ---- the world ----

/**
 * Run one test. Options:
 * - roomOffAt: ms after Start when the room lights go off; null = never; 'dark' = already dark at Start
 * - sources: IR models above; glints: strong white dets only while our light is on (torch glints on glossy decoys)
 * - meanStim: scene mean while our light is on in the dark (weak light: 12 + 5)
 * - hooks get the world { t, phase, phaseAt, run, rnd }: gyro(w), ex(w), relight(w), abort(w) -> reason | null
 * - noReady: the native `ready` never comes; alsLagMs: also send light-sensor values that lag the room by this much
 * - exposure: 'manual' (default) or 'ae-lock' with the locked readyExposureNs / readyIso the `ready` event carries
 */
export function simulate(o = {}) {
  const seed = o.seed ?? 1;
  const mode = o.mode ?? 'torch';
  const perFrame = o.perFrame ?? true;
  const rnd = Sch.mulberry32(seed * 7919 + 17);
  const sources = o.sources ?? [];
  const pDet = o.pDet ?? 0.95;
  const falseWeak = o.falseWeak ?? 0.03;
  const meanLit = o.meanLit ?? 210, meanDark = o.meanDark ?? 12, meanStim = o.meanStim ?? 150;
  const readyDelay = o.readyDelay ?? 1500;
  const roomOffT = o.roomOffAt === 'dark' ? T0 - 600_000 : o.roomOffAt == null ? null : T0 + o.roomOffAt;
  const exposure = o.exposure ?? 'manual';
  const run = Sch.startRun({ mode, exposure: 'manual', perFrame: true, seed, now: T0, p: o.p });
  const actions = [], phases = [{ p: run.phase, t: T0 }], asks = [], acks = [];
  let relit = false;
  let ourLight = false, lastOn = null, lastOff = null;
  const pendingAcks = []; // { on, t (frame time when it takes effect), deliverAt }
  let buffer = [], delivered = [];
  let nextFlush = T0 + readyDelay + 200, nextTick = T0 + 100, nextLux = T0 + readyDelay, luxBuf = [];

  const world = {
    t: T0, rnd, run, roomLit: true, ourLight: false, roomOffT: null, lastOn: null, lastOff: null,
    get phase() { return run.phase; }, get phaseAt() { return run.phaseAt; },
    /** exact change times, so sources react to the change itself and not to the frame after it */
    lightOnT: (t) => (relit || lastOn === null ? t : lastOn),
    lightOffT: (t) => {
      const c = Math.max(lastOff ?? -Infinity, roomOffT !== null && roomOffT <= t ? roomOffT : -Infinity);
      return c > -Infinity ? c : t;
    },
  };

  const apply = (acts, now) => {
    for (const a of acts) {
      actions.push({ ...a, t: now });
      if (a.a === 'stim') {
        asks.push({ k: a.k, on: a.on, t: now });
        const lat = mode === 'torch' ? uni(rnd, 100, 270) : uni(rnd, 20, 50);
        const ft = T0 + Math.ceil((now + lat - T0) / FRAME_MS) * FRAME_MS; // first frame exposed with the new state
        if (a.on !== ourLight || pendingAcks.length) pendingAcks.push({ on: a.on, t: ft, deliverAt: ft + uni(rnd, 5, 30) });
      }
    }
  };

  const maxT = T0 + (o.maxMs ?? 160_000);
  for (let f = 0; ; f++) {
    const t = T0 + f * FRAME_MS;
    if (t > maxT || run.phase === 'done' || run.phase === 'stopped') break;
    world.t = t;
    // our light takes effect at its ack frame
    for (const a of pendingAcks) if (!a.applied && a.t <= t + 1e-6) {
      a.applied = true; ourLight = a.on;
      if (a.on) lastOn = a.t; else lastOff = a.t;
    }
    if (!relit && o.relight && o.relight(world)) relit = true;
    const roomLit = relit || roomOffT === null || t < roomOffT;
    Object.assign(world, { roomLit, ourLight, roomOffT: roomOffT !== null && t >= roomOffT ? roomOffT : null, lastOn, lastOff });

    // the native camera: one sample per frame from `ready` on
    const on = sources.map((s) => s.update(world));
    if (t >= T0 + readyDelay && !o.noReady) {
      const d = [];
      if (!roomLit) {
        sources.forEach((s, i) => {
          if (on[i] && rnd() < (s.pDet ?? pDet)) {
            d.push([+(s.x + 0.003 * gauss(rnd)).toFixed(3), +(s.y + 0.003 * gauss(rnd)).toFixed(3), Math.round(uni(rnd, 170, 235)), 1, 1]);
          }
        });
      }
      if (ourLight && o.glints) {
        for (const [gx, gy] of [[0.4, 0.5], [0.55, 0.45], [0.3, 0.72]]) if (rnd() < 0.9) d.push([gx, gy, 240, 1, 1]);
      }
      if (rnd() < falseWeak) d.push([+rnd().toFixed(3), +rnd().toFixed(3), 70, 0, 1]);
      const base = roomLit ? meanLit : ourLight ? meanStim : meanDark;
      buffer.push({
        t: Math.round(t * 1000) / 1000, mean: Math.round((base + uni(rnd, -1.5, 1.5)) * 10) / 10,
        gyro: o.gyro ? o.gyro(world) : Math.abs(0.02 * gauss(rnd)), ex: o.ex ? o.ex(world) : 0, d: d.slice(0, 6),
      });
    }
    // P1 light sensor (log only): on-change about every 160 ms, lagging the room by alsLagMs
    if (o.alsLagMs !== undefined && t >= nextLux) {
      nextLux += 160;
      const litThen = relit || roomOffT === null || t - o.alsLagMs < roomOffT;
      luxBuf.push({ t: Math.round(t), lux: litThen ? 180 : 0.4 });
    }
    if (t >= nextFlush) { delivered.push(...buffer); buffer = []; nextFlush += 200; }

    // JS: one step per 100 ms tick, with whatever native sent since the last one
    if (t >= nextTick) {
      nextTick += 100;
      const input = { now: t };
      if (delivered.length) { input.samples = delivered; delivered = []; }
      if (luxBuf.length) { input.lux = luxBuf; luxBuf = []; }
      if (!o.noReady && t >= T0 + readyDelay && run.readyAt === null) input.ready = {
        t: T0 + readyDelay, exposure, perFrame,
        ...(exposure === 'ae-lock' ? { exposureNs: o.readyExposureNs ?? 33_000_000, iso: o.readyIso ?? 3200 } : { exposureNs: 20_000_000, iso: 800 }),
      };
      const ack = pendingAcks.find((a) => a.applied && !a.sent && a.deliverAt <= t);
      if (ack) { ack.sent = true; input.ack = { on: ack.on, t: ack.t }; acks.push({ on: ack.on, t: ack.t }); }
      const before = run.phase;
      const reason = o.abort ? o.abort(world) : null;
      apply(Sch.step(run, input).actions, t);
      if (reason && run.phase !== 'done' && run.phase !== 'stopped') apply(Sch.abort(run, reason, t).actions, t);
      if (run.phase !== before) phases.push({ p: run.phase, t });
    }
  }
  return { run, trace: run.trace, verdict: Core.analyze(run.trace, o.p), actions, phases, asks, acks, sources, roomOffT };
}

/** Run `n` seeds of one setup; `make(seed)` returns simulate() options. */
export function batch(n, make, first = 1) {
  const out = [];
  for (let s = first; s < first + n; s++) out.push({ seed: s, ...simulate({ seed: s, ...make(s) }) });
  return out;
}
