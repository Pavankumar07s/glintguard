import { useEffect, useRef, useState } from 'react';
import { Animated, Image, type ImageSourcePropType, PanResponder, StyleSheet, View } from 'react-native';

import { fx } from '../fx';
import { clamp } from '../springMath';
import { restBeside, squareAt } from '../photoMath';
import { useSpring } from '../springs';
import { R } from '../tokens';
import { Icon } from './Icon';
import { Txt } from './Txt';

/** The spring the design uses for the line between the two photos. It isn't in the token list. */
const LINE = { stiffness: 40, damping: 9 };
const STEPS = 20; // one tick for every 5%
const RING = 56; // as the ring in the room

/**
 * Torch on / torch off: two real photos of the same thing, one line to drag. Never pass a photo made to look like the
 * other one. It opens showing "on", then the line glides to the middle, or beside the thing when it is known where that is: the line
 * must not lie on the very thing the photo is of.
 */
export function CompareSlider({ on, off, height = 196, name = 'the find', thing }: {
  on: ImageSourcePropType; off: ImageSourcePropType; height?: number;
  /** For TalkBack, for example "the alarm clock". */
  name?: string;
  /** Where the thing is in both photos, 0 to 1 across and down. The photos must be square then. It gets a ring and stays in sight. */
  thing?: readonly [number, number];
}) {
  const [width, setWidth] = useState(0);
  const x = useSpring(0, LINE); // dp from the left edge
  const live = useRef({ width: 0, from: 0, step: 0, touched: false });
  const rest = thing ? restBeside(thing[0]) : 0.5;
  const [percent, setPercent] = useState(Math.round(rest * 100));

  useEffect(() => {
    if (width === 0) return;
    live.current.width = width;
    if (live.current.touched) {
      x.jump(width * rest);
      return;
    }
    x.jump(width * 0.96);
    const wait = setTimeout(() => {
      if (!live.current.touched) x.to(live.current.width * rest);
    }, 350);
    return () => clearTimeout(wait);
  }, [width, x, rest]);

  const [pan] = useState(() => {
    const put = (at: number) => {
      const s = live.current;
      const next = clamp(at, 0, s.width);
      x.jump(next);
      const step = Math.round((next / s.width) * STEPS);
      if (step !== s.step) {
        s.step = step;
        fx('tick');
      }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        live.current.touched = true;
        live.current.from = x.stop();
        live.current.step = Math.round((live.current.from / live.current.width) * STEPS);
      },
      onPanResponderMove: (_, g) => put(live.current.from + g.dx),
      onPanResponderRelease: (e, g) => {
        // A tap sends the line to the finger
        if (Math.abs(g.dx) < 4 && Math.abs(g.dy) < 4) x.to(clamp(e.nativeEvent.locationX, 0, live.current.width));
        setPercent(Math.round((x.target() / live.current.width) * 100));
      },
      // Sideways is ours; a panel dragged up or down may take over before the line has moved
      onPanResponderTerminationRequest: (_, g) => Math.abs(g.dx) < 8,
    });
  });

  const square = thing && width > height ? squareAt(width, height, thing) : null;
  const photo = square ? [styles.photo, { height: width, marginTop: square.top }] : styles.photo;
  const back = Animated.multiply(x.value, -1);
  const label = (shown: [number, number]) =>
    width > 0 ? x.value.interpolate({ inputRange: [0, 72, 96, width - 96, width - 72, width].map((v, i, a) => Math.max(v, i ? a[i - 1] : v)), outputRange: [shown[0], shown[0], 1, 1, shown[1], shown[1]], extrapolate: 'clamp' }) : 0;
  return (
    <View
      {...pan.panHandlers}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={[styles.box, { height }]}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={`Photos of ${name}: torch on to the left of the line, torch off to the right`}
      accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}% torch on` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        const next = clamp(percent + (e.nativeEvent.actionName === 'increment' ? 10 : -10), 0, 100);
        live.current.touched = true;
        setPercent(next);
        x.to((next / 100) * width);
        fx('tick');
      }}
    >
      <Image source={off} style={photo} resizeMode="cover" fadeDuration={0} />
      {/* A window over "on" that slides with the line, and the photo sliding back inside it, so nothing is laid out again */}
      <Animated.View pointerEvents="none" style={[styles.window, { transform: [{ translateX: Animated.subtract(x.value, width) }] }]}>
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: Animated.add(back, width) }] }]}>
          <Image source={on} style={photo} resizeMode="cover" fadeDuration={0} />
        </Animated.View>
      </Animated.View>
      {square ? <View pointerEvents="none" style={[styles.ring, { left: square.x - RING / 2, top: square.y - RING / 2 }]} /> : null}
      <Animated.View pointerEvents="none" style={[styles.label, { left: 14, opacity: label([0, 1]) }]}><Txt t="tileLabel" style={styles.shadow}>Torch on</Txt></Animated.View>
      <Animated.View pointerEvents="none" style={[styles.label, { right: 14, opacity: label([1, 0]) }]}><Txt t="tileLabel" style={styles.shadow}>Torch off</Txt></Animated.View>
      <Animated.View pointerEvents="none" style={[styles.line, { transform: [{ translateX: x.value }] }]}>
        <View style={styles.knob}><Icon name="compare" size={12} stroke={2.2} color="#15181A" /></View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: R.photo, overflow: 'hidden', backgroundColor: '#000000' },
  photo: { width: '100%', height: '100%' },
  window: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, overflow: 'hidden' },
  ring: { position: 'absolute', width: RING, height: RING, borderRadius: RING / 2, borderWidth: 2, borderColor: '#FFFFFF', boxShadow: '0 1px 6px rgba(0,0,0,0.35)' },
  label: { position: 'absolute', top: 11 },
  shadow: { textShadowColor: 'rgba(0,0,0,0.8)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 5 },
  line: { position: 'absolute', left: -1, top: 0, bottom: 0, width: 2, backgroundColor: '#FFFFFF', alignItems: 'center' },
  knob: {
    position: 'absolute', bottom: 14, width: 40, height: 26, borderRadius: 13, backgroundColor: '#FFFFFF', alignItems: 'center',
    justifyContent: 'center', boxShadow: '0 2px 10px rgba(0,0,0,0.35)',
  },
});
