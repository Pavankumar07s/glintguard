import { useEffect, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { COMMON, ONBOARDING } from '../../data/copy';
import { Logo, Press, RoundButton, Txt, useTextScale } from '../../parts';
import { fadeOf, usePresence, useSpring, useSpringTo } from '../../springs';
import { K } from '../../tokens';
import { hasBack, hasSkip, LAST, numberOf, type Step } from './steps';

const RADIUS = 20;
const ROUND = 2 * Math.PI * RADIUS;
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/** Back, how far it is, Skip. */
export function TopRow({ step, top, onBack, onSkip }: { step: Step; top: number; onBack: () => void; onSkip: () => void }) {
  const [here, isHere] = usePresence(step !== 'logo', 'cm');
  const [back, isBack] = usePresence(hasBack(step), 'cm');
  const [skip, isSkip] = usePresence(hasSkip(step), 'cm');
  // A small drawing that moves for half a second at a time: the length of a line can't run on the animation thread
  const way = useSpring(0, { stiffness: 70, damping: 15 }, { native: false });
  const n = numberOf(step);
  useEffect(() => {
    if (way.target() !== n / LAST) way.to(n / LAST);
  }, [n, way]);
  if (!isHere) return null;
  return (
    <Animated.View pointerEvents="box-none" style={[styles.top, { top, opacity: fadeOf(here) }]}>
      <View
        accessible accessibilityRole="progressbar" accessibilityLabel={ONBOARDING.label} accessibilityValue={{ min: 0, max: LAST, now: n }}
        style={styles.ring}
      >
        <Svg width={48} height={48} style={StyleSheet.absoluteFill} fill="none" strokeWidth={2.5}>
          <Circle cx={24} cy={24} r={RADIUS} stroke="rgba(255,255,255,0.2)" />
          <AnimatedCircle
            cx={24} cy={24} r={RADIUS} stroke={K.green} strokeLinecap="round" transform="rotate(-90 24 24)" strokeDasharray={[ROUND, ROUND]}
            strokeDashoffset={way.value.interpolate({ inputRange: [0, 1], outputRange: [ROUND, 0], extrapolate: 'clamp' })}
          />
        </Svg>
        <Logo size={24} />
      </View>
      {isBack ? (
        <Animated.View pointerEvents={hasBack(step) ? 'auto' : 'none'} style={[styles.back, { opacity: fadeOf(back) }]}>
          <RoundButton icon="back" label={COMMON.back} size={46} sound={null} onPress={onBack} />
        </Animated.View>
      ) : null}
      {isSkip ? (
        <Animated.View pointerEvents={hasSkip(step) ? 'auto' : 'none'} style={[styles.skip, { opacity: fadeOf(skip) }]}>
          <Press label={COMMON.skip} onPress={onSkip} sound="tick" style={styles.skipButton}>
            <Txt t="settingsRow" color="rgba(255,255,255,0.82)" maxFontSizeMultiplier={1.6}>{COMMON.skip}</Txt>
          </Press>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

/** "Show me", a small dark pill, becomes the green button over the whole width. Only this box changes size. */
export function GrowButton({ label, wide, shown, width, onPress }: { label: string | null; wide: boolean; shown: boolean; width: number; onPress: () => void }) {
  const scale = useTextScale();
  const small = Math.min(width, 128 * scale);
  const w = useSpring(small, 'obw', { native: false });
  const green = useSpring(wide ? 1 : 0, { stiffness: 160, damping: 24 }, { native: false });
  const [seen, isSeen] = usePresence(shown && label !== null, 'cm');
  useEffect(() => {
    const target = wide ? width : small;
    if (w.target() !== target) w.to(target);
    if (green.target() !== (wide ? 1 : 0)) green.to(wide ? 1 : 0);
  }, [green, small, w, wide, width]);
  const ink = wide ? K.onGreen : K.text;
  const [words, setWords] = useState(label ?? ''); // stay while it fades
  if (label && label !== words) setWords(label);
  const on = shown && label !== null;
  return (
    <Animated.View style={{ minHeight: 56, opacity: fadeOf(seen), alignItems: 'center' }} pointerEvents={on ? 'box-none' : 'none'}>
      {isSeen ? (
        <Animated.View
          importantForAccessibility={on ? 'auto' : 'no-hide-descendants'}
          style={[styles.button, {
            width: w.value,
            backgroundColor: green.value.interpolate({ inputRange: [0, 1], outputRange: ['rgba(40,50,46,0.86)', 'rgba(46,229,146,1)'], extrapolate: 'clamp' }),
          }]}
        >
          <Press label={words} onPress={() => { if (on) onPress(); }} style={styles.press}>
            <Txt t="mainButton" center color={ink}>{words}</Txt>
          </Press>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

const FADE = 170;
/** The picture gets dark towards the words, so they can be read over anything. Drawn once and slid. */
export function Shade({ words, height, width }: { words: number; height: number; width: number }) {
  const y = useSpringTo(words, 'pnH');
  return (
    <Animated.View pointerEvents="none" style={[styles.shade, { height: height + FADE, transform: [{ translateY: Animated.add(y.value, -FADE + 14) }] }]}>
      <Svg width={width} height={FADE}>
        <Defs>
          <LinearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
            {[[0, 0], [0.35, 0.2], [0.7, 0.68], [1, 0.93]].map(([at, o]) => <Stop key={at} offset={at} stopColor={K.night} stopOpacity={o} />)}
          </LinearGradient>
        </Defs>
        <Rect width={width} height={FADE} fill="url(#shade)" />
      </Svg>
      <View style={styles.solid} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  top: { position: 'absolute', left: 0, right: 0, height: 48, alignItems: 'center' },
  ring: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  back: { position: 'absolute', left: 16, top: 1 },
  skip: { position: 'absolute', right: 6, top: 0 },
  skipButton: { minHeight: 48, minWidth: 56, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  button: { minHeight: 56, borderRadius: 28, overflow: 'hidden' },
  press: { flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 12 },
  shade: { position: 'absolute', left: 0, right: 0, top: 0 },
  solid: { flex: 1, backgroundColor: K.night, opacity: 0.93 },
});
