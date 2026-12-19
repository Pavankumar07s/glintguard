// Lights-off test ("Dark Trigger") decision core (docs/DARK_TRIGGER.md §5, §6.2, §6.3; review corrections win).
// Pure: no React Native, only `import type`, so Node 24 runs it directly through type stripping
// (tools/dark-trigger.test.mjs). Every measured time is a native timestamp in ms on the elapsedRealtime clock.
import type { DarkDet, DarkLux, DarkSample } from '@glint';

/** Every §6.3 constant, exported so the verdict log can carry them. */
export const DT = {
  EXPOSURE_NS: 20_000_000,
  ISO: 800,
  // §4.5 guards around a light change: samples inside are never judged
  GUARD_TORCH_BEFORE: 40,
  GUARD_TORCH_AFTER: 150,
  GUARD_TORCH_SLOW_BEFORE: 70,
  GUARD_TORCH_SLOW_AFTER: 300,
  GUARD_SCREEN_BEFORE: 50,
  GUARD_SCREEN_AFTER: 200,
  GUARD_LIGHTS_AFTER: 250,
  DARK_ABS: 35,
  DARK_REL: 0.4,
  DARK_CEIL: 60,
  DARK_CONFIRM_MS: 200,
  LIT_ABS: 60,
  LIT_REL: 0.6,
  LIT_MS: 500,
  // P1, log only (the light sensor never decides lights-off)
  LUX_DARK_ABS: 3,
  LUX_DARK_REL: 0.25,
  LUX_DARK_CEIL: 10,
  LUX_DARK_MS: 400,
  WAIT_DARK_TIMEOUT_MS: 20_000,
  BASELINE_MS: 1000,
  AF_LOCK_TIMEOUT_MS: 1500,
  READY_TIMEOUT_MS: 4000,
  AE_CONVERGE_TIMEOUT_MS: 1500,
  /** not in §6.3: a light change whose native ack never arrives stops the run instead of hanging it */
  ACK_TIMEOUT_MS: 2000,
  D1_MIN: 3000,
  D1_MAX: 12_000,
  S_BASE: 7000,
  S_JITTER: 1500,
  D_MIN: 4000,
  D_HOLD_ON: 2500,
  D_IDLE: 6000,
  D_MAX: 12_000,
  SITE_R: 0.08,
  MIN_SITE_HITS: 6,
  MAX_SITES: 6,
  HOLD_MS: 400,
  /** weak dets count only this long after a strong one at the same site (IrDetector's hysteresis idea) */
  WEAK_HYST_MS: 1000,
  CONFIRM_MS: 600,
  CONFIRM_FRAC: 0.7,
  START_MS: 300,
  MIN_GAP_MS: 500,
  AFTER_FRAC: 0.75,
  BEFORE_FRAC: 0.1,
  END_ON_MS: 1000,
  END_ON_FRAC: 0.7,
  DELAY_TOL_ABS: 1000,
  DELAY_TOL_REL: 0.25,
  MOVE_RAD_S: 0.35,
  MOVE_FRAC: 0.3,
  VALID_DARK_FRAC: 0.7,
  MIN_WIN_MS: 1500,
  STIM_RISE_MIN: 12,
  /** not in §6.3: ae-lock locked in an already-dark room (judged at the reference exposure): a dark window counts as
   *  lit once the picture is this many times the baseline (room light at that gain clips toward 255) */
  LIT_AE_REL: 2,
} as const;
export type Params = { [K in keyof typeof DT]: number };

export type TraceEvent =
  | { kind: 'baseline'; t: number; meanOn: number; luxOn: number | null; alreadyDark: boolean; meanRef?: number }
  | { kind: 'lightsOff'; t: number; source: 'camera' | 'als' }
  | { kind: 'stim'; k: 1 | 2; on: boolean; t: number; source: 'torch' | 'screen'; perFrame: boolean }
  | { kind: 'end'; t: number; reason: EndReason };
export type EndReason = 'done' | 'user' | 'no_dark' | 'error' | 'blur' | 'background';
export type Trace = {
  version: 1; mode: 'torch' | 'screen'; exposure: 'manual' | 'ae-lock';
  samples: DarkSample[]; lux: DarkLux[]; events: TraceEvent[];
};
export type WindowState = 'startOn' | 'cameOn' | 'off' | 'unsteady';
export type DarkWin = {
  name: 'D1' | 'D2' | 'D3'; change: number; t0: number; t1: number; valid: boolean; why: 'lit' | 'moved' | 'short' | null;
};
export type SiteWin = { state: WindowState; onsetMs: number | null; endOn: boolean; frac: number };
export type Site = { id: number; x: number; y: number; hits: number; wins: (SiteWin | null)[] };
export type Transition = { name: 'L' | 'S1' | 'R1' | 'S2' | 'R2'; result: 'followed' | 'contradicted' | 'n/a'; delayMs: number | null };
export type Band = 'reacted' | 'possible' | 'steady' | 'none' | 'inconclusive';
export type Reason = 'not_dark' | 'moved' | 'stopped' | 'mixed' | 'no_dark';
export type Verdict = {
  band: Band; reason: Reason | null;
  site: Site | null; otherSteady: number; transitions: Transition[];
  /** per review 1: independent observations. echoes = k with D_k.endOn && D_{k+1}.cameOn (0..2) */
  echoes: number; lightsOffSeen: boolean; contradicted: number;
  delaysMs: number[]; delaySpreadMs: number | null; stimRise: (number | null)[]; weakLight: boolean;
  /** [dark, lit] median scene brightness per light (the "9 → 142" fact); not in §5, added for the fact text */
  stimLevels: ([number, number] | null)[];
  title: string; body: string; tag: string; facts: { k: string; v: string }[]; caption: string;
};

// ---- copy (§3; exact strings) ----

export const CAPTION =
  'A reaction is a strong sign, not proof: photocell night lights react the same way. No reaction does not mean there is no camera.';
export const TAGS: Record<Band, string> = {
  reacted: 'REACTED', possible: 'MAY HAVE REACTED', steady: 'STEADY INFRARED', none: 'NO INFRARED', inconclusive: "CAN'T TELL",
};
export const TITLES: Record<Band, string> = {
  reacted: 'It reacted to our light',
  possible: 'It may have reacted',
  steady: 'Infrared stayed on',
  none: 'No infrared light seen',
  inconclusive: "Can't tell",
};
export const REASONS: Record<Reason, string> = {
  not_dark: 'The room was not dark enough. Close the curtains or try at night.',
  moved: 'The phone moved during the test. Rest it on something and run it again.',
  stopped: 'The test stopped early.',
  mixed: 'Infrared changed, but not in step with our light.',
  no_dark: "We didn't see the room go dark. Turn the lights off within 20 seconds of tapping Start.",
};
const BODIES: Record<Exclude<Band, 'reacted' | 'inconclusive'>, string> = {
  possible: 'Infrared came back after our light only once, or with different timings, which can happen by chance. Run the test again with the lights on at the start.',
  steady: 'It was already on when our light went off. Remote controls, infrared lamps and some cameras do this. A camera may also have missed our light: move closer and run it again.',
  none: "Nothing glowed that this phone's camera can see while it was dark. Many cameras have no infrared light, use one this phone can't see, or keep it off, so check this spot in other ways too.",
};
/** seconds to 0.1 s, from a measured ms value only */
export const sec = (ms: number) => (ms / 1000).toFixed(1);
export function bodyFor(band: Band, reason: Reason | null, delaysMs: number[]): string {
  if (band === 'reacted') {
    const [dL, d1, d2] = delaysMs.map(sec);
    return `Its infrared came on ${dL} s after the room went dark. After each of our 2 flashes it was off, then came back after ${d1} s and ${d2} s. Many night-vision cameras do this. Look closely at what is at the ring.`;
  }
  if (band === 'inconclusive') return REASONS[reason ?? 'mixed'];
  return BODIES[band];
}

// ---- small helpers ----

const P0 = DT as Params;
export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
export const darkThr = (meanOn: number, p: Params = P0) => Math.min(p.DARK_CEIL, Math.max(p.DARK_ABS, p.DARK_REL * meanOn));
const litThr = (meanOn: number, p: Params) => Math.max(p.LIT_ABS, p.LIT_REL * meanOn);
const near = (d: DarkDet, x: number, y: number, r: number) => (d[0] - x) ** 2 + (d[1] - y) ** 2 <= r * r;
/** samples in [t0, t1] that can be judged (ex = 1: the exposure moved, treated like a guard sample, per review 8) */
const judged = (s: DarkSample[], t0: number, t1: number) => s.filter((x) => x.t >= t0 && x.t <= t1 && x.ex === 0);
export function guardsFor(e: TraceEvent | undefined, p: Params = P0): { before: number; after: number } {
  if (!e || e.kind !== 'stim') return { before: 0, after: p.GUARD_LIGHTS_AFTER };
  if (e.source === 'screen') return { before: p.GUARD_SCREEN_BEFORE, after: p.GUARD_SCREEN_AFTER };
  return e.perFrame
    ? { before: p.GUARD_TORCH_BEFORE, after: p.GUARD_TORCH_AFTER }
    : { before: p.GUARD_TORCH_SLOW_BEFORE, after: p.GUARD_TORCH_SLOW_AFTER };
}

/**
 * Per-sample presence of a site: `seen` = a det within SITE_R (weak dets only shortly after a strong one), `present` =
 * seen within the last HOLD_MS. Computed from these samples only, so nothing carries over from a light-on window.
 */
export function presence(s: DarkSample[], x: number, y: number, p: Params = P0): { seen: boolean[]; present: boolean[] } {
  const seen: boolean[] = [], present: boolean[] = [];
  let lastStrong = -Infinity, lastSeen = -Infinity;
  for (const smp of s) {
    let strong = false, weak = false;
    for (const d of smp.d) {
      if (!near(d, x, y, p.SITE_R)) continue;
      if (d[3]) strong = true; else weak = true;
    }
    if (strong) lastStrong = smp.t;
    const sn = strong || (weak && smp.t - lastStrong <= p.WEAK_HYST_MS);
    if (sn) lastSeen = smp.t;
    seen.push(sn);
    present.push(smp.t - lastSeen <= p.HOLD_MS);
  }
  return { seen, present };
}

/** Greedy clustering of strong dets by strength, descending: join the nearest running centroid within SITE_R. */
function cluster(s: DarkSample[], p: Params): { x: number; y: number; hits: number; first: number }[] {
  const dets: { x: number; y: number; st: number; t: number }[] = [];
  for (const smp of s) for (const d of smp.d) if (d[3]) dets.push({ x: d[0], y: d[1], st: d[2], t: smp.t });
  dets.sort((a, b) => b.st - a.st || a.t - b.t);
  const out: { x: number; y: number; hits: number; first: number }[] = [];
  for (const d of dets) {
    let best = -1, bd = p.SITE_R * p.SITE_R;
    for (let i = 0; i < out.length; i++) {
      const dd = (out[i].x - d.x) ** 2 + (out[i].y - d.y) ** 2;
      if (dd <= bd) { bd = dd; best = i; }
    }
    if (best >= 0) {
      const c = out[best];
      c.x += (d.x - c.x) / (c.hits + 1);
      c.y += (d.y - c.y) / (c.hits + 1);
      c.hits++;
      c.first = Math.min(c.first, d.t);
    } else if (out.length < p.MAX_SITES) out.push({ x: d.x, y: d.y, hits: 1, first: d.t });
  }
  return out;
}

const stimEvents = (tr: Trace) => tr.events.filter((e): e is Extract<TraceEvent, { kind: 'stim' }> => e.kind === 'stim');
const findEvent = <K extends TraceEvent['kind']>(tr: Trace, kind: K) =>
  tr.events.find((e): e is Extract<TraceEvent, { kind: K }> => e.kind === kind);

// ---- 1. dark windows ----

/**
 * D1 = [lightsOff, S1 on), D2 = [S1 off, S2 on), D3 = [S2 off, end), each shrunk by the guards of its two changes.
 * Already dark at Start: D1 is the baseline second before S1 (only its end is used, for the first echo).
 * A window the run never reached comes back invalid ('short') with t0 = t1.
 */
export function darkWindows(tr: Trace, p: Params = P0): DarkWin[] {
  const base = findEvent(tr, 'baseline');
  const lo = findEvent(tr, 'lightsOff');
  const end = findEvent(tr, 'end');
  const st = stimEvents(tr);
  const on1 = st.find((e) => e.k === 1 && e.on), off1 = st.find((e) => e.k === 1 && !e.on);
  const on2 = st.find((e) => e.k === 2 && e.on), off2 = st.find((e) => e.k === 2 && !e.on);
  const lastT = tr.samples.length ? tr.samples[tr.samples.length - 1].t : 0;
  const endT = Math.min(end ? end.t : lastT, lastT);
  const meanOn = base?.meanOn ?? 0;
  let dThr = darkThr(meanOn, p), lThr = litThr(meanOn, p);
  // ae-lock metered an already-dark room up to a normal picture: judge darkness at the manual reference exposure
  // (meanRef), and a relit room by the picture jumping well above the baseline
  if (base?.alreadyDark && base.meanRef != null && base.meanRef < p.DARK_ABS && meanOn >= p.DARK_ABS && base.meanRef > 0) {
    const scale = base.meanRef / meanOn;
    dThr = darkThr(base.meanRef, p) / scale;
    lThr = Math.min(litThr(base.meanRef, p) / scale, p.LIT_AE_REL * meanOn);
  }

  const absent = (name: DarkWin['name']): DarkWin => ({ name, change: NaN, t0: NaN, t1: NaN, valid: false, why: 'short' });
  const mk = (name: DarkWin['name'], change: number, t0: number, t1: number, minMs: number): DarkWin => {
    const w: DarkWin = { name, change, t0, t1, valid: true, why: null };
    const all = tr.samples.filter((x) => x.t >= t0 && x.t <= t1);
    const s = all.filter((x) => x.ex === 0);
    // short: too little judged time, or too many samples with the exposure moved (per review 8)
    if (!s.length || s[s.length - 1].t - s[0].t < minMs || s.length < p.VALID_DARK_FRAC * all.length) {
      return { ...w, valid: false, why: 'short' };
    }
    let litRun = -1, lit = false;
    for (const x of s) {
      if (x.mean > lThr) {
        if (litRun < 0) litRun = x.t;
        if (x.t - litRun >= p.LIT_MS) lit = true;
      } else litRun = -1;
    }
    if (lit || s.filter((x) => x.mean < dThr).length < p.VALID_DARK_FRAC * s.length) return { ...w, valid: false, why: 'lit' };
    if (s.filter((x) => x.gyro > p.MOVE_RAD_S).length > p.MOVE_FRAC * s.length) return { ...w, valid: false, why: 'moved' };
    return w;
  };
  /** a window ends at the next change minus its guard, or at the end of the run */
  const until = (next: Extract<TraceEvent, { kind: 'stim' }> | undefined) => (next ? next.t - guardsFor(next, p).before : endT);

  let d1 = absent('D1');
  if (lo) d1 = mk('D1', lo.t, lo.t + p.GUARD_LIGHTS_AFTER, until(on1), p.MIN_WIN_MS);
  // already dark at Start: the baseline second before S1, no lights-off change; only its end is used (first echo)
  else if (base?.alreadyDark) d1 = mk('D1', base.t - p.BASELINE_MS, base.t - p.BASELINE_MS, until(on1), p.END_ON_MS);
  const d2 = off1 ? mk('D2', off1.t, off1.t + guardsFor(off1, p).after, until(on2), p.MIN_WIN_MS) : absent('D2');
  const d3 = off2 ? mk('D3', off2.t, off2.t + guardsFor(off2, p).after, endT, p.MIN_WIN_MS) : absent('D3');
  return [d1, d2, d3];
}

// ---- 2. sites ----

export function findSites(tr: Trace, wins: DarkWin[], p: Params = P0): Site[] {
  const pool: DarkSample[] = [];
  for (const w of wins) if (w.valid) pool.push(...judged(tr.samples, w.t0, w.t1));
  return cluster(pool, p)
    .filter((c) => c.hits >= p.MIN_SITE_HITS)
    .map((c, i) => {
      const site: Site = { id: i + 1, x: +c.x.toFixed(3), y: +c.y.toFixed(3), hits: c.hits, wins: [] };
      site.wins = wins.map((w) => (w.valid ? classifyWindow(tr, site, w, p) : null));
      return site;
    });
}

// ---- 3-4. presence and one window ----

export function classifyWindow(tr: Trace, site: Site, w: DarkWin, p: Params = P0): SiteWin {
  const s = judged(tr.samples, w.t0, w.t1);
  const { seen, present } = presence(s, site.x, site.y, p);
  const n = s.length;
  const frac = n ? present.filter(Boolean).length / n : 0;
  let onset = -1;
  for (let i = 0; i < n && onset < 0; i++) {
    if (!seen[i]) continue;
    let k = 0, on = 0;
    for (let j = i; j < n && s[j].t <= s[i].t + p.CONFIRM_MS; j++) { k++; if (present[j]) on++; }
    if (k >= 3 && on >= p.CONFIRM_FRAC * k) onset = i;
  }
  let ek = 0, eon = 0;
  for (let i = 0; i < n; i++) if (s[i].t >= w.t1 - p.END_ON_MS) { ek++; if (present[i]) eon++; }
  const endOn = ek > 0 && eon >= p.END_ON_FRAC * ek;
  const seenFrac = (a: number, b: number) => (b > a ? seen.slice(a, b).filter(Boolean).length / (b - a) : 0);
  if (onset < 0) {
    return { state: seenFrac(0, n) <= p.BEFORE_FRAC ? 'off' : 'unsteady', onsetMs: null, endOn, frac };
  }
  const ts = s[onset].t;
  const onsetMs = Math.round(ts - w.change);
  let state: WindowState = 'unsteady';
  if (ts - w.t0 <= p.START_MS) state = 'startOn';
  else {
    const after = present.slice(onset);
    const afterFrac = after.filter(Boolean).length / after.length;
    if (ts - w.t0 >= p.MIN_GAP_MS && afterFrac >= p.AFTER_FRAC && seenFrac(0, onset) <= p.BEFORE_FRAC) state = 'cameOn';
  }
  return { state, onsetMs, endOn, frac };
}

// ---- 5-7. transitions, delays, band ----

export function delaysConsistent(d: number[], p: Params = P0): { ok: boolean; spread: number | null } {
  if (d.length < 2) return { ok: false, spread: null }; // per review 1: fewer than 2 values is not consistent
  const spread = Math.max(...d) - Math.min(...d);
  return { ok: spread <= Math.max(p.DELAY_TOL_ABS, p.DELAY_TOL_REL * median(d)), spread };
}

type SiteScore = {
  site: Site; band: Exclude<Band, 'none'>; transitions: Transition[]; echoes: number; contradicted: number;
  delays: number[]; spread: number | null; lFollowed: boolean;
};

function scoreSite(site: Site, wins: DarkWin[], lightsOff: boolean, p: Params): SiteScore {
  const [w1, w2, w3] = site.wins;
  const tr: Transition[] = [];
  const lFollowed = lightsOff && !!w1 && w1.state === 'cameOn';
  tr.push({ name: 'L', result: lFollowed ? 'followed' : 'n/a', delayMs: lFollowed ? w1!.onsetMs : null });
  let echoes = 0;
  for (const k of [1, 2] as const) {
    const pre = k === 1 ? w1 : w2, post = k === 1 ? w2 : w3;
    let S: Transition['result'] = 'n/a', R: Transition['result'] = 'n/a', delay: number | null = null;
    if (pre && post && pre.endOn) {
      if (post.state === 'cameOn') { S = 'followed'; R = 'followed'; delay = post.onsetMs; echoes++; }
      else if (post.state === 'off') S = 'followed';
      else S = 'contradicted';
    }
    tr.push({ name: `S${k}`, result: S, delayMs: null });
    tr.push({ name: `R${k}`, result: R, delayMs: delay });
  }
  const contradicted = tr.filter((t) => t.result === 'contradicted').length;
  const delays = tr.filter((t) => (t.name === 'L' || t.name[0] === 'R') && t.result === 'followed').map((t) => t.delayMs!);
  const { ok, spread } = delaysConsistent(delays, p);
  let band: SiteScore['band'];
  if (echoes === 2 && lFollowed && delays.length === 3 && ok && contradicted === 0 && wins[1].valid && wins[2].valid) band = 'reacted';
  else if (contradicted === 0 && (echoes === 2 || (echoes === 1 && lFollowed && ok))) band = 'possible';
  else if (contradicted >= 1 && echoes === 0) band = 'steady';
  else band = 'inconclusive'; // per review 4: a site that was seen never falls through to `none`
  return { site, band, transitions: tr, echoes, contradicted, delays, spread, lFollowed };
}

const RANK: Record<Band, number> = { reacted: 4, possible: 3, steady: 2, inconclusive: 1, none: 0 };

/** stimRise_k = median(mean in S_k after its guard) - median(mean in the last 1000 ms of D_k) */
function stimLight(tr: Trace, wins: DarkWin[], p: Params): ([number, number] | null)[] {
  const st = stimEvents(tr);
  return ([1, 2] as const).map((k) => {
    const on = st.find((e) => e.k === k && e.on);
    const off = st.find((e) => e.k === k && !e.on);
    const w = wins[k - 1];
    if (!on || !off || !Number.isFinite(w.t1)) return null;
    const lit = judged(tr.samples, on.t + guardsFor(on, p).after, off.t - guardsFor(off, p).before).map((x) => x.mean);
    const dark = judged(tr.samples, w.t1 - 1000, w.t1).map((x) => x.mean);
    if (!lit.length || !dark.length) return null;
    return [Math.round(median(dark)), Math.round(median(lit))];
  });
}

export function analyze(tr: Trace, p: Params = P0): Verdict {
  const wins = darkWindows(tr, p);
  const end = findEvent(tr, 'end');
  const base = findEvent(tr, 'baseline');
  const lightsOffSeen = !!findEvent(tr, 'lightsOff');
  const sites = findSites(tr, wins, p);
  const scores = sites.map((s) => scoreSite(s, wins, lightsOffSeen, p));
  scores.sort((a, b) => RANK[b.band] - RANK[a.band] || b.site.hits - a.site.hits);
  const best = scores[0] ?? null;
  const levels = stimLight(tr, wins, p);
  const stimRise = levels.map((l) => (l ? l[1] - l[0] : null));
  const rises = stimRise.filter((r): r is number => r !== null);
  const weakLight = rises.length > 0 && rises.every((r) => r < p.STIM_RISE_MIN);

  let band: Band, reason: Reason | null = null;
  const bad = [wins[1], wins[2]].find((w) => !w.valid);
  if (!end || end.reason !== 'done') { band = 'inconclusive'; reason = end?.reason === 'no_dark' ? 'no_dark' : 'stopped'; }
  else if (bad) {
    band = 'inconclusive';
    reason = windowReason(bad.why);
  } else if (!best) band = 'none';
  else {
    band = best.band;
    reason = band === 'inconclusive' ? 'mixed' : null;
    // a bad D1 leaves L, S1 and R1 n/a, so a clean D2 -> D3 echo reads as "mixed": name what was measured instead
    if (reason === 'mixed' && !wins[0].valid) reason = windowReason(wins[0].why);
  }

  const otherSteady = scores.filter((s) => s !== best && s.band === 'steady').length;
  const transitions: Transition[] = best?.transitions ?? (['L', 'S1', 'R1', 'S2', 'R2'] as const).map((name) => ({ name, result: 'n/a' as const, delayMs: null }));
  const delaysMs = best?.delays ?? [];
  const v: Verdict = {
    band, reason, site: best?.site ?? null, otherSteady, transitions,
    echoes: best?.echoes ?? 0, lightsOffSeen, contradicted: best?.contradicted ?? 0,
    delaysMs, delaySpreadMs: best?.spread ?? null, stimRise, weakLight, stimLevels: levels,
    title: TITLES[band], body: bodyFor(band, reason, delaysMs), tag: TAGS[band], facts: [], caption: CAPTION,
  };
  v.facts = factsFor(v, wins, !!base?.alreadyDark, p);
  return v;
}

/**
 * The reason for an invalid dark window. 'short' in a finished run comes from the exposure moving (ex = 1, review 8)
 * or from dropped frames, not from the gyro, so it must not say the phone moved: "The test stopped early." is the
 * closest copy the spec has. The ex share is in the window log.
 */
function windowReason(why: DarkWin['why']): Reason {
  return why === 'lit' ? 'not_dark' : why === 'moved' ? 'moved' : 'stopped';
}

/** Per window: judged time and the share of samples with the exposure moved (for the verdict log, not the screen). */
export function windowLog(tr: Trace, wins: DarkWin[]): { name: string; valid: boolean; why: string | null; exFrac: number | null }[] {
  return wins.map((w) => {
    const all = Number.isFinite(w.t0) ? tr.samples.filter((x) => x.t >= w.t0 && x.t <= w.t1) : [];
    const ex = all.filter((x) => x.ex !== 0).length;
    return { name: w.name, valid: w.valid, why: w.why, exFrac: all.length ? Math.round((ex / all.length) * 100) / 100 : null };
  });
}

/** §3 evidence facts. Only measured values; a fact whose window was never reached is left out. */
function factsFor(v: Verdict, wins: DarkWin[], alreadyDark: boolean, p: Params): { k: string; v: string }[] {
  const f: { k: string; v: string }[] = [];
  const tr = (n: Transition['name']) => v.transitions.find((t) => t.name === n)!;
  if (alreadyDark) f.push({ k: 'LIGHTS OFF → IR ON', v: 'already dark' });
  else if (v.lightsOffSeen) {
    const L = tr('L');
    f.push({ k: 'LIGHTS OFF → IR ON', v: L.result === 'followed' ? `${sec(L.delayMs!)} s` : 'not seen' });
  }
  for (const k of [1, 2] as const) {
    const pre = wins[k - 1], post = wins[k];
    if (!Number.isFinite(post.change)) continue;
    const S = tr(`S${k}`), R = tr(`R${k}`);
    const pw = v.site ? v.site.wins[k - 1] : null;
    let off: string;
    if (!pre.valid || !post.valid) off = 'not judged';
    else if (S.result === 'followed') off = 'yes';
    else if (S.result === 'contradicted') off = 'no, still on';
    else off = pw && pw.endOn ? 'not judged' : 'was not on before';
    f.push({ k: `OFF AFTER LIGHT ${k}`, v: off });
    if (off === 'yes') {
      // "not within N s": N is how long this window was actually watched, never a fixed figure
      const watched = Math.floor((post.t1 - post.change) / 1000);
      f.push({ k: `BACK AFTER LIGHT ${k}`, v: R.result === 'followed' ? `${sec(R.delayMs!)} s` : `not within ${watched} s` });
    }
  }
  const lvl = v.stimLevels.find((l) => l !== null);
  if (lvl) f.push({ k: 'OUR LIGHT ON THE SCENE', v: `${lvl[0]} → ${lvl[1]}${lvl[1] - lvl[0] < p.STIM_RISE_MIN ? ' (weak)' : ''}` });
  if (v.otherSteady > 0) f.push({ k: 'ALSO SEEN', v: `${v.otherSteady} steady glow${v.otherSteady === 1 ? '' : 's'}` });
  return f;
}

// ---- live helpers for the schedule and the screen ----

/**
 * First sample of a run of >= DARK_CONFIRM_MS below darkThr. Camera only (per review 9, 10): the exposure is fixed
 * before waitDark, so the camera drop is reliable; the light sensor is a log-only cross-check.
 */
export function lightsOffAt(
  samples: DarkSample[], _lux: DarkLux[], base: { meanOn: number; luxOn: number | null }, p: Params = P0,
): { t: number; source: 'camera' | 'als' } | null {
  const thr = darkThr(base.meanOn, p);
  let runStart = -1;
  for (const s of samples) {
    if (s.ex) continue;
    if (s.mean < thr) {
      if (runStart < 0) runStart = s.t;
      if (s.t - runStart >= p.DARK_CONFIRM_MS) return { t: runStart, source: 'camera' };
    } else runStart = -1;
  }
  return null;
}

/**
 * Per review 3: the current present run (ms, up to the latest sample) of a CANDIDATE site only, i.e. one first seen
 * >= guardAfter + MIN_GAP_MS after `change`. Sites already present at the window start never count, so a steady glow
 * elsewhere can't end a dark window early.
 */
export function candidateOnMs(samples: DarkSample[], change: number, guardAfter: number, now: number, p: Params = P0): number {
  const t0 = change + guardAfter;
  const s = samples.filter((x) => x.t >= t0 && x.t <= now && x.ex === 0);
  if (!s.length) return 0;
  const tEnd = s[s.length - 1].t;
  let best = 0;
  for (const c of cluster(s, p)) {
    const { seen } = presence(s, c.x, c.y, p);
    const first = seen.indexOf(true);
    if (first < 0 || s[first].t - t0 < p.MIN_GAP_MS) continue;
    // walk back from the latest sample while the gaps between sightings stay within HOLD_MS
    let i = s.length - 1;
    while (i >= 0 && !seen[i]) i--;
    if (i < 0 || tEnd - s[i].t > p.HOLD_MS) continue;
    let runStart = s[i].t, last = s[i].t;
    for (let j = i - 1; j >= 0; j--) {
      if (!seen[j]) continue;
      if (last - s[j].t > p.HOLD_MS) break;
      runStart = last = s[j].t;
    }
    best = Math.max(best, tEnd - runStart);
  }
  return best;
}

/** Was any glow present (>= END_ON_FRAC of the last END_ON_MS) at the end of a dark window? Drives the D_MAX wait. */
export function anyOnAtEnd(samples: DarkSample[], t0: number, t1: number, p: Params = P0): boolean {
  const s = samples.filter((x) => x.t >= Math.max(t0, t1 - p.END_ON_MS) && x.t <= t1 && x.ex === 0);
  if (!s.length) return false;
  return cluster(s, p).some((c) => {
    const { present } = presence(s, c.x, c.y, p);
    return present.filter(Boolean).length >= p.END_ON_FRAC * s.length;
  });
}

/** Strong glows seen in the last HOLD_MS (never before `from`): the live ring, drawn in dark windows only. */
export function liveSites(samples: DarkSample[], from: number, p: Params = P0): { x: number; y: number }[] {
  if (!samples.length) return [];
  const tEnd = samples[samples.length - 1].t;
  const s = samples.filter((x) => x.t >= Math.max(from, tEnd - p.HOLD_MS) && x.ex === 0);
  return cluster(s, p).map((c) => ({ x: c.x, y: c.y }));
}
