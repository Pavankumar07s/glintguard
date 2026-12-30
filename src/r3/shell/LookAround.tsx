import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { INSIDE } from '../data/copy';
import { RoundButton } from '../parts/Buttons';
import { EdgeArrow } from '../parts/EdgeArrow';
import { Glass } from '../parts/Glass';
import { Press } from '../parts/Press';
import { Txt } from '../parts/Txt';
import { useAwake } from '../scan/useCamera';
import { turnTo } from '../springMath';
import { useSpring, useSpringTo } from '../springs';
import { S, Z } from '../tokens';
import { FloorWords } from './FloorWords';
import { type FloorLine, type Look, type LookStore, outOfView, quarter } from './roomLook';
import type { StageMarker } from './stage';
import { useScreenReader } from './useFade';

/** Its buttons go back to being quiet after this. */
const AWAKE_MS = 3000;
const QUIET = 0.4;

const motionOf = (l: Look | null) => l?.motion ?? 'on';

/**
 * Over the room while the phone is the window: a cross, "Centre", and an arrow to the chosen mark when it is out of view. The
 * picture and the sensor are in the native view. `wake` changes when the picture was tapped.
 */
export function LookAround({ look, chosen, size, hint, floor, wake, onCentre, onResume, onClose }: {
  look: LookStore; chosen: StageMarker | null; size: { width: number; height: number };
  /** "Move the phone to look around." for 3 s */
  hint: boolean;
  /** why there is no floor to look down on */
  floor: FloorLine;
  wake: number; onCentre: () => void; onResume: () => void; onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const reader = useScreenReader();
  const motion = useSyncExternalStore(look.subscribe, () => motionOf(look.get()));
  useAwake(motion !== 'paused'); // turning the phone is no touch, and the screen would go off in the middle of it

  // Awake for a moment after it opened and after every tap
  const [quiet, setQuiet] = useState<number | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQuiet(wake), AWAKE_MS);
    return () => clearTimeout(t);
  }, [wake]);
  const [started, setStarted] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setStarted(true), AWAKE_MS);
    return () => clearTimeout(t);
  }, []);
  const loud = quiet !== wake || reader || motion === 'paused';
  const seen = useSpringTo(loud ? 1 : QUIET, 'mo');
  const fade = seen.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' });

  // The page stays upright; the two buttons turn with the phone
  const [held, setHeld] = useState(0);
  useEffect(() => look.subscribe(() => {
    const l = look.get();
    if (l) setHeld((was) => quarter(l.roll, was));
  }), [look]);
  const turned = useSpring(0, 'mo');
  useEffect(() => {
    const to = turned.target() + turnTo(turned.target(), -held);
    if (to !== turned.target()) turned.to(to);
  }, [held, turned]);
  const upright = useMemo(() => ({
    transform: [{ rotate: turned.value.interpolate({ inputRange: [-360, 360], outputRange: ['-360deg', '360deg'] }) }],
  }), [turned]);

  const dark = useSyncExternalStore(look.subscribe, look.dark);
  const words = motion === 'flat' ? INSIDE.holdUp : dark ? INSIDE.dark : hint && !started && motion !== 'paused' ? INSIDE.move : null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {chosen ? <Way look={look} mark={chosen} size={size} held={held} /> : null}
      <Animated.View style={[styles.close, { top: insets.top + 12, opacity: fade }]}>
        <RoundButton label={INSIDE.stop} sound="off" onPress={onClose} icon="close" turn={upright} />
      </Animated.View>
      <View pointerEvents="box-none" style={[styles.low, { bottom: insets.bottom + 40 }]}>
        {words ? <Txt t="spoken" center accessibilityLiveRegion="polite" style={styles.words}>{words}</Txt> : floor ? <FloorWords key={floor} line={floor} /> : null}
        {motion === 'paused' ? (
          <Press label={INSIDE.paused} onPress={onResume} style={styles.pill}>
            <Glass radius={Z.minTouch / 2} style={StyleSheet.absoluteFill} />
            <Txt t="chip" accessibilityLiveRegion="polite">{INSIDE.paused}</Txt>
          </Press>
        ) : (
          <Animated.View style={[{ opacity: fade }, upright]}>
            <Press label={INSIDE.centre} sound="tick" onPress={onCentre} style={styles.pill}>
              <Glass radius={Z.minTouch / 2} style={StyleSheet.absoluteFill} />
              <Txt t="chip">{INSIDE.centre}</Txt>
            </Press>
          </Animated.View>
        )}
      </View>
    </View>
  );
}

/** Which way the chosen mark is. With the phone on its side the arrow comes from the side that is left or right then. */
function Way({ look, mark, size, held }: { look: LookStore; mark: StageMarker; size: { width: number; height: number }; held: number }) {
  const { width: w, height: h } = size;
  const side = Math.abs(held) === 90;
  const turn = () => {
    const l = look.get();
    return l ? outOfView(mark, l, h / Math.max(1, w), side) : null;
  };
  const shown = useSyncExternalStore(look.subscribe, () => turn() !== null);
  // While it leaves it goes on pointing where it pointed
  const way = () => {
    const l = look.get();
    return l ? turnTo(l.rel, mark.rel) : 0;
  };
  const box = side ? { width: h, height: w, left: (w - h) / 2, top: (h - w) / 2 } : { width: w, height: h, left: 0, top: 0 };
  return (
    <View pointerEvents="none" style={[styles.way, box, { transform: [{ rotate: `${-held}deg` }] }]}>
      <EdgeArrow shown={shown} turn={way} tone={mark.state === 'unsure' ? 'amber' : mark.state === 'unseen' || mark.state === 'fine' ? 'green' : 'orange'} />
    </View>
  );
}

const styles = StyleSheet.create({
  close: { position: 'absolute', left: S.side },
  low: { position: 'absolute', left: 24, right: 24, alignItems: 'center', gap: 16 },
  words: { textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 12 },
  pill: { minHeight: Z.minTouch, minWidth: 104, paddingHorizontal: 22, alignItems: 'center', justifyContent: 'center' },
  way: { position: 'absolute' },
});
