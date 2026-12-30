import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Animated, Easing, Image, type ImageSourcePropType, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { fx } from '../fx';
import { useReducedMotion, useSpring } from '../springs';
import { K } from '../tokens';
import { Glass } from './Glass';
import { Icon } from './Icon';
import { Press } from './Press';
import { Txt } from './Txt';

export type MessageOptions = {
  text: string;
  /** Tick, "!", or a spinner while real work runs. */
  icon?: 'ok' | 'bad' | 'work';
  image?: ImageSourcePropType;
  /** One action on the right, such as Undo or Try again. */
  action?: string;
  onAction?: () => void;
  /** Stay until hidden or replaced (for `work`). Otherwise 2.6 s, or 5 s with an action. */
  stay?: boolean;
  /** It has gone without its action being used: time to finish a delete for good. Also called when another replaces it. */
  onGone?: () => void;
};

type Shown = MessageOptions & { id: number };

let current: Shown | null = null;
let nextId = 1;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function put(next: Shown | null) {
  if (timer) clearTimeout(timer);
  timer = null;
  const old = current;
  current = next;
  listeners.forEach((l) => l());
  old?.onGone?.();
}

/** The one message at the top. A new one replaces the old one. */
export const message = {
  show(options: MessageOptions): number {
    const id = nextId++;
    put({ ...options, id });
    AccessibilityInfo.announceForAccessibility(options.action ? `${options.text}. ${options.action}` : options.text);
    if (!options.stay) {
      const ms = options.action ? 5000 : 2600;
      const start = (wait: number) => {
        if (current?.id === id) timer = setTimeout(() => message.hide(id), wait);
      };
      // People who asked Android for more time to act get it
      AccessibilityInfo.getRecommendedTimeoutMillis(ms).then((r) => start(Math.max(ms, r)), () => start(ms));
    }
    return id;
  },
  /** Hide this message, or whatever is there. */
  hide(id?: number) {
    if (current && (id === undefined || current.id === id)) put(null);
  },
};

function act(m: Shown) {
  if (current?.id !== m.id) return;
  current = { ...m, onGone: undefined }; // the action was used: nothing to finish
  put(null);
  m.onAction?.();
}

/** Put one in each screen, last but for the menu. It sits 8 below the top bar. */
export function MessageHost({ top }: { top?: number }) {
  const insets = useSafeAreaInsets();
  const now = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  const s = useSpring(0, 'ts');
  const [last, setLast] = useState<Shown | null>(now); // keeps the words while it leaves
  if (now && now !== last) setLast(now);
  const isUp = now !== null;
  useEffect(() => {
    if (isUp) s.to(1);
    else s.to(0, { onEnd: (arrived) => arrived && setLast(null) });
  }, [isUp, s]);
  if (!last) return null;
  const m = last;
  return (
    <Animated.View
      pointerEvents={isUp ? 'box-none' : 'none'}
      importantForAccessibility={isUp ? 'auto' : 'no-hide-descendants'}
      style={[
        styles.place,
        {
          top: top ?? insets.top + 68,
          opacity: s.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
          transform: [{ translateY: s.value.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }],
        },
      ]}
    >
      <Glass look="message" radius={24} style={[styles.pill, { paddingLeft: m.icon || m.image ? 9 : 18, paddingRight: m.action ? 6 : 18 }]}>
        {m.image ? <Image source={m.image} style={styles.image} /> : null}
        {m.icon === 'work' ? <Spinner /> : null}
        {m.icon === 'ok' ? <Icon name="sign-fine" size={30} stroke={2} color={K.green} /> : null}
        {m.icon === 'bad' ? <Icon name="sign-likely" size={30} stroke={2} color={K.orangeText} /> : null}
        <Txt t="subtitle" style={styles.words}>{m.text}</Txt>
        {m.action ? (
          <Press label={m.action} onPress={() => act(m)} style={styles.action}>
            <Txt t="chip" color={K.green} style={styles.bold}>{m.action}</Txt>
          </Press>
        ) : null}
      </Glass>
    </Animated.View>
  );
}

/** Turns while real work runs. Stands still with "Remove animations". */
export function Spinner({ size = 26 }: { size?: number }) {
  const still = useReducedMotion();
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    // Round and round at one speed: the one thing here that isn't a spring, because it never arrives
    const a = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 1125, easing: Easing.linear, useNativeDriver: true }));
    a.start();
    return () => a.stop();
  }, [still, turn]);
  return (
    <Animated.View style={{ margin: 3, transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>
      <Svg width={size} height={size} viewBox="0 0 26 26" fill="none" strokeWidth={3} strokeLinecap="round">
        <Circle cx={13} cy={13} r={9.5} stroke="rgba(255,255,255,0.2)" />
        <Path d="M13 3.5a9.5 9.5 0 0 1 9.5 9.5" stroke={K.green} />
      </Svg>
    </Animated.View>
  );
}

/**
 * Real work with a message: a spinner while it runs, then a tick, or "!" with Try again. Returns what the work returned,
 * or null when it failed.
 */
export async function withMessage<T>(words: { doing: string; done: string; failed: string | ((e: unknown) => string) }, work: () => Promise<T>): Promise<T | null> {
  fx('tick');
  message.show({ text: words.doing, icon: 'work', stay: true });
  try {
    const result = await work();
    fx('done');
    message.show({ text: words.done, icon: 'ok' });
    return result;
  } catch (e) {
    fx('no');
    message.show({
      text: typeof words.failed === 'function' ? words.failed(e) : words.failed,
      icon: 'bad', action: 'Try again', onAction: () => void withMessage(words, work),
    });
    return null;
  }
}

const styles = StyleSheet.create({
  place: { position: 'absolute', left: 12, right: 12, alignItems: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingVertical: 2 },
  words: { flexShrink: 1, letterSpacing: 0, paddingVertical: 8 },
  image: { width: 32, height: 32, borderRadius: 16 },
  action: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12, marginVertical: -2 },
  bold: { fontFamily: 'RedHatText-Bold' },
});
