import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { Logo } from '../../parts';
import { fadeOf, type Spring, useSpring } from '../../springs';
import { K } from '../../tokens';
import { LOGO } from './steps';

const SIZE = 108;
/** The slit's tilt, from upright. */
const TILT = '25.08deg';
/** Longer and wider than any phone's diagonal. */
const FAR = 1700;
const LINE = 1900;
/** dp each half goes, so that both are off the screen. */
const APART = 640;
const SLIDE = 190;

/**
 * 001. Both halves of the dark screen, each with its half of the logo. `open` 0 = closed, 1 = gone. The scene behind them is
 * already there. Nothing to press, so TalkBack hears nothing until the first words.
 */
export function LogoOpen({ open, still, width, height }: { open: Spring; still: boolean; width: number; height: number }) {
  const [clock] = useState(() => new Animated.Value(still ? 1 : 0));
  const light = useSpring(0, 'gl');
  useEffect(() => {
    if (still) {
      clock.setValue(1);
      return;
    }
    // The halves come to rest against each other: a fall, not a spring that would push one through the other
    const meet = Animated.timing(clock, { toValue: 1, delay: LOGO.meetAt, duration: 750, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    meet.start();
    const t = setTimeout(() => light.to(1), LOGO.lightAt);
    return () => {
      meet.stop();
      clearTimeout(t);
    };
  }, [clock, light, still]);

  const move = open.value.interpolate({ inputRange: [0, 1], outputRange: [0, APART] });
  const slide = clock.interpolate({ inputRange: [0, 1], outputRange: [SLIDE, 0] });
  const cy = height * 0.4366;
  const beam = Animated.multiply(fadeOf(light), open.value.interpolate({ inputRange: [0, 0.5], outputRange: [0.85, 0], extrapolate: 'clamp' }));
  const long = light.value.interpolate({ inputRange: [0, 1], outputRange: [0.05, 1] });
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      <View style={[styles.point, { left: width / 2, top: cy, transform: [{ rotate: TILT }] }]}>
        {([-1, 1] as const).map((side) => (
          <Animated.View key={side} style={[styles.point, { transform: [{ translateX: Animated.multiply(move, side) }] }]}>
            {/* 1 dp over the middle, so no line of the room shows between them */}
            <View style={[styles.half, side < 0 ? { left: 1 - FAR } : { left: -1 }]} />
            <Animated.View style={[styles.beam, { opacity: beam, transform: [{ scaleY: long }] }]}>
              <Beam />
            </Animated.View>
          </Animated.View>
        ))}
      </View>
      <Animated.View
        style={[styles.logo, {
          left: (width - SIZE) / 2, top: cy - SIZE / 2,
          opacity: Animated.multiply(
            clock.interpolate({ inputRange: [0, 0.5], outputRange: [0, 1], extrapolate: 'clamp' }),
            open.value.interpolate({ inputRange: [0, 0.2], outputRange: [1, 0], extrapolate: 'clamp' }),
          ),
        }]}
      >
        <Logo size={SIZE} part={move} slide={slide} />
      </Animated.View>
    </View>
  );
}

function Beam() {
  return (
    <Svg width={2} height={LINE}>
      <Defs>
        <LinearGradient id="beam" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={K.green} stopOpacity={0} />
          <Stop offset="0.5" stopColor="#D2FFEA" stopOpacity={1} />
          <Stop offset="1" stopColor={K.green} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Rect width={2} height={LINE} fill="url(#beam)" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  point: { position: 'absolute', left: 0, top: 0, width: 0, height: 0 },
  half: { position: 'absolute', top: -FAR, width: FAR, height: 2 * FAR, backgroundColor: K.night },
  beam: { position: 'absolute', left: -1, top: -LINE / 2, width: 2, height: LINE },
  logo: { position: 'absolute', width: SIZE, height: SIZE },
});
