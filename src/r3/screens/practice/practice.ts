// The practice room: a scan of the sample room that is worked out like a real one, from how the view is really turned.
// Nothing here touches the store. Pure: Node runs it directly (tools/r3-intro.test.mjs).
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { LIMITS, SLICES } from '../../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp, turnTo } from '../../springMath.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { LENS } from '../intro/scene.ts';

/** Facing the wardrobe, so that the clock is not in the picture yet. */
export const START_YAW = 110;
/** A slice fills while the view points within this many degrees of it (handoff docs/08-behaviour.md, "Coverage"). */
const REACH = 15;
/** Degrees from the lens at which it shines. */
const SHINES = 12;
/** "Show me": slow enough for every slice. */
export const SHOW_DPS = 30;

export type PracticePhase = 'ready' | 'turning' | 'holding' | 'done';
export type PracticeNow = { phase: PracticePhase; found: boolean; tooFast: boolean; /** the rest is done, only the thing that shone is left */ goBack: boolean };
export type PracticeEvent = 'drop' | 'hold' | 'moved' | 'found' | 'slow' | 'nearly' | 'done';

const slice = (i: number) => (i + 0.5) * (360 / SLICES);

export function createPractice() {
  const filled = new Float32Array(SLICES);
  let now: PracticeNow = { phase: 'ready', found: false, tooFast: false, goBack: false };
  let held = 0;
  let from = 0;
  let saidNearly = false;
  let last: number | null = null;
  let dps = 0;
  const set = (p: Partial<PracticeNow>) => { now = { ...now, ...p }; };
  const progress = () => filled.reduce((a, b) => a + b, 0) / SLICES;

  return {
    get: () => now,
    /** 72 slices from straight ahead, clockwise: 1 = turned past. */
    coverage: (): readonly number[] => Array.from(filled, (v) => (v >= 1 ? 1 : 0)),
    progress,
    /** 0..1 of holding still. */
    hold: () => clamp(held / LIMITS.holdMs),
    start() {
      filled.fill(0);
      held = 0;
      saidNearly = false;
      last = null;
      dps = 0;
      now = { phase: 'turning', found: false, tooFast: false, goBack: false };
    },
    /** `ms` since the last call; `yaw`: where the view points, degrees from straight ahead, in any turn. */
    step(ms: number, yaw: number): PracticeEvent[] {
      if ((now.phase !== 'turning' && now.phase !== 'holding') || ms <= 0) return [];
      const out: PracticeEvent[] = [];
      const speed = last === null ? 0 : (Math.abs(yaw - last) / ms) * 1000;
      last = yaw;
      dps += (speed - dps) * clamp(ms / 120);
      const fast = now.tooFast ? dps > LIMITS.fastClears : dps > LIMITS.tooFast;
      if (fast && !now.tooFast) out.push('slow');
      if (fast !== now.tooFast) set({ tooFast: fast });

      if (now.phase === 'holding') {
        if (Math.abs(yaw - from) > LIMITS.holdAwayDeg) {
          // It wasn't looked at properly, so that part doesn't count yet
          held = 0;
          for (let i = 0; i < SLICES; i++) if (Math.abs(turnTo(slice(i), LENS.yaw)) <= REACH) filled[i] = 0;
          set({ phase: 'turning' });
          out.push('moved');
          return out;
        }
        held += ms;
        if (held < LIMITS.holdMs) return out;
        set({ phase: 'turning', found: true, goBack: false });
        out.push('found');
        return out;
      }
      if (fast) return out;
      if (!now.found && dps < LIMITS.fastClears && Math.abs(turnTo(yaw, LENS.yaw)) <= SHINES) {
        held = 0;
        from = yaw;
        set({ phase: 'holding', goBack: false });
        out.push('hold');
        return out;
      }
      let drop = false;
      for (let i = 0; i < SLICES; i++) {
        const off = Math.abs(turnTo(slice(i), yaw));
        if (off > REACH || filled[i] >= 1) continue;
        // Only what was held still on is done near the lens
        if (!now.found && Math.abs(turnTo(slice(i), LENS.yaw)) <= REACH) continue;
        filled[i] = Math.min(1, filled[i] + 2.4 * (1.15 - off / REACH) * (ms / 1000));
        drop ||= filled[i] >= 1;
      }
      if (drop) out.push('drop');
      const p = progress();
      if (p >= LIMITS.nearlyAt && !saidNearly) {
        saidNearly = true;
        out.push('nearly');
      }
      const goBack = !now.found && filled.every((v, i) => v >= 1 || Math.abs(turnTo(slice(i), LENS.yaw)) <= REACH);
      if (goBack !== now.goBack) set({ goBack });
      if (now.found && p >= LIMITS.doneAt) {
        set({ phase: 'done' });
        out.push('done');
      }
      return out;
    },
  };
}
export type Practice = ReturnType<typeof createPractice>;
