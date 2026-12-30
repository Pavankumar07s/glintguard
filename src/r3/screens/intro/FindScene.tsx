import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, type GestureResponderEvent, Image, StyleSheet, View } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';

import { fx } from '../../fx';
import { type Spring, useFrames, useSpring, useSpringTo } from '../../springs';
import { K } from '../../tokens';
import { Glint } from './Glint';
import { FIND, WALKS, WAVE } from './pictures';
import {
  ARRIVED, createHunt, DP_PER_DEGREE, DRIFT, FIND_PICTURE, FRAMED, keepLight, LENS_RANGES, lensAt, LIGHT, MEET, pictureAt, type Place, type Point, STAGE,
  toStage, WALK, WALK_END, walkRanges,
} from './scene';
import { FOUND, type Step } from './steps';

const DARK = '#020504';
/** How dark the room is where no light falls. */
const DARKNESS = 0.955;
const POOL = LIGHT.radius * 2;
const PICTURE = { width: (FIND_PICTURE.right - FIND_PICTURE.left) * DP_PER_DEGREE, height: FIND_PICTURE.up + FIND_PICTURE.down };
/** ms without a finger until the light wanders by itself. */
const IDLE = 3000;
const WANDER = 1900;
const FRAME = 1000 / 30;

type Finder = {
  light: () => Point;
  /** the finger is here: the light comes to it, then stays with it */
  grab: (p: Point) => void;
  drag: (p: Point) => void;
  glide: (p: Point, spring: { stiffness: number; damping: number }) => void;
  put: (p: Point) => void;
};

type Springs = Record<'x' | 'y' | 'lagX' | 'lagY' | 'turnX' | 'turnY' | 'pool' | 'dark' | 'glow', Spring>;
/** Where everything is, worked out by the animation thread. */
function follow(s: Springs) {
  const line = (value: Animated.AnimatedAddition, from: number, to: number, f: (v: number) => number) =>
    value.interpolate({ inputRange: [from, to], outputRange: [f(from), f(to)] });
  const lx = Animated.add(s.x.value, s.lagX.value);
  const ly = Animated.add(s.y.value, s.lagY.value);
  const picX = Animated.add(line(lx, LIGHT.left, LIGHT.right, (q) => pictureAt({ x: q, y: 0 }).x), s.turnX.value);
  const picY = Animated.add(line(ly, LIGHT.top, LIGHT.bottom, (q) => pictureAt({ x: 0, y: q }).y), s.turnY.value);
  const boxX = Animated.add(Animated.add(lx, s.turnX.value), -POOL / 2);
  const boxY = Animated.add(Animated.add(ly, s.turnY.value), -POOL / 2);
  return {
    picture: [{ translateX: picX }, { translateY: picY }],
    box: [{ translateX: boxX }, { translateY: boxY }],
    inBox: [{ translateX: Animated.subtract(picX, boxX) }, { translateY: Animated.subtract(picY, boxY) }],
    lens: [
      { translateX: Animated.add(line(lx, LIGHT.left, LIGHT.right, (q) => lensAt({ x: q, y: 0 }).x), s.turnX.value) },
      { translateY: Animated.add(line(ly, LIGHT.top, LIGHT.bottom, (q) => lensAt({ x: 0, y: q }).y), s.turnY.value) },
    ],
    shade: s.dark.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
    pool: s.pool.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
    glow: s.glow.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
  };
}

/**
 * 002 and 003. The sample room in the dark, a pool of light that follows the finger, and the walk to what shone.
 *
 * There is one movement, the light's; the view is a straight line of it (scene.ts), so everything runs on the animation
 * thread and can't come apart. The pool is a window onto a second, bright copy of the same picture, which is moved back by
 * as much as the window moves.
 */
export function FindScene({ step, lit, place, showMe, still, running, z, onFound, onArrived }: {
  step: Step;
  /** the light is on: from the moment the logo's halves part */
  lit: boolean;
  place: Place;
  /** goes up with every press of "Show me" */
  showMe: number;
  still: boolean; running: boolean;
  /** into the lens: the last picture keeps growing while the next one comes */
  z: Spring;
  onFound: () => void; onArrived: () => void;
}) {
  const x = useSpring(LIGHT.start.x, 'olx');
  const y = useSpring(LIGHT.start.y, 'olx');
  // How far the light still is from the finger that called it
  const lagX = useSpring(0, 'olx');
  const lagY = useSpring(0, 'olx');
  // "There it is": the view turns until the lens is in the middle
  const turnX = useSpring(0, { stiffness: 26, damping: 10 });
  const turnY = useSpring(0, { stiffness: 26, damping: 10 });
  const pool = useSpring(0, { stiffness: 120, damping: 22 });
  const dark = useSpring(1, 'gl');
  const glow = useSpring(0, 'gl');
  const walk = useSpring(0, { stiffness: 2.1, damping: 2.9 });
  // The stage grows from its middle: this puts its top left corner at `place`
  const shift = { x: place.x + ((place.scale - 1) * STAGE.w) / 2, y: place.y + ((place.scale - 1) * STAGE.h) / 2 };
  const lift = useSpringTo(shift.y, 'pnH');
  const [v] = useState(() => follow({ x, y, lagX, lagY, turnX, turnY, pool, dark, glow }));

  const [finder] = useState<Finder>(() => {
    const light = () => ({ x: x.now().x + lagX.now().x, y: y.now().x + lagY.now().x });
    const put = (p: Point) => {
      x.jump(p.x);
      y.jump(p.y);
      lagX.jump(0);
      lagY.jump(0);
    };
    return {
      light, put,
      grab(p) {
        const from = light();
        x.jump(p.x);
        y.jump(p.y);
        lagX.jump(from.x - p.x);
        lagY.jump(from.y - p.y);
        lagX.to(0);
        lagY.to(0);
      },
      drag(p) {
        x.jump(p.x);
        y.jump(p.y);
      },
      glide(p, spring) {
        const speed = { x: x.now().v + lagX.now().v, y: y.now().v + lagY.now().v };
        put(light());
        x.to(p.x, { spring, velocity: speed.x });
        y.to(p.y, { spring, velocity: speed.y });
      },
    };
  });
  const [touching, setTouching] = useState(false);
  const [asked, setAsked] = useState(showMe); // the last "Show me" that is over: one from before we came back doesn't count
  const showing = showMe > asked && step === 'find' && !touching;

  // ---- what each step starts with ----
  const [walking, setWalking] = useState(false);
  const [was, setWas] = useState(step);
  if (was !== step) {
    setWas(step);
    if (step === 'find') setWalking(false);
    if (step === 'found') setAsked(showMe); // done: coming back starts from looking again
  }
  useEffect(() => {
    if (step !== 'find') return;
    // Also after coming back from the lens
    walk.jump(0);
    turnX.jump(0);
    turnY.jump(0);
    glow.jump(0);
    dark.jump(1);
    finder.put(LIGHT.start);
    if (still) finder.put(keepLight(DRIFT[1])); // something to see, without wandering
  }, [dark, finder, glow, step, still, turnX, turnY, walk]);
  useEffect(() => {
    if (lit) pool.to(1);
  }, [lit, pool]);

  // ---- looking ----
  const hunting = step === 'find' && running;
  const held = touching || showing;
  const found = useRef(onFound);
  useEffect(() => {
    found.current = onFound;
  });
  useEffect(() => {
    if (!hunting) return;
    const hunt = createHunt();
    let last = performance.now();
    const t = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const r = hunt(dt, finder.light(), held);
      glow.jump(r.glow);
      if (r.near !== null) fx('near', { level: r.near });
      if (r.found) {
        clearInterval(t);
        setTouching(false);
        found.current();
      }
    }, FRAME);
    return () => clearInterval(t);
  }, [finder, glow, held, hunting]);
  useEffect(() => {
    if (!hunting || touching) return;
    if (showing) {
      if (still) finder.put(MEET);
      else finder.glide(MEET, { stiffness: 9, damping: 6 });
      return;
    }
    if (still) return;
    let i = 0;
    let next: ReturnType<typeof setTimeout>;
    const wander = () => {
      finder.glide(DRIFT[i++ % DRIFT.length], { stiffness: 3.2, damping: 3.4 });
      next = setTimeout(wander, WANDER);
    };
    next = setTimeout(wander, IDLE);
    return () => clearTimeout(next);
  }, [finder, hunting, showing, still, touching]);

  // ---- found ----
  const arrived = useRef(onArrived);
  useEffect(() => {
    arrived.current = onArrived;
  });
  useEffect(() => {
    if (step !== 'found' || !running) return;
    // Hold the light where it is; the turn takes the rest
    finder.put(keepLight(finder.light()));
    const lens = lensAt(finder.light());
    turnX.to(FRAMED.x - lens.x);
    turnY.to(FRAMED.y - lens.y);
    glow.to(1);
    dark.to(still ? 0 : 0.35);
    if (still) {
      const t = setTimeout(() => arrived.current(), FOUND.stillFor);
      return () => clearTimeout(t);
    }
    let check: ReturnType<typeof setInterval>;
    const t = setTimeout(() => {
      setWalking(true);
      dark.to(0);
      walk.to(WALK_END);
      fx('start');
      check = setInterval(() => {
        if (walk.now().x < ARRIVED) return;
        clearInterval(check);
        arrived.current();
      }, 60);
    }, FOUND.walkAt);
    return () => {
      clearTimeout(t);
      clearInterval(check);
    };
  }, [dark, finder, glow, running, step, still, turnX, turnY, walk]);

  // ---- the finger ----
  const at = (e: GestureResponderEvent) => {
    const p = toStage({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }, place);
    return keepLight({ x: p.x, y: p.y - LIGHT.aboveFinger });
  };
  const letGo = () => setTouching(false);

  const isFound = step === 'found' || step === 'lens';
  return (
    <View
      style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants"
      onStartShouldSetResponder={() => step === 'find'}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => {
        setAsked(showMe); // the finger takes over
        setTouching(true);
        fx('on');
        finder.grab(at(e));
      }}
      onResponderMove={(e) => finder.drag(at(e))}
      onResponderRelease={letGo}
      onResponderTerminate={letGo}
    >
      <Animated.View pointerEvents="none" style={[styles.stage, { transform: [{ translateX: shift.x }, { translateY: lift.value }, { scale: place.scale }] }]}>
        {/* The way to the lens, nearest at the bottom: each one fades to show the one below */}
        {step === 'logo' ? null : WALK.map((w, i) => ({ w, k: i })).slice(1).reverse().map(({ w, k }) => (
          <Grow key={k} k={k} walk={walk} z={z}>
            <Image
              source={WALKS[w.file]} fadeDuration={0} resizeMethod="scale"
              style={{
                position: 'absolute', width: STAGE.w * w.wider, height: STAGE.h * w.wider,
                left: FRAMED.x - (STAGE.w * w.wider) / 2, top: FRAMED.y * (1 - w.wider),
              }}
            />
          </Grow>
        ))}
        <Grow k={0} walk={walk} z={z}>
          <Animated.View style={[styles.picture, { transform: v.picture }]}>
            <Image source={FIND} style={styles.fill} fadeDuration={0} resizeMethod="scale" />
          </Animated.View>
        </Grow>
        {walking || step === 'lens' ? null : (
          <>
            <Animated.View style={[styles.dark, { opacity: v.shade }]} />
            <Animated.View style={[styles.box, { opacity: v.pool, transform: v.box }]}>
              <Animated.View style={[styles.picture, { transform: v.inBox }]}>
                <Image source={FIND} style={styles.fill} fadeDuration={0} resizeMethod="scale" />
              </Animated.View>
              <Animated.View style={[StyleSheet.absoluteFill, { opacity: v.shade }]}><Pool /></Animated.View>
            </Animated.View>
          </>
        )}
        <Animated.View style={[styles.point, { opacity: v.glow, transform: v.lens }]}>
          <Glint />
          {isFound && !still ? <Wave /> : null}
          {step === 'found' ? <Ring walk={walk} still={still} /> : null}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

/** One picture of the walk. It grows round the lens, and fades once the next one shows it as large. */
function Grow({ k, walk, z, children }: { k: number; walk: Spring; z: Spring; children: ReactNode }) {
  const v = useMemo(() => {
    const { scale, opacity } = walkRanges(k);
    const grown = walk.value.interpolate({ ...scale, extrapolate: 'clamp' });
    return {
      opacity: walk.value.interpolate({ ...opacity, extrapolate: 'clamp' }),
      scale: k === WALK_END ? Animated.multiply(grown, z.value.interpolate({ ...LENS_RANGES.lastStep, extrapolate: 'clamp' })) : grown,
    };
  }, [k, walk, z]);
  const dy = FRAMED.y - STAGE.h / 2;
  return (
    <Animated.View style={[styles.stageFill, { opacity: v.opacity, transform: [{ translateY: dy }, { scale: v.scale }, { translateY: -dy }] }]}>
      {children}
    </Animated.View>
  );
}

/** From nothing in the middle to full dark at the edge, so the window's edge can't be seen. */
function Pool() {
  return (
    <Svg width={POOL} height={POOL}>
      <Defs>
        <RadialGradient id="pool" cx="0.5" cy="0.5" r="0.5">
          <Stop offset="0" stopColor={DARK} stopOpacity={0} />
          <Stop offset="0.42" stopColor={DARK} stopOpacity={0.06 * DARKNESS} />
          <Stop offset="0.66" stopColor={DARK} stopOpacity={0.58 * DARKNESS} />
          <Stop offset="1" stopColor={DARK} stopOpacity={DARKNESS} />
        </RadialGradient>
      </Defs>
      <Rect width={POOL} height={POOL} fill="url(#pool)" />
    </Svg>
  );
}

const WAVE_SIZE = 620;
/** Orange drops that spread from the clock, twice. */
function Wave() {
  const first = useSpring(0, { stiffness: 2.4, damping: 3.2 });
  const second = useSpring(0, { stiffness: 1.7, damping: 2.8 });
  useEffect(() => {
    first.to(1);
    second.to(1);
  }, [first, second]);
  return [first, second].map((s, i) => (
    <Animated.Image
      key={i} source={WAVE} fadeDuration={0}
      style={[styles.wave, {
        opacity: s.value.interpolate({ inputRange: [0, 0.05, 0.45, 0.85], outputRange: [0, 1, 0.8, 0], extrapolate: 'clamp' }),
        transform: [{ rotate: i ? '47deg' : '0deg' }, { scale: s.value.interpolate({ inputRange: [0, 1], outputRange: [0.08, i ? 1.5 : 2.1] }) }],
      }]}
    />
  ));
}

/** Round the clock, larger as it comes nearer, but never thicker: that is why it is drawn again and not scaled. */
function Ring({ walk, still }: { walk: Spring; still: boolean }) {
  const t = useFrames(!still, 30);
  const w = walk.now().x * (7 / WALK_END); // the design counts seven steps
  const r = 34 + w * 13;
  const o = Math.max(0, Math.min(1, 6 - w));
  const u = (t * 0.9) % 1;
  const circle = (radius: number, border: number, opacity: number) => (
    <View
      style={{
        position: 'absolute', left: -radius, top: -radius, width: 2 * radius, height: 2 * radius, borderRadius: radius, borderWidth: border, borderColor: K.orange, opacity,
      }}
    />
  );
  return (
    <>
      {circle(r, 3, o)}
      {still ? null : circle(r * (1 + u * 0.7), 1.6, o * (1 - u))}
    </>
  );
}

const styles = StyleSheet.create({
  stage: { position: 'absolute', left: 0, top: 0, width: STAGE.w, height: STAGE.h },
  stageFill: { position: 'absolute', left: 0, top: 0, width: STAGE.w, height: STAGE.h },
  fill: { width: '100%', height: '100%' },
  picture: { position: 'absolute', left: 0, top: 0, ...PICTURE },
  dark: { position: 'absolute', left: 0, top: -300, right: 0, bottom: -300, backgroundColor: DARK },
  box: { position: 'absolute', left: 0, top: 0, width: POOL, height: POOL, overflow: 'hidden' },
  point: { position: 'absolute', left: 0, top: 0, width: 0, height: 0 },
  wave: { position: 'absolute', left: -WAVE_SIZE / 2, top: -WAVE_SIZE / 2, width: WAVE_SIZE, height: WAVE_SIZE, tintColor: K.orange },
});
