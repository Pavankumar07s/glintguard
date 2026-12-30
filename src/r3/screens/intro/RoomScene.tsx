import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Ellipse, Path } from 'react-native-svg';

import { GlintRoomView, type RoomProjectEvent } from '@glint';

import { Icon, Txt } from '../../parts';
import { fx } from '../../fx';
import { fadeOf, usePresence, useSpring, useSpringTo } from '../../springs';
import { K } from '../../tokens';
import { FLOOR_DOTS, RING_RADIUS, ROOM_MARKERS, roomPlace, type RoomStep, SPOTS_3D } from './scene';
import { RING_CLOSED, ROOM_AFTER, SPOTS_AT, type Step } from './steps';

const POSE: Partial<Record<Step, RoomStep>> = { spots: 'spots', phone: 'phone', tell: 'phone', where: 'where' };
const ALL = SPOTS_AT.length;

/** Where the spots are on the screen, moved without rendering anything: this comes 30 times a second. */
function createPlaces() {
  const places = new Map(ROOM_MARKERS.map((m) => [m.id, new Animated.ValueXY({ x: 0, y: 0 })]));
  return (id: string) => places.get(id) as Animated.ValueXY;
}

/**
 * 005, 006 and 008. The sample room, in the one place where the app may show it (ROUND3 decision 6). It is opened while the
 * lens is still being read about, comes out of the lens, and stays until the end. If it can't be opened, the words and the
 * buttons carry on without it.
 */
export function RoomScene({ step, forwards, screen, picture, still, running }: {
  step: Step;
  /** came here with Continue, not with back */
  forwards: boolean;
  screen: { w: number; h: number; top: number; words: number };
  picture: 'bedroom' | 'changing-room';
  still: boolean; running: boolean;
}) {
  const pose = roomPlace(POSE[step] ?? 'spots', screen);
  const wanted = POSE[step] !== undefined;
  const [out, setOut] = useState(false); // of the lens
  const [ready, setReady] = useState(false);
  const [placed, setPlaced] = useState(false);
  const [count, setCount] = useState(0); // spots shown, then the find
  const [placeOf] = useState(createPlaces);
  if (!wanted && (out || count > 0)) {
    setOut(false);
    setCount(0);
  }

  const grow = useSpring(0.2, { stiffness: 16, damping: 7.4 });
  useEffect(() => {
    if (!wanted) return;
    grow.jump(0.2);
    const t = setTimeout(() => {
      setOut(true);
      grow.to(1);
      fx('build');
    }, still ? 0 : ROOM_AFTER);
    return () => clearTimeout(t);
  }, [grow, still, wanted]);
  const seen = useSpringTo(out && ready && step !== 'tell' ? 1 : 0, 'tor');

  // Never quite 0: Android may leave out a view nobody can see, and then the room would never be opened
  const faint = seen.value.interpolate({ inputRange: [0, 1], outputRange: [0.01, 1], extrapolate: 'clamp' });

  // ---- the full turn, one more place and the find: once, then they stay ----
  const since = useRef(0); // Continue was pressed
  useEffect(() => {
    if (wanted) since.current = performance.now();
  }, [wanted]);
  const play = step === 'spots' && out && placed && running;
  const atOnce = still || !forwards;
  useEffect(() => {
    if (!play || atOnce) return;
    // A room that took long to open still comes first
    const gone = performance.now() - since.current;
    const late = Math.max(0, gone + 900 - SPOTS_AT[0]);
    const timers = SPOTS_AT.map((at, i) => setTimeout(() => {
      setCount((n) => Math.max(n, i + 1));
      fx(i < SPOTS_3D.length ? 'drop' : 'found');
    }, Math.max(0, at + late - gone)));
    return () => timers.forEach(clearTimeout);
  }, [atOnce, play]);
  const shown = play && atOnce ? ALL : count;

  const project = ({ points }: RoomProjectEvent) => {
    for (const p of points) placeOf(p.id)?.setValue({ x: p.x, y: p.y });
    if (points.length > 0 && !placed) setPlaced(true);
  };
  const [spots, hasSpots] = usePresence(step === 'spots' && placed, 'tor');
  // The ring fades where it closed, while the words of the next step already move the room
  const [ring, hasRing] = usePresence(step === 'phone', 'cm');
  const [ringAt, setRingAt] = useState({ x: screen.w / 2, y: pose.centreY, size: pose.size });
  if (step === 'phone' && (ringAt.x !== screen.w / 2 || ringAt.y !== pose.centreY || ringAt.size !== pose.size)) {
    setRingAt({ x: screen.w / 2, y: pose.centreY, size: pose.size });
  }
  const dy = pose.centreY - screen.h / 2;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={step === 'spots' || step === 'phone' || step === 'where' ? 'box-none' : 'none'} importantForAccessibility="no-hide-descendants">
      <Animated.View
        pointerEvents="box-none"
        style={[StyleSheet.absoluteFill, { opacity: faint, transform: [{ translateY: dy }, { scale: grow.value }, { translateY: -dy }] }]}
      >
        <GlintRoomView
          style={StyleSheet.absoluteFill}
          source={ROOMS[picture]}
          yaw={pose.yaw} pitch={pose.pitch} distance={pose.distance} centreY={pose.centreY}
          reveal={out ? 1 : 0}
          markers={picture === 'bedroom' ? ROOM_MARKERS : null}
          still={still}
          onProject={(e) => project(e.nativeEvent)}
          onRoomState={(e) => setReady(e.nativeEvent.state === 'ready')}
        />
        {hasSpots ? (
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: fadeOf(spots) }]}>
            {FLOOR_DOTS.map((d) => <At key={d.id} place={placeOf(d.id)}><Dot shown={shown >= 2} order={Number(d.id.slice(1))} /></At>)}
            {SPOTS_3D.map((_, i) => <At key={i} place={placeOf(`s${i}`)}>{shown > i ? <Spot n={i + 1} sweep={!atOnce} /> : null}</At>)}
            <At place={placeOf('lens')}>{shown >= ALL ? <Find still={still} /> : null}</At>
          </Animated.View>
        ) : null}
      </Animated.View>
      {hasRing ? (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: fadeOf(ring) }]}>
          <ClosingRing {...ringAt} still={still} running={running} />
        </Animated.View>
      ) : null}
    </View>
  );
}
const ROOMS = { bedroom: { kind: 'asset', name: 'bedroom' }, 'changing-room': { kind: 'asset', name: 'changing-room' } } as const;

function At({ place, children }: { place: Animated.ValueXY; children: ReactNode }) {
  return <Animated.View style={[styles.point, { transform: place.getTranslateTransform() }]}>{children}</Animated.View>;
}

function Dot({ shown, order }: { shown: boolean; order: number }) {
  const s = useSpring(0, 'pv');
  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => s.to(1), order * 60);
    return () => clearTimeout(t);
  }, [order, s, shown]);
  return <Animated.View style={[styles.dot, { opacity: fadeOf(s) }]} />;
}

const SWEEP = 230;
/** The floor as it looks from 56 degrees above. */
const FLAT = 0.83;
/** A slice of `deg` degrees that ends at 12 o'clock. */
const wedge = (deg: number, r: number) => {
  const a = (deg * Math.PI) / 180;
  return `M0 0L0 ${-r}A${r} ${r} 0 0 0 ${(-r * Math.sin(a)).toFixed(1)} ${(-r * Math.cos(a)).toFixed(1)}Z`;
};

/** A place to stand: the number, and one look all the way round. */
function Spot({ n, sweep }: { n: number; sweep: boolean }) {
  const pop = useSpring(0, 'mnu');
  const [turn] = useState(() => new Animated.Value(0));
  useEffect(() => {
    pop.to(1);
    if (!sweep) return;
    const run = Animated.timing(turn, { toValue: 1, duration: 1150, easing: Easing.inOut(Easing.cubic), useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [pop, sweep, turn]);
  return (
    <>
      {sweep ? (
        <Animated.View
          style={[styles.sweep, {
            opacity: turn.interpolate({ inputRange: [0, 0.1, 0.85, 1], outputRange: [0, 1, 1, 0] }),
            transform: [{ scaleY: FLAT }, { rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['190deg', '550deg'] }) }],
          }]}
        >
          <Svg width={SWEEP} height={SWEEP} viewBox={`${-SWEEP / 2} ${-SWEEP / 2} ${SWEEP} ${SWEEP}`}>
            {[[70, 0.14], [45, 0.14], [20, 0.2]].map(([deg, o]) => <Path key={deg} d={wedge(deg, SWEEP / 2 - 2)} fill={K.green} fillOpacity={o} />)}
          </Svg>
        </Animated.View>
      ) : null}
      <Animated.View style={[styles.spot, { opacity: fadeOf(pop), transform: [{ scale: pop.value }] }]}>
        <Svg width={54} height={34} style={styles.halo}><Ellipse cx={27} cy={17} rx={26} ry={16} fill={K.green} fillOpacity={0.28} /></Svg>
        <View style={styles.disc}><Txt t="barTitle" center color={K.onGreen} maxFontSizeMultiplier={1}>{n}</Txt></View>
      </Animated.View>
    </>
  );
}

function Find({ still }: { still: boolean }) {
  const pop = useSpring(0, 'mnu');
  const [wave] = useState(() => new Animated.Value(0));
  useEffect(() => {
    pop.to(1);
    if (still) return;
    const loop = Animated.loop(Animated.timing(wave, { toValue: 1, duration: 1670, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [pop, still, wave]);
  return (
    <>
      {still ? null : (
        <Animated.View
          style={[styles.wave, {
            opacity: wave.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
            transform: [{ scale: wave.interpolate({ inputRange: [0, 1], outputRange: [15 / 39, 1] }) }],
          }]}
        />
      )}
      <Animated.View style={[styles.find, { opacity: fadeOf(pop), transform: [{ scale: pop.value }] }]}>
        {/* "Not sure", as in the practice room: a scan of a room never says more (ROUND3 decision 2) */}
        <Icon name="sign-unsure" size={21} color={K.onAmber} />
      </Animated.View>
    </>
  );
}

const LINE = 5;
const BOX = 2 * RING_RADIUS + LINE;
/** Each drop has its own way, speed and start (design logic: 22 of them; 14 look the same and cost less). */
const DROPS = Array.from({ length: 14 }, (_, i) => ({
  angle: (i * 137.5) % 360, ms: Math.round(1000 / (0.16 + 0.05 * (i % 4))), start: (i * 0.618) % 1, size: 5.2 + (i % 3) * 1.6,
}));

/**
 * 006. The ring closes from the bottom up on both sides, and what tries to leave the room bounces off it. Each half is a half
 * circle that turns into its own half of the box, so nothing has to be drawn again.
 */
function ClosingRing({ x, y, size, still, running }: { x: number; y: number; size: number; still: boolean; running: boolean }) {
  const close = useSpring(0, { stiffness: 14, damping: 7 });
  const bump = useSpring(0, 'orb');
  useEffect(() => {
    close.to(1);
    if (still) {
      fx('arrive', { about: 'other' });
      return;
    }
    const t = setTimeout(() => {
      fx('arrive', { about: 'other' });
      bump.jump(1);
      bump.to(0);
    }, RING_CLOSED);
    return () => clearTimeout(t);
  }, [bump, close, still]);
  const turn = (side: 1 | -1) => close.value.interpolate({ inputRange: [0, 1], outputRange: [`${side * 180}deg`, '0deg'], extrapolate: 'clamp' });
  return (
    <View pointerEvents="none" style={[styles.point, { left: x, top: y, transform: [{ scale: size }] }]}>
      <Animated.View style={[styles.ringBox, { transform: [{ scale: bump.value.interpolate({ inputRange: [-1, 1], outputRange: [1 - 5 / RING_RADIUS, 1 + 5 / RING_RADIUS] }) }] }]}>
        <View style={[styles.circle, { borderColor: 'rgba(255,255,255,0.10)' }]} />
        {([1, -1] as const).map((side) => (
          <View key={side} style={[styles.half, side === 1 ? { left: BOX / 2 } : { left: 0 }]}>
            <Animated.View style={[styles.turning, { left: side === 1 ? -BOX / 2 : 0, transform: [{ rotate: turn(side) }] }]}>
              <View style={[styles.half, side === 1 ? { left: BOX / 2 } : { left: 0 }]}>
                <View style={[styles.circle, { left: side === 1 ? -BOX / 2 : 0, borderColor: K.green }]} />
              </View>
            </Animated.View>
          </View>
        ))}
        {still ? null : DROPS.map((d, i) => <Drop key={i} {...d} running={running} />)}
      </Animated.View>
    </View>
  );
}

function Drop({ angle, ms, start, size, running }: (typeof DROPS)[number] & { running: boolean }) {
  const [p] = useState(() => new Animated.Value(start));
  useEffect(() => {
    if (!running) return;
    // One rest of the way, then round and round: a drop that never arrives isn't a spring
    let loop: Animated.CompositeAnimation | null = null;
    p.setValue(start);
    const first = Animated.timing(p, { toValue: 1, duration: ms * (1 - start), easing: Easing.linear, useNativeDriver: true });
    first.start(({ finished }) => {
      if (!finished) return;
      p.setValue(0);
      loop = Animated.loop(Animated.timing(p, { toValue: 1, duration: ms, easing: Easing.linear, useNativeDriver: true }));
      loop.start();
    });
    return () => {
      first.stop();
      loop?.stop();
    };
  }, [ms, p, running, start]);
  const v = useMemo(() => {
    const inputRange = Array.from({ length: 13 }, (_, i) => i / 12);
    const way = (q: number) => {
      const out = q < 0.62 ? q / 0.62 : 1 - ((q - 0.62) / 0.38) * 0.3;
      return 74 + (RING_RADIUS - 82) * (1 - (1 - out) ** 2);
    };
    return {
      out: p.interpolate({ inputRange, outputRange: inputRange.map(way) }),
      seen: p.interpolate({ inputRange, outputRange: inputRange.map((q) => Math.sin(Math.PI * q) * 0.9) }),
    };
  }, [p]);
  return (
    <View style={[styles.point, { left: BOX / 2, top: BOX / 2, transform: [{ rotate: `${angle}deg` }] }]}>
      <Animated.View
        style={{ position: 'absolute', left: -size / 2, top: -size / 2, width: size, height: size, borderRadius: size / 2, backgroundColor: K.green, opacity: v.seen, transform: [{ translateX: v.out }] }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  point: { position: 'absolute', left: 0, top: 0, width: 0, height: 0 },
  dot: { position: 'absolute', left: -1.25, top: -5.25, width: 2.5, height: 2.5, borderRadius: 1.25, backgroundColor: 'rgba(255,255,255,0.8)' },
  sweep: { position: 'absolute', left: -SWEEP / 2, top: -SWEEP / 2, width: SWEEP, height: SWEEP },
  spot: { position: 'absolute', left: -27, top: -17, width: 54, height: 34, alignItems: 'center' },
  halo: { position: 'absolute', left: 0, top: 0 },
  disc: { width: 30, height: 30, borderRadius: 15, marginTop: -2, backgroundColor: K.green, alignItems: 'center', justifyContent: 'center' },
  wave: { position: 'absolute', left: -39, top: -39, width: 78, height: 78, borderRadius: 39, borderWidth: 2, borderColor: K.amber },
  find: {
    position: 'absolute', left: -16, top: -16, width: 32, height: 32, borderRadius: 16, backgroundColor: K.amber, borderWidth: 2.4, borderColor: '#FFFFFF',
    alignItems: 'center', justifyContent: 'center',
  },
  ringBox: { position: 'absolute', left: -BOX / 2, top: -BOX / 2, width: BOX, height: BOX },
  half: { position: 'absolute', top: 0, width: BOX / 2, height: BOX, overflow: 'hidden' },
  turning: { position: 'absolute', top: 0, width: BOX, height: BOX },
  circle: { position: 'absolute', left: 0, top: 0, width: BOX, height: BOX, borderRadius: BOX / 2, borderWidth: LINE },
});
