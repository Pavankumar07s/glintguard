import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';

import { Txt } from '../../parts';
import { useReducedMotion } from '../../springs';

const WORD_S = 0.42;
const APART_S = 0.055;
/** Ease-out cubic, as points for the animation thread. */
const EASE = [0, 0.25, 0.5, 0.75, 1];

/**
 * The title, word by word, then the text. Give it a new `key` for new words. TalkBack is told both as they come: Android reads
 * a live region only when it was there before its words, and these are new in every step. `next`: the button to say after them.
 */
export function Words({ title, text, after, next }: { title: string; text: string; /** ms */ after: number; next?: string }) {
  const still = useReducedMotion();
  const words = title.split(' ');
  const textAt = words.length * APART_S + 0.12;
  const end = textAt + WORD_S;
  const [clock] = useState(() => new Animated.Value(0)); // seconds
  const [here, setHere] = useState(after === 0);
  const told = useRef(false);
  useEffect(() => {
    const show = setTimeout(() => {
      setHere(true);
      if (told.current) return; // "Remove animations" was changed meanwhile
      told.current = true;
      AccessibilityInfo.announceForAccessibility([/[.?!]$/.test(title) ? title : `${title}.`, text, next].filter(Boolean).join(' '));
    }, after);
    if (still) return () => clearTimeout(show);
    // A clock, not a movement: each word reads its own moment from it
    const run = Animated.timing(clock, { toValue: end, delay: after, duration: end * 1000, easing: Easing.linear, useNativeDriver: true });
    run.start();
    return () => {
      clearTimeout(show);
      run.stop();
    };
  }, [after, clock, end, next, still, text, title]);

  const rise = (at: number) => {
    if (still) return { opacity: here ? 1 : 0 };
    const inputRange = EASE.map((t) => at + t * WORD_S);
    const eased = (from: number, to: number) => EASE.map((t) => to + (from - to) * (1 - t) ** 3);
    return {
      opacity: clock.interpolate({ inputRange, outputRange: eased(0, 1), extrapolate: 'clamp' }),
      transform: [{ translateY: clock.interpolate({ inputRange, outputRange: eased(16, 0), extrapolate: 'clamp' }) }],
    };
  };
  return (
    <View style={styles.words}>
      <View
        accessible={here} accessibilityRole="header" accessibilityLabel={title} style={styles.title}
        importantForAccessibility={here ? 'yes' : 'no-hide-descendants'}
      >
        {words.map((w, i) => (
          <Animated.View key={i} style={[styles.word, rise(i * APART_S)]}><Txt t="onboardingTitle" center>{w}</Txt></Animated.View>
        ))}
      </View>
      <Animated.View style={[styles.text, rise(textAt)]} importantForAccessibility={here ? 'auto' : 'no-hide-descendants'}>
        <Txt t="onboardingText" center color="rgba(255,255,255,0.84)" textBreakStrategy="balanced">{text}</Txt>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  words: { alignItems: 'center', paddingHorizontal: 20 },
  title: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  word: { marginHorizontal: 4, maxWidth: '100%' },
  text: { marginTop: 9, maxWidth: 312 },
});
