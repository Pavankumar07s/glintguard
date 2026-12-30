import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';

import { stopFx } from '../fx';
import type { About } from '../fxRules';
import { Txt } from '../parts/Txt';
import { useReducedMotion } from '../springs';
import { K } from '../tokens';
import { sayAbout, stopTalking } from '../voice';
import { LINE_STAYS, WORD_IN, wordTimes } from './captionTiming';

/** A line on the screen. `n` goes up with every line, so the same words can be said twice. */
export type Line = { n: number; text: string; who: 'app' | 'you'; stay: boolean };

export type Captions = {
  /** Give it to <Caption line={...} />. */
  line: Line | null;
  /**
   * Shows the words, and says them if the settings let them be heard. `about` 'find' for anything that gives a find away.
   * `quiet`: what to show instead when it was not said aloud. `stay`: keep it until the next line. Matches the `say` effect
   * of the scan machine. Returns whether it was said aloud.
   */
  say: (text: string, about: About, options?: { quiet?: string; stay?: boolean }) => boolean;
  /** Only shows words, for example what the user said ('you', light green). */
  show: (text: string, options?: { who?: 'app' | 'you'; stay?: boolean }) => void;
  clear: () => void;
};

/** The words of one screen. When the screen goes away it stops talking. */
export function useCaptions(): Captions {
  const [line, setLine] = useState<Line | null>(null);
  const spoke = useRef(false);
  const show = useCallback<Captions['show']>((text, { who = 'app', stay = false } = {}) => {
    setLine((l) => ({ n: (l?.n ?? 0) + 1, text, who, stay }));
  }, []);
  const say = useCallback<Captions['say']>((text, about, { quiet, stay } = {}) => {
    const aloud = sayAbout(text, about);
    spoke.current ||= aloud;
    show(aloud ? text : (quiet ?? text), { stay });
    return aloud;
  }, [show]);
  const clear = useCallback(() => setLine(null), []);
  useEffect(() => () => {
    if (!spoke.current) return;
    stopTalking();
    stopFx();
  }, []);
  return useMemo(() => ({ line, say, show, clear }), [line, say, show, clear]);
}

/**
 * The spoken words over the camera or a scene, word by word, then gone 1.5 s after the last one. With "Remove animations"
 * the whole line is there at once. Place it with `style`; over the camera it sits 190 from the bottom, 40 from the sides.
 */
export function Caption({ line, style }: { line: Line | null; style?: StyleProp<ViewStyle> }) {
  return (
    <View pointerEvents="none" style={style} accessibilityLiveRegion="polite">
      {line ? <Words key={line.n} line={line} /> : null}
    </View>
  );
}

function Words({ line }: { line: Line }) {
  const still = useReducedMotion();
  const { words, end } = useMemo(() => wordTimes(line.text), [line.text]);
  const [clock] = useState(() => new Animated.Value(0)); // seconds since the line began
  const [gone, setGone] = useState(false);
  const last = end + WORD_IN;

  useEffect(() => {
    if (still) {
      clock.setValue(last);
      return;
    }
    // A clock, not a movement: each word reads its own moment from it
    const run = Animated.timing(clock, { toValue: last, duration: last * 1000, easing: Easing.linear, useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [clock, last, still]);

  useEffect(() => {
    if (line.stay) return;
    const t = setTimeout(() => setGone(true), (end + LINE_STAYS) * 1000);
    return () => clearTimeout(t);
  }, [end, line.stay]);

  if (gone) return null;
  return (
    <View accessible accessibilityLabel={line.text} style={styles.line}>
      {words.map((w, i) => {
        const range = { inputRange: [w.at, w.at + WORD_IN], extrapolate: 'clamp' as const };
        return (
          <Animated.View
            key={i}
            style={[styles.word, still ? null : {
              opacity: clock.interpolate({ ...range, outputRange: [0, 1] }),
              transform: [{ translateY: clock.interpolate({ ...range, outputRange: [9, 0] }) }],
            }]}
          >
            <Txt t="spoken" center color={line.who === 'you' ? K.mintLight : K.text} style={styles.shadow}>{w.text}</Txt>
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  word: { marginHorizontal: 2.6, maxWidth: '100%' },
  shadow: { textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 12 },
});
