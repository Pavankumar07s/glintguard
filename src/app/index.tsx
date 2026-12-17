import { router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { settings } from '@/lib/settings';
import { Logo } from '@/ui/Logo';
import { C, T } from '@/ui/theme';

/** 01 Splash: symbol centred, wordmark + version at the bottom. */
export default function Splash() {
  const insets = useSafeAreaInsets();
  const go = () => router.replace(settings.get().onboarded ? '/scan' : '/intro');
  // Only while the splash is on screen: a deep link (e.g. glintguard://wifi) must not be replaced.
  useFocusEffect(
    useCallback(() => {
      const t = setTimeout(go, 1100);
      return () => clearTimeout(t);
    }, []),
  );
  return (
    <Pressable style={styles.root} onPress={go} accessibilityLabel="GlintGuard. Tap to continue">
      <View style={styles.center}>
        <Logo size={72} />
      </View>
      <View style={[styles.bottom, { bottom: 46 + insets.bottom }]}>
        <Text style={[T.bodyStrong, { fontSize: 15 }]}>GlintGuard</Text>
        <Text style={T.label}>1.0</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  bottom: { position: 'absolute', left: 20, right: 20, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
});
