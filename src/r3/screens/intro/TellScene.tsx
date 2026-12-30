import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { VoiceShape } from '../../parts';
import { Caption, type Line } from '../../shell';
import { fadeOf, usePresence, useSpringTo } from '../../springs';
import { K } from '../../tokens';
import type { Told } from './steps';

const BALL = 108;
const ROUND = 1800;

/**
 * 007. Quietly: a ball that buzzes, with waves you feel. Out loud: the voice shape, and under it the words it says.
 * `played` goes up with every choice, and starts the buzz again.
 */
export function TellScene({ told, played, line, x, y, size, still, running }: {
  told: Told; played: number; line: Line | null; x: number; y: number; size: number; still: boolean; running: boolean;
}) {
  const [quiet, hasQuiet] = usePresence(told === 'quiet', 'st_');
  const [loud, hasLoud] = usePresence(told === 'loud', 'st_');
  const height = useSpringTo(y, 'pnH');
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[styles.point, { left: x, transform: [{ translateY: height.value }, { scale: size }] }]} importantForAccessibility="no-hide-descendants">
        {hasQuiet ? <Animated.View style={[styles.point, { opacity: fadeOf(quiet) }]}><Buzz key={played} still={still} running={running} /></Animated.View> : null}
        {hasLoud ? (
          <Animated.View style={[styles.voice, { opacity: fadeOf(loud), transform: [{ scale: loud.value }] }]}>
            <Voice key={line?.n ?? 0} talks={told === 'loud' && line !== null} />
          </Animated.View>
        ) : null}
      </Animated.View>
      {/* It has its own way of being read out */}
      <Caption line={told === 'loud' ? line : null} style={[styles.caption, { top: y + 78 * size }]} />
    </View>
  );
}

/** About as long as the sentence is. */
const SENTENCE = 2000;
function Voice({ talks }: { talks: boolean }) {
  const [talking, setTalking] = useState(talks);
  useEffect(() => {
    const t = setTimeout(() => setTalking(false), SENTENCE);
    return () => clearTimeout(t);
  }, []);
  return <VoiceShape voice={talking ? 'talk' : 'quiet'} size={60} />;
}

const ARCS = [0, 1, 2];
function Buzz({ still, running }: { still: boolean; running: boolean }) {
  const [t] = useState(() => new Animated.Value(still ? 0.35 : 0));
  useEffect(() => {
    if (still || !running) return;
    // The rhythm of a buzz: the same every time, so a clock and not a spring
    const loop = Animated.loop(Animated.timing(t, { toValue: ROUND / 750, duration: ROUND, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => {
      loop.stop();
      t.setValue(0);
    };
  }, [running, still, t]);
  // 14 shakes in the first half second, smaller and smaller
  const at = Array.from({ length: 29 }, (_, i) => (i / 28) * 0.7);
  const shake = t.interpolate({ inputRange: at, outputRange: at.map((u, i) => (i % 2 ? 1 : -1) * 2.6 * (0.7 - u)), extrapolate: 'clamp' });
  return (
    <>
      {ARCS.map((i) => {
        const peak = (0.2 + i * 0.25) / 1.5;
        const half = 1 / 1.7 / 1.5;
        const r = 82 + i * 19;
        const [dx, dy] = [r * Math.cos(0.5), r * Math.sin(0.5)];
        return (
          <Animated.View
            key={i}
            style={[styles.arcs, { opacity: t.interpolate({ inputRange: [peak - half, peak, peak + half], outputRange: [0, 1, 0], extrapolate: 'clamp' }) }]}
          >
            <Svg width={260} height={130} viewBox="-130 -65 260 130" fill="none" stroke={K.green} strokeWidth={5} strokeLinecap="round">
              <Path d={`M${dx} ${-dy}A${r} ${r} 0 0 1 ${dx} ${dy}`} />
              <Path d={`M${-dx} ${-dy}A${r} ${r} 0 0 0 ${-dx} ${dy}`} />
            </Svg>
          </Animated.View>
        );
      })}
      <Animated.View style={[styles.ball, { transform: still ? [] : [{ translateX: shake }] }]}>
        <Svg width={BALL} height={BALL}>
          <Defs>
            <LinearGradient id="ball" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#4FD99B" />
              <Stop offset="0.3" stopColor="#28B877" />
              <Stop offset="1" stopColor="#1C7F55" />
            </LinearGradient>
          </Defs>
          <Rect width={BALL} height={BALL} rx={BALL / 2} fill="url(#ball)" />
        </Svg>
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  point: { position: 'absolute', left: 0, top: 0, width: 0, height: 0 },
  // VoiceShape draws in a box of 176 / 68 times its size, so that the drops can fly
  voice: { position: 'absolute', left: -(176 * 60) / 68, top: -(176 * 60) / 68 - 14 },
  arcs: { position: 'absolute', left: -130, top: -65 },
  ball: { position: 'absolute', left: -BALL / 2, top: -BALL / 2, width: BALL, height: BALL },
  caption: { position: 'absolute', left: 40, right: 40, minHeight: 26 },
});
