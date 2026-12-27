import { Redirect, router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { settings } from '@/lib/settings';
import { Logo } from '@/ui/Logo';
import { C, T } from '@/ui/theme';

/** Round 3 (its first minute until that was seen or skipped), or the Round 2 app when it is switched off in Settings, Developer. */
export default function Start() {
  const [round3] = useState(() => settings.get().round3); // changing the switch opens this route again
  if (!round3) return <Splash />;
  return <Redirect href={settings.get().onboarded3 ? '/r3/home' : '/r3/intro'} />;
}

/**
 * 01 Splash: symbol centred, wordmark + version at the bottom. The symbol picks up exactly where the
 * native splash left it, closes into one circle, then the lower half slides back along the cut.
 */
function Splash() {
  const insets = useSafeAreaInsets();
  const slide = useRef(new Animated.Value(1)).current;
  const words = useRef(new Animated.Value(0)).current;
  const go = () => router.replace(settings.get().onboarded ? '/scan' : '/intro');
  useEffect(() => {
    Animated.sequence([
      Animated.delay(120),
      Animated.timing(slide, { toValue: 0, duration: 260, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      Animated.parallel([
        Animated.timing(slide, { toValue: 1, duration: 620, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
        Animated.timing(words, { toValue: 1, duration: 450, delay: 120, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      ]),
    ]).start();
  }, []);
  // Only while the splash is on screen: a deep link (e.g. glintguard://wifi) must not be replaced.
  useFocusEffect(
    useCallback(() => {
      const t = setTimeout(go, 1500);
      return () => clearTimeout(t);
    }, []),
  );
  return (
    <Pressable style={styles.root} onPress={go} accessibilityLabel="GlintGuard. Tap to continue">
      <View style={styles.center}>
        <Logo size={72} slide={slide} />
      </View>
      <Animated.View
        style={[styles.bottom, { bottom: 46 + insets.bottom, opacity: words, transform: [{ translateY: words.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}
      >
        <Text style={[T.bodyStrong, { fontSize: 15, letterSpacing: -0.6 }]}>GlintGuard</Text>
        <Text style={T.label}>1.0</Text>
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  bottom: { position: 'absolute', left: 20, right: 20, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
});
