import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Animated, Dimensions, Easing, Image, PermissionsAndroid, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { settings } from '@/lib/settings';
import { PrimaryButton, TextButton } from '@/ui/controls';
import { C, DESIGN_W, T } from '@/ui/theme';

/** Glints a torch can raise: one lens among ordinary shiny things. [img, left, top, size] in design px. */
const ORBIT: [any, number, number, number][] = [
  [require('../../assets/images/obj-lens.jpg'), 157.5, 221, 78],
  [require('../../assets/images/obj-glass.jpg'), 258.5, 281, 70],
  [require('../../assets/images/obj-steel.jpg'), 262.5, 397, 62],
  [require('../../assets/images/obj-mirror.jpg'), 159.5, 447, 74],
  [require('../../assets/images/obj-stone.jpg'), 66.5, 395, 66],
  [require('../../assets/images/obj-screw.jpg'), 70.5, 287, 58],
];

/** 02b Welcome: ask for the camera, say what happens to the pictures. */
export default function Welcome() {
  const insets = useSafeAreaInsets();
  const s = Dimensions.get('window').width / DESIGN_W;
  const appear = useRef(ORBIT.map(() => new Animated.Value(0))).current;
  // storyboard: "The objects orbit slowly" — one turn a minute around the group's centre, each object upright
  const orbit = useRef(new Animated.Value(0)).current;
  const cx = ORBIT.reduce((a, [, l, , d]) => a + l + d / 2, 0) / ORBIT.length;
  const cy = ORBIT.reduce((a, [, , t, d]) => a + t + d / 2, 0) / ORBIT.length;

  useEffect(() => {
    Animated.stagger(90, appear.map((v) => Animated.timing(v, { toValue: 1, duration: 420, useNativeDriver: true }))).start();
    const loop = Animated.loop(Animated.timing(orbit, { toValue: 1, duration: 60000, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, []);
  const spin = orbit.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const unspin = orbit.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-360deg'] });

  const finish = () => {
    settings.set({ onboarded: true });
    router.replace('/scan');
  };
  const allow = async () => {
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
    finish();
  };

  return (
    <View style={styles.root}>
      <Image source={require('../../assets/images/welcome-bg.jpg')} style={StyleSheet.absoluteFill} resizeMode="cover" />
      <Text style={[T.bodyStrong, { fontSize: 15, position: 'absolute', top: insets.top + 32, alignSelf: 'center' }]}>GlintGuard</Text>
      {/* a zero-size pivot at the group's centre: rotating it carries the objects around that point */}
      <Animated.View style={{ position: 'absolute', left: cx * s, top: cy * s, width: 0, height: 0, transform: [{ rotate: spin }] }}>
        {ORBIT.map(([src, l, t, d], k) => (
          <Animated.Image
            key={k}
            source={src}
            style={{
              position: 'absolute', left: (l - cx) * s, top: (t - cy) * s, width: d * s, height: d * s, borderRadius: (d * s) / 2,
              opacity: appear[k],
              transform: [{ rotate: unspin }, { scale: appear[k].interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) }],
            }}
          />
        ))}
      </Animated.View>
      <View style={[styles.bottom, { bottom: insets.bottom + 24 }]}>
        <Text style={[T.caption, { textAlign: 'center', marginBottom: 32 }]}>
          Used only while you scan. Nothing leaves this phone unless you export a report.
        </Text>
        <PrimaryButton label="Allow camera access" onPress={allow} />
        <View style={{ alignItems: 'center', marginTop: 8 }}>
          <TextButton label="Not now" tone="muted" onPress={finish} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  bottom: { position: 'absolute', left: 20, right: 20 },
});
