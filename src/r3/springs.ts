import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Animated } from 'react-native';

import { noBounce, springAt, type SpringSpec } from './springMath';
import { SPRING, type SpringName } from './tokens';

// ---- Remove animations ----

let system = false;
let override: boolean | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

AccessibilityInfo.isReduceMotionEnabled()
  .then((on) => {
    system = on;
    tell();
  })
  .catch(() => {}); // can't be read: keep the animations
AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => {
  system = on;
  tell();
});

/** The phone's "Remove animations". Springs then jump to their end state. */
export const motion = {
  reduced: () => override ?? system,
  /** Developer page only: true or false to force it, null to follow the phone. */
  force(on: boolean | null) {
    override = on;
    tell();
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
};

export const useReducedMotion = () => useSyncExternalStore(motion.subscribe, motion.reduced);

// ---- Serious screens (64 to 74): no bounce ----

/** Wrap a screen in `<SeriousContext value>` and every spring inside moves with damping ratio 1. */
export const SeriousContext = createContext(false);

// ---- Springs ----

export type SpringOptions = {
  /** Start speed in units a second, for example a finger letting go. Default: the speed it already has. */
  velocity?: number;
  /** Use another token spring for this move only. */
  spring?: SpringName | SpringSpec;
  /** true when it arrived, false when something else took over. */
  onEnd?: (arrived: boolean) => void;
};

export type Spring = {
  /** Bind this in styles. */
  readonly value: Animated.Value;
  /** Send it somewhere, at any time. It keeps its speed. */
  to(target: number, options?: SpringOptions): void;
  /** Put it there now, with no movement (a finger dragging, or the first layout). */
  jump(x: number): void;
  /** Freeze it where it is, and say where that is. */
  stop(): number;
  /** Place and speed right now, worked out, so it is right even while the native driver moves it. */
  now(): { x: number; v: number };
  target(): number;
};

const seconds = () => performance.now() / 1000;
const specOf = (s: SpringName | SpringSpec): SpringSpec => (typeof s === 'string' ? SPRING[s] : s);

export function createSpring(
  initial: number,
  spring: SpringName | SpringSpec,
  { native = true, serious = () => false }: { native?: boolean; serious?: () => boolean } = {},
): Spring {
  const value = new Animated.Value(initial);
  let run = { from: initial, to: initial, v0: 0, spec: specOf(spring), at: 0 };
  const now = () => springAt(run.from, run.to, run.v0, run.spec, seconds() - run.at);
  const rest = (x: number) => {
    value.stopAnimation();
    run = { ...run, from: x, to: x, v0: 0, at: seconds() };
  };
  return {
    value,
    now,
    target: () => run.to,
    jump(x) {
      rest(x);
      value.setValue(x);
    },
    stop() {
      const { x } = now();
      rest(x);
      value.setValue(x);
      return x;
    },
    to(target, options = {}) {
      if (motion.reduced()) {
        rest(target);
        value.setValue(target);
        options.onEnd?.(true);
        return;
      }
      const cur = now();
      const base = specOf(options.spring ?? spring);
      const spec = serious() ? noBounce(base) : base;
      const v0 = options.velocity ?? cur.v;
      // Stop first: React Native hands the old animation's speed to the new one, and for native animations that number is
      // the speed it started with, not the speed it has now.
      value.stopAnimation();
      const span = Math.max(Math.abs(target - cur.x), 0.02);
      // At rest, say where it is: a native value whose view was away may have been made again with an older number.
      if (Math.abs(cur.v) < span * 0.01) value.setValue(cur.x);
      run = { from: cur.x, to: target, v0, spec, at: seconds() };
      Animated.spring(value, {
        toValue: target,
        velocity: v0,
        stiffness: spec.stiffness,
        damping: spec.damping,
        mass: 1,
        useNativeDriver: native,
        restDisplacementThreshold: span * 0.001,
        restSpeedThreshold: span * 0.01,
      }).start(({ finished }) => options.onEnd?.(finished));
    },
  };
}

/** A spring that lives as long as the component. `native: false` is needed for sizes (width, height, corners). */
export function useSpring(initial: number, spring: SpringName | SpringSpec, { native = true }: { native?: boolean } = {}): Spring {
  const serious = useContext(SeriousContext);
  const flag = useRef(serious);
  useEffect(() => {
    flag.current = serious;
  }, [serious]);
  const [s] = useState(() => createSpring(initial, spring, { native, serious: () => flag.current }));
  useEffect(() => () => s.value.stopAnimation(), [s]);
  return s;
}

/** The value follows `target` with this spring. */
export function useSpringTo(target: number, spring: SpringName | SpringSpec, options?: { native?: boolean }): Spring {
  const s = useSpring(target, spring, options);
  useEffect(() => {
    if (s.target() !== target) s.to(target);
  }, [s, target]);
  return s;
}

/** 0 to 1 while `on`, back to 0 after. The second value says whether to keep the part on screen: true until it has gone. */
export function usePresence(on: boolean, spring: SpringName | SpringSpec): [Spring, boolean] {
  const s = useSpring(on ? 1 : 0, spring);
  const [present, setPresent] = useState(on);
  if (on && !present) setPresent(true);
  useEffect(() => {
    if (on) {
      if (s.target() !== 1) s.to(1);
    } else if (s.target() !== 0) s.to(0, { onEnd: (arrived) => arrived && setPresent(false) });
  }, [on, s]);
  return [s, on || present];
}

/** An opacity that can't leave 0..1 when its spring overshoots. */
export const fadeOf = (s: Spring) => s.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' });

// ---- Things that move by themselves ----

/** A value, or a function read on every frame: use the function for anything that changes faster than the screen renders. */
export type Live<V> = V | (() => V);
export const read = <V,>(x: Live<V>): V => (typeof x === 'function' ? (x as () => V)() : x);

/**
 * Calls `step` about `fps` times a second until the answer is called. requestAnimationFrame runs on every refresh of the
 * screen, up to 120 times a second, so below 30 a timer does it: JS then wakes only when there is something to do.
 */
export function repeat(fps: number, step: () => void): () => void {
  if (fps < 30) {
    let timer = setTimeout(function next() {
      timer = setTimeout(next, 1000 / fps);
      step();
    }, 1000 / fps);
    return () => clearTimeout(timer);
  }
  let last = 0;
  let id = requestAnimationFrame(function next(at: number) {
    id = requestAnimationFrame(next);
    if (at - last < 1000 / fps - 4) return; // 4 ms: don't skip a frame that is only just early
    last = at;
    step();
  });
  return () => cancelAnimationFrame(id);
}

/**
 * Seconds since the component appeared, re-rendering it `fps` times a second while `running`. Keep the component that
 * calls this small. It keeps ticking with "Remove animations", because live values (which way, how far) must stay right;
 * hold decorative movement still with useReducedMotion.
 */
export function useFrames(running: boolean, fps = 30): number {
  const [t, setT] = useState(0);
  const base = useRef(0);
  useEffect(() => {
    if (!running) return;
    const start = performance.now() - base.current * 1000;
    return repeat(fps, () => {
      base.current = (performance.now() - start) / 1000;
      setT(base.current);
    });
  }, [running, fps]);
  return t;
}
