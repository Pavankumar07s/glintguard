import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Animated, Dimensions, Easing, Image, ImageSourcePropType, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { feedback } from '@/lib/feedback';
import { settings } from '@/lib/settings';
import { Tag } from '@/ui/controls';
import { C, DESIGN_H, DESIGN_W, T } from '@/ui/theme';

const IMG = {
  smoke: require('../../assets/images/intro-smoke.jpg'),
  charger: require('../../assets/images/intro-charger.jpg'),
  vent: require('../../assets/images/intro-vent.jpg'),
  frame: require('../../assets/images/intro-frame.jpg'),
  lamp: require('../../assets/images/intro-lamp.jpg'),
  pinhole: require('../../assets/images/pinhole.jpg'),
  clock: require('../../assets/images/clock.jpg'),
};

type Word = [string, number, number]; // text, left, top (design px)
type Photo = [ImageSourcePropType, number, number, number, number]; // src, left, top, w, h

/** 02 Intro: five beats, words placed like the storyboard, each beat ~3.4 s. */
const SLIDES: { words: Word[]; photos?: Photo[]; art?: 'lens' | 'angles' | 'compare'; say: string }[] = [
  {
    say: 'Cameras hide in everyday things.',
    photos: [
      [IMG.smoke, 22, 84, 96, 128], [IMG.charger, 268, 122, 80, 107], [IMG.vent, 292, 520, 76, 101],
      [IMG.frame, 34, 540, 104, 139], [IMG.lamp, 150, 626, 70, 93], [IMG.pinhole, 158, 150, 58, 77], [IMG.clock, 300, 652, 60, 80],
    ],
    words: [['Cameras', 150, 300], ['hide', 24, 339], ['in', 232, 339], ['everyday', 96, 378], ['things.', 196, 417]],
  },
  { say: 'Light can reveal a lens.', art: 'lens', words: [['Light', 40, 150], ['can', 250, 150], ['reveal', 128, 189], ['a', 56, 228], ['lens.', 206, 228]] },
  { say: 'Scan from five angles.', art: 'angles', words: [['Scan', 206, 150], ['from', 28, 189], ['five', 236, 189], ['angles.', 112, 228]] },
  { say: 'Compare torch on and off.', art: 'compare', words: [['Compare', 24, 150], ['torch', 168, 189], ['on', 306, 189], ['and off.', 110, 228]] },
  { say: 'Your scans stay on this phone.', words: [['Your', 40, 330], ['scans', 208, 330], ['stay on', 118, 369], ['this', 24, 408], ['phone.', 192, 408]] },
];
const BEAT_MS = 3400;

export default function Intro() {
  const insets = useSafeAreaInsets();
  const { width, height } = Dimensions.get('window');
  const s = width / DESIGN_W;
  const offY = Math.max(0, (height - DESIGN_H * s) / 2);
  const [i, setI] = useState(0);
  const fade = useRef(new Animated.Value(0)).current;
  // per beat: 0 -> 1 over the beat (drives the storyboard motion and the progress segment)
  const beat = useRef(new Animated.Value(0)).current;

  const next = () => {
    if (i >= SLIDES.length - 1) return finish();
    setI(i + 1);
  };
  const finish = () => {
    feedback.stop();
    // opened again from a camera screen's help button: go back there
    if (settings.get().onboarded && router.canGoBack()) router.back();
    else router.replace('/welcome');
  };

  useEffect(() => {
    fade.setValue(0);
    beat.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: 420, useNativeDriver: true }).start();
    Animated.timing(beat, { toValue: 1, duration: BEAT_MS, easing: Easing.linear, useNativeDriver: false }).start();
    const t = setTimeout(next, BEAT_MS);
    return () => clearTimeout(t);
  }, [i]);

  const slide = SLIDES[i];
  const X = (v: number) => v * s;
  const Y = (v: number) => v * s + offY;

  return (
    <Pressable style={styles.root} onPress={next} accessibilityLabel={`${slide.say} Tap for next`}>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: fade }]}>
        {slide.photos?.map(([src, l, t, w, h], k) => {
          // storyboard 01: objects drift outward as the words land
          const dx = l + w / 2 - DESIGN_W / 2, dy = t + h / 2 - DESIGN_H / 2;
          const n = Math.hypot(dx, dy) || 1;
          return (
            <Animated.Image
              key={`${i}-${k}`}
              source={src}
              style={{
                position: 'absolute', left: X(l), top: Y(t), width: X(w), height: X(h), borderRadius: 4,
                transform: [
                  { translateX: beat.interpolate({ inputRange: [0, 1], outputRange: [0, (dx / n) * 14 * s] }) },
                  { translateY: beat.interpolate({ inputRange: [0, 1], outputRange: [0, (dy / n) * 14 * s] }) },
                ],
              }}
            />
          );
        })}
        {slide.art === 'lens' ? (
          <View style={{ position: 'absolute', left: X(86), top: Y(372), width: X(220), height: X(276), borderRadius: 4, overflow: 'hidden' }}>
            <Image source={IMG.pinhole} style={{ position: 'absolute', left: 0, top: X(-4), width: X(341), height: X(426) }} />
            <Animated.View
              style={{
                position: 'absolute', left: X(104) - 18, top: X(138) - 18, width: 36, height: 36, borderRadius: 18, borderWidth: 2, borderColor: C.ink,
                // storyboard 02: the ring settles on the pinhole
                opacity: beat.interpolate({ inputRange: [0, 0.12, 0.3, 1], outputRange: [0, 0, 1, 1] }),
                transform: [{ scale: beat.interpolate({ inputRange: [0, 0.12, 0.3, 1], outputRange: [2.2, 2.2, 1, 1] }) }],
              }}
            />
            <Tag text="1 SPOT TO CHECK" style={{ position: 'absolute', left: 10, bottom: 10 }} />
          </View>
        ) : null}
        {slide.art === 'angles' ? (
          <>
            <View style={{ position: 'absolute', left: X(60), top: Y(470), width: X(272), height: 1, backgroundColor: C.rule }} />
            {[51, 119, 187, 255, 323].map((l, k) => (
              <View key={k}>
                <Text style={[T.label, { position: 'absolute', left: X(l), top: Y(428), width: X(20), textAlign: 'center' }]}>{k + 1}</Text>
                <View style={{ position: 'absolute', left: X(l), top: Y(455), width: X(18), height: X(30), borderRadius: 4, borderWidth: 1.5, borderColor: C.ink, backgroundColor: C.base, overflow: 'hidden' }}>
                  {/* storyboard 03: positions fill one by one, as in the scan */}
                  <Animated.View
                    style={{
                      position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: C.ink,
                      opacity: beat.interpolate({ inputRange: [0, 0.12 + k * 0.13, 0.17 + k * 0.13, 1], outputRange: [0, 0, 1, 1] }),
                    }}
                  />
                </View>
              </View>
            ))}
            <View style={{ position: 'absolute', left: X(156), top: Y(556), width: X(80), height: X(34), borderRadius: 6, borderWidth: 1.5, borderColor: C.muted }} />
            <Text style={[T.mono, { position: 'absolute', left: X(248), top: Y(564) }]}>~30 cm</Text>
          </>
        ) : null}
        {slide.art === 'compare' ? (
          <View style={{ position: 'absolute', left: X(46), top: Y(392), width: X(300), height: X(236), borderRadius: 4, overflow: 'hidden', backgroundColor: C.raised }}>
            <Image source={IMG.pinhole} style={{ position: 'absolute', left: 0, top: X(-57), width: X(420), height: X(525), opacity: 0.55 }} />
            {/* storyboard 04: the divider sweeps from on to off */}
            <Animated.View
              style={{
                position: 'absolute', left: 0, top: 0, bottom: 0, overflow: 'hidden',
                width: beat.interpolate({ inputRange: [0, 0.12, 0.5, 1], outputRange: [X(300), X(300), X(150), X(150)] }),
              }}
            >
              <Image source={IMG.pinhole} style={{ position: 'absolute', left: 0, top: X(-57), width: X(420), height: X(525) }} />
            </Animated.View>
            <Animated.View
              style={{
                position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: C.ink,
                left: beat.interpolate({ inputRange: [0, 0.12, 0.5, 1], outputRange: [X(300) - 1, X(300) - 1, X(150), X(150)] }),
              }}
            />
            <Tag text="TORCH ON" style={{ position: 'absolute', left: 10, top: 10 }} />
            <Tag text="TORCH OFF" style={{ position: 'absolute', right: 10, top: 10 }} />
          </View>
        ) : null}
        {slide.words.map(([w, l, t], k) => (
          <Word key={`${i}-${k}`} text={w} left={X(l)} top={Y(t)} delay={70 * k} scale={s} />
        ))}
      </Animated.View>
      <Text style={[T.mono, { position: 'absolute', right: 20, top: insets.top + 24 }]}>
        {String(i + 1).padStart(2, '0')} / 05
      </Text>
      <Pressable onPress={finish} hitSlop={12} style={[styles.skip, { bottom: insets.bottom + 24 }]} accessibilityRole="button" accessibilityLabel="Skip intro">
        <Text style={[T.action, { color: C.muted }]}>Skip intro</Text>
      </Pressable>
      <View style={[styles.bar, { bottom: insets.bottom + 12 }]}>
        {SLIDES.map((_, k) => (
          <View key={k} style={{ flex: 1, height: 2, borderRadius: 1, backgroundColor: k < i ? C.ink : C.rule, overflow: 'hidden' }}>
            {k === i ? (
              <Animated.View style={{ height: 2, backgroundColor: C.ink, width: beat.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }} />
            ) : null}
          </View>
        ))}
      </View>
    </Pressable>
  );
}

function Word({ text, left, top, delay, scale }: { text: string; left: number; top: number; delay: number; scale: number }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: 450, delay: 200 + delay, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, []);
  return (
    <Animated.Text
      style={[
        T.display,
        { position: 'absolute', left, top, fontSize: 36 * scale, lineHeight: 39 * scale, opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [16 * scale, 0] }) }] },
      ]}
    >
      {text}
    </Animated.Text>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  skip: { position: 'absolute', alignSelf: 'center', paddingHorizontal: 12, paddingVertical: 12 },
  bar: { position: 'absolute', left: 20, right: 20, flexDirection: 'row', gap: 4 },
});
