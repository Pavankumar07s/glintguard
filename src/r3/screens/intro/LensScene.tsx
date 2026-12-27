import { useEffect, useMemo, useState } from 'react';
import { Animated, Easing, Image, StyleSheet, View } from 'react-native';

import { type Spring, useSpringTo } from '../../springs';
import { K } from '../../tokens';
import { Glint } from './Glint';
import { CLOCKS, MACROS } from './pictures';
import { CLOCK, LENS_RANGES, LENS_Y, MACRO, type Place, STAGE } from './scene';

const MID = STAGE.w / 2;
type Range = { inputRange: number[]; outputRange: number[] };
const fade = (...points: [z: number, opacity: number][]): Range => ({ inputRange: points.map((p) => p[0]), outputRange: points.map((p) => p[1]) });

/** A photo and its blurred copy take turns: that is the camera's focus going from the clock to the lens. */
const SEEN = {
  clock: fade([0.1, 0], [0.12, 1], [0.99, 1], [1.02, 0]),
  clockSoft: fade([0, 0], [0.12, 1], [0.22, 1], [0.4, 0], [0.6, 0], [0.85, 1], [0.99, 1], [1.02, 0]),
  macro: fade([0.98, 0], [1, 1]),
  macroSoft: fade([0.82, 0], [0.98, 1], [1.1, 1], [1.45, 0]),
  glint: fade([1.2, 0], [1.6, 1], [2.02, 1], [2.45, 0]),
  /** through the lens it gets dark, and the room is on the other side */
  night: fade([2.35, 0], [3.02, 1]),
};

/** 004. From the clock into its lens. `z`: 0 the clock, 2 in front of the lens, 4 through it (scene.ts). */
export function LensScene({ z, place, twinkle }: { z: Spring; place: Place; /** the lens is being looked at */ twinkle: boolean }) {
  const lift = useSpringTo(place.y + ((place.scale - 1) * STAGE.h) / 2, 'pnH');
  const [shine] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!twinkle) return;
    // Slowly up and down for as long as it is there: it never arrives, so it isn't a spring
    const half = (toValue: number) => Animated.timing(shine, { toValue, duration: 1950, easing: Easing.inOut(Easing.sin), useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([half(0.4), half(1)]));
    loop.start();
    return () => loop.stop();
  }, [shine, twinkle]);

  const v = useMemo(() => {
    const of = (range: Range) => z.value.interpolate({ ...range, extrapolate: 'clamp' });
    const r = LENS_RANGES;
    // Views grow from their middle; what must stay in place is the lens
    const clock = [
      { translateX: MID }, { translateY: of(r.clockY) }, { scale: of(r.clockScale) },
      { translateX: CLOCK.w / 2 - CLOCK.lens.x }, { translateY: CLOCK.h / 2 - CLOCK.lens.y },
    ];
    const macro = [
      { translateX: Animated.add(of(r.macroX), MID) }, { translateY: LENS_Y }, { scale: of(r.macroScale) },
      { translateX: MACRO.w / 2 - MACRO.middle.x }, { translateY: MACRO.h / 2 - MACRO.middle.y },
    ];
    return {
      clock, macro,
      glint: [{ translateX: Animated.add(of(r.glintX), MID) }, { translateY: Animated.add(of(r.glintY), LENS_Y) }],
      glintSeen: Animated.multiply(of(SEEN.glint), shine),
      seen: { clock: of(SEEN.clock), clockSoft: of(SEEN.clockSoft), macro: of(SEEN.macro), macroSoft: of(SEEN.macroSoft), night: of(SEEN.night) },
    };
  }, [shine, z]);

  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      <Animated.View
        style={[styles.stage, { transform: [{ translateX: place.x + ((place.scale - 1) * STAGE.w) / 2 }, { translateY: lift.value }, { scale: place.scale }] }]}
      >
        {([['clock', CLOCKS.sharp, v.clock, styles.clock], ['clockSoft', CLOCKS.soft, v.clock, styles.clock],
          ['macro', MACROS.sharp, v.macro, styles.macro], ['macroSoft', MACROS.soft, v.macro, styles.macro]] as const).map(([key, source, transform, size]) => (
          <Animated.View key={key} style={[size, { opacity: v.seen[key], transform }]}>
            <Image source={source} style={styles.fill} fadeDuration={0} resizeMethod="scale" />
          </Animated.View>
        ))}
        <Animated.View style={[styles.point, { opacity: v.glintSeen, transform: v.glint }]}><Glint /></Animated.View>
        <Animated.View style={[styles.night, { opacity: v.seen.night }]} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { position: 'absolute', left: 0, top: 0, width: STAGE.w, height: STAGE.h },
  // Their middle is the top left corner of the stage until they are moved
  clock: { position: 'absolute', left: -CLOCK.w / 2, top: -CLOCK.h / 2, width: CLOCK.w, height: CLOCK.h },
  macro: { position: 'absolute', left: -MACRO.w / 2, top: -MACRO.h / 2, width: MACRO.w, height: MACRO.h },
  fill: { width: '100%', height: '100%' },
  point: { position: 'absolute', left: 0, top: 0, width: 0, height: 0 },
  night: { position: 'absolute', left: -200, top: -400, right: -200, bottom: -400, backgroundColor: K.night },
});
