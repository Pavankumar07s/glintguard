// Is another round needed, and where (docs/ROOM3D.md, 4.4). One full turn is always first. After it, only what could not be seen
// from there asks for more: a part that was not turned past, something hidden behind furniture, or a part too far for the torch.
// Pure: Node runs it directly (tools/r3-scan.test.mjs).
//
// Every direction is from the first place, because that is the only place with a full turn round it. What is hidden from a
// later place may well have been seen from the first one, and nobody can tell: the phone does not know where it was carried.
import type { RoomLayout } from '@glint';

import type { Asked, SpotVisit } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { turnTo } from '../springMath.ts';

/**
 * Not tried in a real room yet: there was no distance map when these were chosen (28 December 2026). Each has its reason, so
 * that a test can say which one is wrong.
 */
export const PLAN = {
  /** more rounds than this are never asked for. The first test took a minute for each, and nobody does five */
  rounds: 3,
  /** a part that was not turned past, degrees. A picture is about 54 wide, so less than this was in the ones beside it */
  missed: 15,
  /** a hidden or far part narrower than this is a lamp, a chair or a door frame, and not worth a walk */
  width: 20,
  /** parts with less than this between them are one part: the distances flicker from one slice to the next */
  bridge: 10,
  /**
   * the share of a direction that is behind something. Seen from 1.5 m up, a thing 0.5 m high can't hide more than a third of
   * the way to the wall: a bed 2 m wide gives 0.20 with 0.4 m of floor behind it, and 0.26 to 0.36 with 0.6 to 1.2 m
   * (worked out from RoomDepth's slices, not measured). So this only keeps flicker out, and `area` keeps small things out
   */
  hidden: 0.15,
  /**
   * metres. The light that comes back falls with the distance, and where it ends was never measured. The corners of an
   * ordinary room (4 x 4 m) are 2.8 m from its middle: such a room must not ask for more
   */
  far: 3.5,
  /**
   * square metres of floor that were not seen. Less is not worth sending somebody across the room. 0.4 m of floor behind a bed
   * 2 m wide is 1.45. In made-up rooms 1.5 kept a monitor near the wall and a low table from costing a round, and 1 did not
   */
  area: 1.4,
  /** a slice whose band up and down was hardly in a view says nothing about distances */
  seen: 0.3,
  /** half of the part to turn past from the new place: near a thing, what it hid is wider than it looked from afar */
  half: 62,
  /** a window or a mirror can look endless, and must not win for that */
  longest: 8,
  /** go to about this far from a far wall, metres */
  near: 2,
  /** one step indoors, metres */
  step: 0.7,
  /** nobody is sent further */
  mostSteps: 8,
} as const;

const SLICES = 72;
const DEG = 360 / SLICES;
const middle = (i: number) => (i + 0.5) * DEG;
const signed = (deg: number) => turnTo(0, deg);

/** Runs of true in a circle, longest first. All of it = one run from 0. */
export function runsOf(on: readonly boolean[]): { from: number; len: number }[] {
  const n = on.length;
  if (n > 0 && on.every(Boolean)) return [{ from: 0, len: n }];
  const out: { from: number; len: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (!on[i] || on[(i + n - 1) % n]) continue;
    let len = 1;
    while (on[(i + len) % n]) len++;
    out.push({ from: i, len });
  }
  return out.sort((a, b) => b.len - a.len);
}

/** The widest part of what is needed that was not turned past, too small ones left out. `rel`: its middle, -180..180. */
export function missedPart(coverage: readonly number[], need: readonly boolean[]): { rel: number; width: number } | null {
  const [run] = runsOf(need.map((n, i) => n && !(coverage[i] > 0)));
  return run && run.len * DEG >= PLAN.missed ? { rel: signed((run.from + run.len / 2) * DEG), width: run.len * DEG } : null;
}

export type RoomGap = {
  why: 'missed' | 'hidden' | 'far';
  /** its middle, degrees from the 0 of the place it was seen from: the first one, or for `missed` the one they stand at */
  rel: number;
  /** degrees */
  width: number;
  /** about how far to go, metres; 0 = stay where you are, null = not known */
  metres: number | null;
};

/** What the first place could not see, the most useful first. `asked`: middles of the parts that were asked for before. */
export function gapsLeft(layout: RoomLayout | null, asked: readonly number[]): RoomGap[] {
  if (layout?.slices.length !== SLICES) return [];
  const out: RoomGap[] = [];
  const done = [...asked];
  // Going there means looking PLAN.half to each side, so what is beside a gap comes with it
  const open = (i: number) => !done.some((rel) => Math.abs(turnTo(rel, middle(i))) < PLAN.half);
  const sure = isSure(layout);
  const parts = layout.slices.map((s) => unseenIn(s, sure));
  for (;;) {
    const on = parts.map((p, i) => p.area > 0 && open(i));
    for (const hole of runsOf(on.map((x) => !x))) {
      if (hole.len * DEG > PLAN.bridge) continue;
      for (let k = 0; k < hole.len; k++) on[(hole.from + k) % SLICES] = open((hole.from + k) % SLICES);
    }
    const best = runsOf(on).filter((r) => r.len * DEG >= PLAN.width).map((r) => richest(parts, r))
      .filter((r) => r.area >= PLAN.area).sort((a, b) => b.area - a.area)[0];
    if (!best) return out;
    const mine = Array.from({ length: best.len }, (_, k) => parts[(best.from + k) % SLICES]);
    const hidden = mine.filter((p) => p.why === 'hidden');
    const far = mine.filter((p) => p.why === 'far');
    const why = sum(hidden) >= sum(far) ? 'hidden' as const : 'far' as const;
    const rel = signed((best.from + best.len / 2) * DEG);
    out.push({ why, rel, width: best.len * DEG, metres: sure ? median((why === 'hidden' ? hidden : far).flatMap((p) => p.go ?? [])) : null });
    done.push(rel);
  }
}

/** Is the size of the room more than a guess? If not, nobody is sent to a "far" part, and no steps are said. */
export const isSure = (layout: Pick<RoomLayout, 'sure'>): boolean => layout.sure !== false;

type Part = { /** square metres not seen */ area: number; why: 'hidden' | 'far' | null; /** metres to go */ go: number | null };
const NOTHING: Part = { area: 0, why: null, go: null };
const sum = (list: readonly Part[]) => list.reduce((n, p) => n + p.area, 0);
const median = (list: readonly number[]) => (list.length > 0 ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : null);

function unseenIn(s: RoomLayout['slices'][number], sure: boolean): Part {
  if (!(s.seen >= PLAN.seen)) return NOTHING;
  const isHidden = s.hidden >= PLAN.hidden;
  // Where the wall is behind it is often not known: then count the metre after it
  const wall = Math.min(PLAN.longest, s.wall ?? (isHidden && s.behind !== null ? s.behind + 1 : 0));
  const isFar = sure && wall > PLAN.far;
  if (!(wall > 0) || (!isHidden && !isFar)) return NOTHING;
  // From here on outwards nothing was seen. `hidden` is measured from the wall inwards
  const from = (x: number) => ((wall * wall - x * x) * DEG * Math.PI) / 360;
  const [behind, beyond] = [isHidden ? from(wall * (1 - Math.min(1, s.hidden))) : 0, isFar ? from(PLAN.far) : 0];
  return behind >= beyond
    ? { area: behind, why: 'hidden', go: s.behind === null ? null : Math.min(s.behind, wall) }
    : { area: beyond, why: 'far', go: wall - PLAN.near };
}

/** The part of a wide run that shows most from one new place. */
function richest(parts: readonly Part[], run: { from: number; len: number }): { from: number; len: number; area: number } {
  const len = Math.min(run.len, Math.floor((2 * PLAN.half) / DEG));
  let best = { from: run.from, len, area: -1 };
  // Round the whole circle a window may also lie over its end
  const starts = run.len === SLICES ? SLICES : run.len - len + 1;
  for (let k = 0; k < starts; k++) {
    const from = (run.from + k) % SLICES;
    const area = sum(Array.from({ length: len }, (_, i) => parts[(from + i) % SLICES]));
    if (area > best.area + 1e-9) best = { from, len, area };
  }
  return best;
}

export type PlanInput = {
  /** in the order they were stood at; the first is the full turn */
  visits: readonly Pick<SpotVisit, 'coverage' | 'asked'>[];
  /** what the first place could see, in the directions of its coverage. Null = not known, and then one full turn is enough */
  layout: RoomLayout | null;
  /** rounds that were asked for already */
  rounds: number;
  /** what is needed from the place they stand at, and what was asked for again there. Left out: they are done there */
  here?: { coverage: readonly number[]; need: readonly boolean[]; again: readonly number[] };
};

/** The gap to go to next, or null: finished. The person can always end it before that, or add a place. */
export function planNext({ visits, layout, rounds, here }: PlanInput): RoomGap | null {
  if (rounds >= PLAN.rounds) return null;
  const missed = here ? missedPart(here.coverage, here.need) : null;
  // Asked for once and still open: something else is wrong there, and a third turn would not help
  if (missed && !here?.again.some((rel) => Math.abs(turnTo(rel, missed.rel)) < Math.max(PLAN.missed, missed.width / 2))) {
    return { why: 'missed', ...missed, metres: 0 };
  }
  return gapsLeft(layout, askedOf(visits))[0] ?? null;
}

/** The directions that later places were asked for in. */
export const askedOf = (visits: readonly Pick<SpotVisit, 'asked'>[]): number[] => visits.flatMap((v) => (v.asked && v.asked.rel !== null ? [v.asked.rel] : []));

/** "About 3 steps". Null = how far is not known. */
export const stepsOf = (asked: Pick<Asked, 'metres'>): number | null =>
  (asked.metres === null ? null : Math.min(PLAN.mostSteps, Math.max(1, Math.round(asked.metres / PLAN.step))));

/**
 * What another sweep from the same place could see, added. `offset`: degrees from the place's 0 to where that sweep started.
 * Each direction is taken from the sweep that had more of it in view.
 */
export function addLayout(had: RoomLayout | null, now: RoomLayout | null, offset: number): RoomLayout | null {
  if (now?.slices.length !== SLICES) return had;
  const by = Math.round(offset / DEG);
  const turned = now.slices.map((_, i) => now.slices[(((i - by) % SLICES) + SLICES) % SLICES]);
  if (!had) return { ...now, slices: turned };
  // One guess in it, and no metre of it can be said
  const sure = isSure(had) && isSure(now) ? {} : { sure: false };
  return { floor: had.floor, ceiling: had.ceiling ?? now.ceiling, ...sure, slices: had.slices.map((s, i) => (turned[i].seen > s.seen ? turned[i] : s)) };
}

/**
 * Degrees that were turned past without a distance: a turn in two parts can leave some, because the short part gives none. Nobody
 * can say whether something is hidden there. 0 = none worth a word, or there are no distances at all (Scan.flat says that).
 */
export function unmeasured({ coverage, layout }: Pick<SpotVisit, 'coverage' | 'layout'>): number {
  if (layout?.slices.length !== SLICES) return 0;
  const { slices } = layout;
  const parts = runsOf(coverage.map((c, i) => c > 0 && !(slices[i].seen >= PLAN.seen))).filter((r) => r.len * DEG >= PLAN.width);
  return parts.reduce((n, r) => n + r.len * DEG, 0);
}
