// Lights-off test (Dark Trigger) cases from docs/DARK_TRIGGER.md §8a, run against the real schedule.ts and core.ts
// through the simulated world in tools/fixtures/darkTrigger.mjs. Run: npm test
// Every case runs 20 seeds unless noted; remote_random runs 500 seeds per press model and is the only authority for
// the false-reaction rate (quote it only together with its press models).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import * as Core from '../src/lib/darkTrigger/core.ts';
import * as Sch from '../src/lib/darkTrigger/schedule.ts';
import * as F from './fixtures/darkTrigger.mjs';

const DT = Core.DT;
const SEEDS = 20;
const CAM = { x: 0.7, y: 0.6 };
const REMOTE = { x: 0.2, y: 0.3 };
const OFF_AT = 6000; // the user reaches the switch 6 s after Start
/** every run from every case, for the action-order and copy checks at the end */
const ALL = [];
const runs = (make, n = SEEDS) => { const b = F.batch(n, make); ALL.push(...b); return b; };
const bands = (b) => b.map((r) => r.verdict.band);
const count = (b, band) => b.filter((r) => r.verdict.band === band).length;
const near = (site, p, r = 0.03) => site && Math.hypot(site.x - p.x, site.y - p.y) < r;
const phaseIn = (w, name) => w.phase === name && !w.run.pendingStim;

test('camera_ldr_2s: reacted, delays 2.0 s, two echoes, L followed', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera({ ...CAM, night: 2000, day: 1500 })] }))) {
    const v = r.verdict;
    assert.equal(v.band, 'reacted', `seed ${r.seed}: ${v.band}/${v.reason}`);
    assert.equal(v.echoes, 2);
    assert.equal(v.transitions.find((t) => t.name === 'L').result, 'followed');
    assert.equal(v.delaysMs.length, 3);
    for (const d of v.delaysMs) assert.ok(Math.abs(d - 2000) <= 150, `seed ${r.seed}: delay ${d}`);
    assert.ok(v.facts.some((f) => f.v === '2.0 s'), JSON.stringify(v.facts));
    assert.ok(near(v.site, CAM));
    assert.match(v.body, /came on 2\.0 s after the room went dark/);
  }
});

test('camera_day_6s: a day delay under S_BASE still reacts', () => {
  const b = runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera({ ...CAM, night: 2000, day: 6000 })] }));
  assert.deepEqual(bands(b), Array(SEEDS).fill('reacted'));
});

test('camera_day_10s: day switch slower than our light is steady (documented failure), never reacted', () => {
  const b = runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera({ ...CAM, night: 2000, day: 10_000 })] }));
  assert.deepEqual(bands(b), Array(SEEDS).fill('steady'));
});

test('camera_night_14s: night delay past the longest window is none (documented failure), never reacted', () => {
  const b = runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera({ ...CAM, night: 14_000, day: 1500 })] }));
  assert.deepEqual(bands(b), Array(SEEDS).fill('none'));
});

test('remote_held: steady, never reacted or possible', () => {
  const b = runs(() => ({ roomOffAt: OFF_AT, sources: [F.remoteHeld(REMOTE)] }));
  assert.deepEqual(bands(b), Array(SEEDS).fill('steady'));
  for (const r of b) assert.ok(r.verdict.contradicted >= 1);
});

test('remote_hand_timed: a hand counting to 2 reacts by design (>= 95% of seeds)', () => {
  const b = runs(() => ({ roomOffAt: OFF_AT, sources: [F.remoteHandTimed({ ...REMOTE, lo: 1600, hi: 2400 })] }));
  assert.ok(count(b, 'reacted') >= 0.95 * SEEDS, bands(b).join(','));
});

test('remote_hand_sloppy: reacted only when the 3 hand delays agree within tolerance, else possible', () => {
  let reacted = 0, possible = 0;
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.remoteHandTimed({ ...REMOTE, lo: 800, hi: 3000 })] }), 40)) {
    const d = r.sources[0].delays.slice(0, 3);
    assert.equal(d.length, 3, `seed ${r.seed}: the hand pressed ${d.length} times`);
    const tol = Math.max(DT.DELAY_TOL_ABS, DT.DELAY_TOL_REL * Core.median(d));
    const spread = Math.max(...d) - Math.min(...d);
    const v = r.verdict;
    // frames are 33 ms apart: only seeds within 70 ms of the tolerance edge may land either way
    if (v.band === 'reacted') { reacted++; assert.ok(spread <= tol + 70, `seed ${r.seed}: reacted with spread ${spread}`); }
    else {
      possible++;
      assert.equal(v.band, 'possible', `seed ${r.seed}: ${v.band}/${v.reason}, delays ${d.map(Math.round)}`);
      assert.ok(spread >= tol - 70, `seed ${r.seed}: not reacted with spread ${spread} <= ${tol}`);
    }
  }
  assert.ok(reacted > 0 && possible > 0, `both outcomes appear (reacted ${reacted}, possible ${possible})`);
});

test('remote_random (Monte-Carlo, 500 seeds per press model): reacted <= 1%, possible <= 10%', () => {
  const models = [{ rate: 0.3, holdMax: 3 }, { rate: 0.15, holdMax: 4 }, { rate: 0.15, holdMax: 6 }, { rate: 0.5, holdMax: 2 }];
  const N = 500;
  for (const m of models) {
    const c = { reacted: 0, possible: 0, steady: 0, inconclusive: 0, none: 0 };
    for (let s = 1; s <= N; s++) {
      const r = F.simulate({ seed: s, roomOffAt: OFF_AT, sources: [F.remoteRandom({ x: 0.5, y: 0.5, ...m, seed: s })] });
      c[r.verdict.band]++;
      if (s <= 5) ALL.push({ seed: s, ...r });
    }
    const pct = (k) => `${((100 * c[k]) / N).toFixed(1)}%`;
    console.log(`remote_random rate ${m.rate}/s hold 0.3-${m.holdMax} s, ${N} runs: reacted ${pct('reacted')} possible ${pct('possible')} steady ${pct('steady')} inconclusive ${pct('inconclusive')} none ${pct('none')}`);
    assert.ok(c.reacted <= 0.01 * N, `rate ${m.rate} hold ${m.holdMax}: reacted ${c.reacted}/${N}`);
    assert.ok(c.possible <= 0.1 * N, `rate ${m.rate} hold ${m.holdMax}: possible ${c.possible}/${N}`);
  }
});

test('steady_plus_slow_camera: a steady glow never ends a dark window early, so a 6 s camera still reacts', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.remoteHeld(REMOTE), F.nightCamera({ ...CAM, night: 6000, day: 1500 })] }))) {
    assert.equal(r.verdict.band, 'reacted', `seed ${r.seed}: ${r.verdict.band}/${r.verdict.reason}`);
    assert.ok(near(r.verdict.site, CAM));
  }
});

test('seen_once_then_gone: inconclusive/mixed, never none (per review 4)', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.glowOnce({ ...CAM, afterMs: 1000, durMs: 3000 })] }))) {
    assert.equal(r.verdict.band, 'inconclusive');
    assert.equal(r.verdict.reason, 'mixed');
  }
});

test('blinker_1hz: never reacted; inconclusive or steady', () => {
  for (const r of runs((s) => ({ roomOffAt: OFF_AT, sources: [F.blinker({ ...CAM, periodMs: 1000, phase: s * 37 })] }))) {
    assert.ok(['inconclusive', 'steady'].includes(r.verdict.band), `seed ${r.seed}: ${r.verdict.band}`);
  }
});

test('pulsed_remote_30pct: held but seen on 30% of frames stays steady (HOLD_MS, no false cameOn)', () => {
  const b = runs(() => ({ roomOffAt: OFF_AT, sources: [F.remoteHeld({ ...REMOTE, pDet: 0.3 })] }));
  assert.deepEqual(bands(b), Array(SEEDS).fill('steady'));
  for (const r of b) assert.ok(r.verdict.site.wins.every((w) => !w || w.state !== 'cameOn'));
});

test('nothing: none, and the copy never says "no camera"', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [] }))) {
    assert.equal(r.verdict.band, 'none');
    assert.equal(r.verdict.site, null);
    assert.doesNotMatch(`${r.verdict.title} ${r.verdict.body}`, /no (hidden )?cameras?\b/i);
  }
});

test('glints_under_torch: strong glints only while our light is on never become sites', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [], glints: true }))) assert.equal(r.verdict.band, 'none');
});

test('lights_back_on: room lit 3 s into D2 is inconclusive/not_dark', () => {
  const relight = (w) => phaseIn(w, 'D2') && w.t >= w.phaseAt + 3000;
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera(CAM)], relight }))) {
    assert.equal(r.verdict.band, 'inconclusive');
    assert.equal(r.verdict.reason, 'not_dark');
  }
});

test('phone_moved: gyro 0.6 rad/s in D2 is inconclusive/moved', () => {
  const gyro = (w) => (phaseIn(w, 'D2') ? 0.6 : 0.02);
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera(CAM)], gyro }))) {
    assert.equal(r.verdict.band, 'inconclusive');
    assert.equal(r.verdict.reason, 'moved');
  }
});

test('weak_light: our light raises the mean by 5 -> steady, weakLight, "(weak)" fact', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.remoteHeld(REMOTE)], meanStim: 12 + 5 }))) {
    const v = r.verdict;
    assert.equal(v.band, 'steady');
    assert.equal(v.weakLight, true);
    assert.ok(v.facts.some((f) => f.k === 'OUR LIGHT ON THE SCENE' && f.v.endsWith(' (weak)')), JSON.stringify(v.facts));
  }
});

test('two_sources: the camera reacts at (0.7, 0.6) and the steady remote is "also seen"', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.remoteHeld(REMOTE), F.nightCamera({ ...CAM, night: 2000 })] }))) {
    const v = r.verdict;
    assert.equal(v.band, 'reacted', `seed ${r.seed}`);
    assert.ok(near(v.site, CAM));
    assert.equal(v.otherSteady, 1);
    assert.ok(v.facts.some((f) => f.k === 'ALSO SEEN' && f.v === '1 steady glow'));
  }
});

test('already_dark: skips waitDark, L is n/a, a camera is capped at possible (per review 1)', () => {
  for (const r of runs(() => ({ roomOffAt: 'dark', sources: [F.nightCamera({ ...CAM, night: 2000 })] }))) {
    assert.ok(!r.phases.some((p) => p.p === 'waitDark'), r.phases.map((p) => p.p).join(','));
    assert.equal(r.trace.events.find((e) => e.kind === 'baseline').alreadyDark, true);
    assert.ok(!r.trace.events.some((e) => e.kind === 'lightsOff'));
    assert.equal(r.verdict.transitions.find((t) => t.name === 'L').result, 'n/a');
    assert.equal(r.verdict.band, 'possible', `seed ${r.seed}: ${r.verdict.band}/${r.verdict.reason}`);
    assert.ok(r.verdict.facts.some((f) => f.k === 'LIGHTS OFF → IR ON' && f.v === 'already dark'));
  }
});

test('exposure_moved: ex = 1 on 40% of D2 makes D2 invalid -> inconclusive, never reacted (per review 8)', () => {
  const ex = (w) => (phaseIn(w, 'D2') && w.rnd() < 0.4 ? 1 : 0);
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera(CAM)], ex }))) {
    assert.equal(r.verdict.band, 'inconclusive');
    assert.equal(Core.darkWindows(r.trace)[1].valid, false);
    // the gyro was still: the copy must not say the phone moved
    assert.notEqual(r.verdict.reason, 'moved');
    assert.equal(r.verdict.reason, 'stopped');
    assert.ok(Core.windowLog(r.trace, Core.darkWindows(r.trace))[1].exFrac > 0.3);
  }
});

test('lights_off_during_arming: the room goes dark before ready -> already dark, real D1, the camera still echoes', () => {
  const b = runs(() => ({ roomOffAt: 1000, sources: [F.nightCamera({ ...CAM, night: 2000, day: 1500 })] }));
  for (const r of b) {
    assert.equal(r.trace.events.find((e) => e.kind === 'baseline').alreadyDark, true);
    assert.ok(r.phases.some((p) => p.p === 'D1'), r.phases.map((p) => p.p).join(','));
    assert.equal(r.verdict.transitions.find((t) => t.name === 'L').result, 'n/a');
    assert.notEqual(r.verdict.reason, 'mixed', `seed ${r.seed}: ${r.verdict.band}/${r.verdict.reason}`);
  }
  assert.ok(count(b, 'possible') >= 18, bands(b).join(','));
});

test('lights_off_during_baseline: a drop inside the baseline is the lights-off -> reacted, L followed', () => {
  const b = runs(() => ({ roomOffAt: 2000, sources: [F.nightCamera({ ...CAM, night: 2000, day: 1500 })] }));
  for (const r of b) {
    const base = r.trace.events.find((e) => e.kind === 'baseline');
    assert.equal(base.alreadyDark, false);
    assert.ok(base.meanOn > 100, `meanOn ${base.meanOn} is the lit part`);
    const lo = r.trace.events.find((e) => e.kind === 'lightsOff');
    assert.ok(lo && Math.abs(lo.t - (F.T0 + 2000)) <= 70, `lightsOff ${lo && lo.t - F.T0}`);
    assert.ok(!r.phases.some((p) => p.p === 'waitDark'));
  }
  assert.ok(count(b, 'reacted') >= 18, bands(b).join(','));
});

test('ae_lock_already_dark: AE metered the dark room up; judged at the reference exposure -> already dark', () => {
  // the locked 33 ms at ISO 3200 shows the dark room at ~110; at 20 ms ISO 800 that is ~17
  for (const r of runs(() => ({
    roomOffAt: 'dark', exposure: 'ae-lock', readyExposureNs: 33_000_000, readyIso: 3200, meanDark: 110, meanStim: 230,
    sources: [F.nightCamera({ ...CAM, night: 2000 })],
  }))) {
    const base = r.trace.events.find((e) => e.kind === 'baseline');
    assert.equal(base.alreadyDark, true, JSON.stringify(base));
    assert.ok(base.meanRef < DT.DARK_ABS);
    assert.ok(!r.phases.some((p) => p.p === 'waitDark'));
    assert.notEqual(r.verdict.reason, 'no_dark');
    assert.notEqual(r.verdict.reason, 'not_dark', `seed ${r.seed}: ${r.verdict.band}/${r.verdict.reason}`);
    assert.equal(r.verdict.band, 'possible', `seed ${r.seed}: ${r.verdict.band}/${r.verdict.reason}`);
  }
  // the room lit again at that gain clips the picture: still not_dark
  const relight = (w) => phaseIn(w, 'D2') && w.t >= w.phaseAt + 3000;
  for (const r of runs(() => ({
    roomOffAt: 'dark', exposure: 'ae-lock', meanDark: 110, meanStim: 230, meanLit: 250, relight,
    sources: [F.nightCamera({ ...CAM, night: 2000 })],
  }))) assert.equal(r.verdict.reason, 'not_dark', `seed ${r.seed}: ${r.verdict.band}/${r.verdict.reason}`);
});

test('d1_moved: gyro during D1 only names the move, not "mixed" (band unchanged)', () => {
  const gyro = (w) => (phaseIn(w, 'D1') ? 0.6 : 0.02);
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera({ ...CAM, night: 2000, day: 1500 })], gyro }))) {
    assert.equal(Core.darkWindows(r.trace)[0].why, 'moved');
    assert.notEqual(r.verdict.band, 'reacted');
    if (r.verdict.band === 'inconclusive') assert.equal(r.verdict.reason, 'moved', `seed ${r.seed}`);
  }
});

test('d1_exposure_moved: ex = 1 on 40% of D1 -> reason stopped, never moved or mixed', () => {
  const ex = (w) => (phaseIn(w, 'D1') && w.rnd() < 0.4 ? 1 : 0);
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera({ ...CAM, night: 2000, day: 1500 })], ex }))) {
    if (r.verdict.band === 'inconclusive') assert.equal(r.verdict.reason, 'stopped', `seed ${r.seed}`);
    assert.notEqual(r.verdict.band, 'reacted');
  }
});

test('no_dark_timeout: the room never goes dark -> no_dark at 20 s, no stim on ever', () => {
  for (const r of runs(() => ({ roomOffAt: null, sources: [F.nightCamera(CAM)] }))) {
    const wait = r.phases.find((p) => p.p === 'waitDark');
    const end = r.trace.events.find((e) => e.kind === 'end');
    assert.equal(end.reason, 'no_dark');
    assert.ok(Math.abs(end.t - wait.t - DT.WAIT_DARK_TIMEOUT_MS) <= 100, `${end.t - wait.t}`);
    assert.ok(!r.actions.some((a) => a.a === 'stim' && a.on));
    assert.equal(r.verdict.band, 'inconclusive');
    assert.equal(r.verdict.reason, 'no_dark');
    assert.ok(r.actions.some((a) => a.a === 'say' && a.text === 'Turn the room lights off now.'));
  }
});

test('stopped_after_S1: abort(blur) in D2 -> inconclusive/stopped; the last actions are stim off then finish', () => {
  const abort = (w) => (phaseIn(w, 'D2') && w.t >= w.phaseAt + 1000 ? 'blur' : null);
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera(CAM)], abort }))) {
    assert.equal(r.verdict.band, 'inconclusive');
    assert.equal(r.verdict.reason, 'stopped');
    const last = r.actions.slice(-2);
    assert.deepEqual(last.map((a) => [a.a, a.on ?? a.reason]), [['stim', false], ['finish', 'blur']]);
  }
});

test('schedule_bounds: S lasts S_BASE + jitter from its ack, D windows in bounds, seeded jitter', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [F.nightCamera({ ...CAM, night: 4000 })] }))) {
    const ev = r.trace.events;
    const stim = (k, on) => ev.find((e) => e.kind === 'stim' && e.k === k && e.on === on);
    const ask = (k, on) => r.asks.find((a) => a.k === k && a.on === on);
    for (const k of [1, 2]) {
      const j = r.run.jitter[k - 1];
      assert.ok(j >= 0 && j <= DT.S_JITTER);
      const dur = ask(k, false).t - stim(k, true).t;
      assert.ok(dur >= DT.S_BASE + j && dur <= DT.S_BASE + j + 101, `S${k} ${dur}`);
      assert.ok(dur >= 7000 && dur <= 8601, `S${k} ${dur}`);
    }
    const lo = ev.find((e) => e.kind === 'lightsOff').t;
    const end = ev.find((e) => e.kind === 'end').t;
    const d1 = ask(1, true).t - lo, d2 = ask(2, true).t - stim(1, false).t, d3 = end - stim(2, false).t;
    assert.ok(d1 >= DT.D1_MIN && d1 <= DT.D1_MAX + 101, `D1 ${d1}`);
    assert.ok(d2 >= DT.D_MIN && d2 <= DT.D_MAX + 101, `D2 ${d2}`);
    assert.ok(d3 >= DT.D_MIN && d3 <= DT.D_MAX + 101, `D3 ${d3}`);
  }
  const a = Sch.startRun({ mode: 'torch', exposure: 'manual', perFrame: true, seed: 12345, now: 0 });
  const b = Sch.startRun({ mode: 'torch', exposure: 'manual', perFrame: true, seed: 12345, now: 99 });
  const c = Sch.startRun({ mode: 'torch', exposure: 'manual', perFrame: true, seed: 54321, now: 0 });
  assert.deepEqual(a.jitter, b.jitter);
  assert.notDeepEqual(a.jitter, c.jitter);
});

test('screen mode: 20-50 ms acks, screen guards, a 2 s camera reacts', () => {
  for (const r of runs(() => ({ mode: 'screen', roomOffAt: OFF_AT, sources: [F.nightCamera(CAM)] }))) {
    assert.equal(r.verdict.band, 'reacted', `seed ${r.seed}`);
    assert.ok(r.trace.events.filter((e) => e.kind === 'stim').every((e) => e.source === 'screen'));
    const w = Core.darkWindows(r.trace);
    assert.equal(w[1].t0 - w[1].change, DT.GUARD_SCREEN_AFTER);
  }
});

test('lights_off_timing: camera drop at t0 with the light sensor 800 ms late -> lightsOff within 70 ms, camera', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, sources: [], alsLagMs: 800 }))) {
    const lo = r.trace.events.find((e) => e.kind === 'lightsOff');
    assert.equal(lo.source, 'camera');
    assert.ok(lo.t - r.roomOffT >= 0 && lo.t - r.roomOffT <= 70, `${lo.t - r.roomOffT}`);
    assert.ok(r.trace.lux.length > 0);
  }
});

test('ready_timeout: no ready event -> finish(error) at 4 s, no stim on ever (per review 12)', () => {
  for (const r of runs(() => ({ roomOffAt: OFF_AT, noReady: true }), 5)) {
    const end = r.trace.events.find((e) => e.kind === 'end');
    assert.equal(end.reason, 'error');
    assert.ok(Math.abs(end.t - F.T0 - DT.READY_TIMEOUT_MS) <= 100, `${end.t - F.T0}`);
    assert.ok(!r.actions.some((a) => a.a === 'stim' && a.on));
  }
});

test('abort_after_done: abort(blur) after done gives no actions and leaves the verdict alone', () => {
  const r = F.simulate({ seed: 3, roomOffAt: OFF_AT, sources: [F.nightCamera(CAM)] });
  assert.equal(r.run.phase, 'done');
  const before = JSON.stringify(r.trace);
  const out = Sch.abort(r.run, 'blur', r.run.phaseAt + 5000);
  assert.deepEqual(out.actions, []);
  assert.equal(JSON.stringify(out.r.trace), before);
  assert.deepEqual(Core.analyze(out.r.trace), r.verdict);
  assert.deepEqual(Sch.step(r.run, { now: r.run.phaseAt + 6000, stopped: { reason: 'closed' } }).actions, []);
});

test('native stopped mid-run ends the run with our light off', () => {
  const r = Sch.startRun({ mode: 'torch', exposure: 'manual', perFrame: true, seed: 1, now: 0 });
  const out = Sch.step(r, { now: 500, stopped: { reason: 'error', message: 'Camera not ready' } });
  assert.deepEqual(out.actions, [{ a: 'stim', k: 1, on: false }, { a: 'finish', reason: 'error' }]);
  assert.equal(r.phase, 'stopped');
});

test('every exit path: the last two actions of every run are stim off, then finish', () => {
  assert.ok(ALL.length > 300);
  for (const r of ALL) {
    const fin = r.actions.findIndex((a) => a.a === 'finish');
    assert.ok(fin > 0, `seed ${r.seed}: no finish`);
    assert.equal(fin, r.actions.length - 1, 'finish is last');
    assert.deepEqual([r.actions[fin - 1].a, r.actions[fin - 1].on], ['stim', false]);
  }
});

const BAD = /\bsafe\b|no (hidden )?cameras?|definitely|certain|proof(?! )|confirmed|recording|went off when/i;

test('copy_honesty: no unsafe words in any title, body or fact; numbers in the body come from the verdict', () => {
  const vs = ALL.map((r) => r.verdict);
  // every band and reason, with and without measured delays
  for (const band of ['reacted', 'possible', 'steady', 'none']) vs.push({ ...vs[0], band, title: Core.TITLES[band], tag: Core.TAGS[band], body: Core.bodyFor(band, null, [2100, 1900, 2300]), delaysMs: [2100, 1900, 2300], facts: [] });
  for (const reason of Object.keys(Core.REASONS)) vs.push({ ...vs[0], band: 'inconclusive', title: Core.TITLES.inconclusive, tag: Core.TAGS.inconclusive, body: Core.bodyFor('inconclusive', reason, []), delaysMs: [], facts: [] });
  const seenBands = new Set(vs.map((v) => v.band));
  for (const b of ['reacted', 'possible', 'steady', 'none', 'inconclusive']) assert.ok(seenBands.has(b), b);
  for (const v of vs) {
    for (const s of [v.title, v.body, ...v.facts.flatMap((f) => [f.k, f.v])]) assert.doesNotMatch(s, BAD, s);
    assert.equal(v.caption ?? Core.CAPTION, Core.CAPTION);
    // fixed copy numbers: our 2 flashes, the 20 s wait for dark (WAIT_DARK_TIMEOUT_MS)
    const body = v.body.replace('our 2 flashes', '').replace('20 seconds', '');
    const allowed = new Set(v.delaysMs.map(Core.sec));
    for (const n of body.match(/\d+(\.\d+)?/g) ?? []) assert.ok(allowed.has(n), `"${n}" in "${v.body}"`);
    assert.equal(v.tag, Core.TAGS[v.band]);
  }
  assert.match(Core.CAPTION, /not proof/);
});

test('replay_real (P1): device traces with an "expect" field replay to that band', (t) => {
  const dir = new URL('./fixtures/dark/', import.meta.url);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  const traces = files.map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8'))).filter((j) => j.expect);
  if (!traces.length) { t.skip('no device traces yet'); return; }
  for (const j of traces) assert.equal(Core.analyze(j).band, j.expect);
});
