// "Replay the scan" (052): what is kept of each sweep while it runs, and what the room looked like at any moment of it. Only
// pictures that were taken and analysed count, by the same rules as the coverage itself, so a replay always ends in exactly
// the coverage that is stored. Pure: Node runs it directly (tools/r3-history.test.mjs).
import type { Heading, PlaceRecord, SpotKey, SpotVisit, SweepTrail } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { turnTo } from '../springMath.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { lookedAt, SLICES, toSlices, turnToFind } from './scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { currentFinds, type FindShown, shownAs } from './verdict.ts';

// ---- while a sweep runs ----

/** Notes the pictures of the running sweep. `t` = any clock in ms that only goes forward. */
export function createTrail() {
  let views: { t: number; bin: number }[] = [];
  return {
    start() {
      views = [];
    },
    view(bin: number, t: number) {
      if (bin >= 0 && bin < 36) views.push({ t, bin });
    },
    /** What the analysis really used: `bins` of the result. One that wasn't told on the way comes at the end. */
    take(bins: readonly boolean[]): Omit<SweepTrail, 'turn'> {
      const used = views.filter((v) => bins[v.bin]);
      const t0 = used[0]?.t ?? 0;
      const ms = Math.max(0, Math.round((used.at(-1)?.t ?? 0) - t0));
      const told = new Set(used.map((v) => v.bin));
      return {
        ms,
        views: [
          ...used.map((v): [number, number] => [Math.max(0, Math.round(v.t - t0)), v.bin]),
          ...bins.flatMap((b, i): [number, number][] => (b && !told.has(i) ? [[ms, i]] : [])),
        ],
      };
    },
  };
}

/**
 * The trail of a spot with another sweep added, as scanMachine does with its coverage: added when both directions belong to one
 * orientation session, else only the new one counts. `visit` = the spot before the sweep. Undefined = not known.
 */
export function addTrail(visit: Pick<SpotVisit, 'heading' | 'coverage' | 'trail'>, heading: Heading | null, sweep: Omit<SweepTrail, 'turn'>): SweepTrail[] | undefined {
  if (!visit.heading || !heading || visit.heading.session !== heading.session) return [{ turn: 0, ...sweep }];
  // Its first part is from before trails were kept: half a replay would look like a scan that was never made
  if (!visit.trail && visit.coverage.some((c) => c > 0)) return undefined;
  return [...(visit.trail ?? []), { turn: turnTo(visit.heading.bearing, heading.bearing), ...sweep }];
}

// ---- afterwards ----

type Step = {
  /** ms since the scan began, pauses and walking left out */
  at: number;
  spot: SpotKey;
  /** which way the phone pointed, degrees from the spot's 0 */
  facing: number;
  /** 72 slices from the spot's 0: everything turned past from this spot by then */
  coverage: number[];
};
export type ReplayFind = { id: string; spot: SpotKey; state: FindShown; /** 0..1 of the scan */ at: number };
export type Replay = {
  scanId: string;
  ms: number;
  steps: Step[];
  /** when each find was first turned past. The analysis marked it a little later */
  finds: ReplayFind[];
  /** 0..1 for each bar: how many pictures were taken then */
  levels: number[];
};

const BARS = 64;
/** Shorter than this there is nothing to play. */
const SHORTEST_MS = 1000;

/** The scan that describes the room now, as in shell/stage.ts. Null = it can't be replayed: it was made before trails were kept. */
export function replayOf(rec: PlaceRecord, roomId: string): Replay | null {
  const scans = rec.scans.filter((s) => s.roomId === roomId).sort((a, b) => b.startedAt - a.startedAt);
  const scan = scans.find((s) => s.spots.some((v) => v.state === 'done')) ?? scans[0];
  // What was turned past at a skipped spot is on no map either
  const visits = scan?.spots.filter((v) => v.state !== 'skipped' && v.coverage.some((c) => c > 0)) ?? [];
  if (!scan || visits.length === 0 || visits.some((v) => !v.trail?.length)) return null;

  const steps: Step[] = [];
  let begin = 0;
  for (const v of visits) {
    let coverage = new Array<number>(SLICES).fill(0);
    for (const sweep of v.trail ?? []) {
      const bins = new Array<boolean>(36).fill(false);
      const before = coverage;
      for (const [t, bin] of sweep.views) {
        if (!bins[bin]) {
          bins[bin] = true;
          const add = toSlices(lookedAt(bins), sweep.turn);
          coverage = before.map((c, i) => (c || add[i] ? 1 : 0));
        }
        steps.push({ at: begin + t, spot: v.key, facing: turnTo(0, sweep.turn + bin * 10 + 5), coverage });
      }
      begin += sweep.ms;
    }
  }
  if (begin < SHORTEST_MS) return null;

  const finds = currentFinds(rec, roomId).flatMap((f): ReplayFind[] => {
    const state = shownAs(f);
    const seen = rec.observations.find((o) => o.findId === f.id && o.scanId === scan.id && o.direction !== null);
    const visit = visits.find((v) => v.key === seen?.spotKey);
    const rel = seen?.direction && visit ? turnToFind(seen.direction, visit.heading) : null;
    if (rel === null || !visit) return [];
    const slice = Math.floor((((rel % 360) + 360) % 360) / 5) % SLICES;
    const first = steps.find((s) => s.spot === visit.key && s.coverage[slice] > 0);
    return first ? [{ id: f.id, spot: visit.key, state, at: first.at / begin }] : [];
  });

  const count = new Array<number>(BARS).fill(0);
  for (const s of steps) count[Math.min(BARS - 1, Math.floor((s.at / begin) * BARS))]++;
  const most = Math.max(...count);
  return { scanId: scan.id, ms: begin, steps, finds, levels: count.map((n) => n / most) };
}

export type ReplayFrame = Pick<Step, 'spot' | 'facing' | 'coverage'> & { /** finds of this spot that were turned past by then */ finds: ReadonlySet<string> };

/** The step at `position` (0..1): the same number means nothing has to be drawn again. */
export function stepAt(r: Replay, position: number): number {
  const t = position * r.ms;
  let [lo, hi] = [0, r.steps.length - 1];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (r.steps[mid].at <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function frameOf(r: Replay, step: number): ReplayFrame {
  const s = r.steps[step];
  const slack = 0.5 / r.ms;
  return {
    spot: s.spot, facing: s.facing, coverage: s.coverage,
    finds: new Set(r.finds.filter((f) => f.spot === s.spot && f.at <= s.at / r.ms + slack).map((f) => f.id)),
  };
}

/** The end of each spot, 0..1. With "Remove animations" the button goes from one to the next instead of playing. */
export function stopsOf(r: Replay): number[] {
  const ends = r.steps.flatMap((s, i) => (i === r.steps.length - 1 || r.steps[i + 1].spot !== s.spot ? [s.at / r.ms] : []));
  return [...ends.slice(0, -1), 1];
}
export const nextStop = (r: Replay, position: number): number => {
  const from = position >= 1 ? -1 : position;
  return stopsOf(r).find((x) => x > from + 1e-6) ?? 1;
};

/** How long playing takes. The design's own 4.5 s, and longer for a long scan. */
export const playMs = (r: Replay): number => Math.min(12_000, Math.max(4500, r.ms / 10));

/** "0:42" */
export function lengthText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---- playing ----

export type Player = {
  subscribe(fn: () => void): () => void;
  playing(): boolean;
  /** 0..1 right now. 1 = the whole scan, which is how the room normally looks */
  position(): number;
  /** play, or stop where it is */
  toggle(): void;
  seek(position: number): void;
  /** back to the whole scan */
  reset(): void;
};

export function createPlayer(o: { ms: number; now: () => number; after: (ms: number, run: () => void) => () => void; ended?: () => void }): Player {
  let at = 1;
  let since: number | null = null;
  let cancel: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const position = () => (since === null ? at : Math.min(1, at + (o.now() - since) / o.ms));
  const put = (to: number, run: boolean) => {
    if (to === at && !run && since === null) return;
    cancel?.();
    cancel = null;
    at = to;
    since = run ? o.now() : null;
    if (run) {
      cancel = o.after((1 - to) * o.ms, () => {
        put(1, false);
        o.ended?.();
      });
    }
    [...listeners].forEach((l) => l());
  };
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    playing: () => since !== null,
    position,
    toggle() {
      const p = position();
      if (since !== null) put(p, false);
      else put(p >= 1 ? 0 : p, true);
    },
    seek: (p) => put(Math.min(1, Math.max(0, p)), false),
    reset: () => put(1, false),
  };
}
