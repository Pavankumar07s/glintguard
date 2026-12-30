import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';

import { useReducedMotion } from '../springs';

/** ms, and with "Remove animations": short, but never a flash */
const FADE = 200;
const CALM = 90;

/** An opacity that goes to 1 while `on` and to 0 after. */
export function useFade(on: boolean): Animated.Value {
  const calm = useReducedMotion();
  const [value] = useState(() => new Animated.Value(on ? 1 : 0));
  const is = useRef(on);
  useEffect(() => {
    if (is.current === on) return;
    is.current = on;
    Animated.timing(value, { toValue: on ? 1 : 0, duration: calm ? CALM : FADE, easing: Easing.linear, useNativeDriver: true }).start();
  }, [calm, on, value]);
  useEffect(() => () => value.stopAnimation(), [value]);
  return value;
}

/** TalkBack, or another reader that touches the screen for the person: then nothing may hide by itself. */
export function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isScreenReaderEnabled().then((x) => { if (live) setOn(x); }, () => {});
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setOn);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return on;
}
