import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { settings, useSettings } from '@/lib/settings';
import { Chips, Divider, Row, Switch, Tabs } from './controls';
import { C, T } from './theme';

/** 04b Scan settings: a sheet over the camera. Every row changes real behaviour. */
export function ScanSettingsSheet({ onClose }: { onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const [tab, setTab] = useState('general');
  const [open, setOpen] = useState<string | null>(null);
  const y = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    Animated.timing(y, { toValue: 0, duration: 240, useNativeDriver: true }).start();
  }, []);
  const close = () => Animated.timing(y, { toValue: 1, duration: 180, useNativeDriver: true }).start(onClose);

  const picker = (key: string, label: string, icon: any, value: string, options: string[], set: (v: string) => void) => (
    <>
      <Row
        icon={icon}
        title={label}
        onPress={() => setOpen(open === key ? null : key)}
        trailing={<Text style={[T.body, { color: C.muted, marginLeft: 16 }]}>{value}</Text>}
      />
      {open === key ? <Chips options={options} value={value} onChange={(v) => { set(v); setOpen(null); }} /> : null}
      <Divider />
    </>
  );
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

  return (
    <View style={StyleSheet.absoluteFill}>
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: C.scrim }]} onPress={close} accessibilityLabel="Close scan settings" />
      <Animated.View
        accessibilityViewIsModal
        style={[styles.sheet, { paddingBottom: insets.bottom + 24, transform: [{ translateY: y.interpolate({ inputRange: [0, 1], outputRange: [0, 520] }) }] }]}
      >
        <View style={styles.grabber} />
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4 }}>
          <Text style={[T.heading, { flex: 1 }]}>Scan settings</Text>
          <Pressable onPress={() => { onClose(); router.push('/settings'); }} hitSlop={10} accessibilityRole="button">
            <Text style={[T.action, { color: C.focus }]}>All settings</Text>
          </Pressable>
        </View>
        <Tabs value={tab} onChange={(k) => { setTab(k); setOpen(null); }} gap={20} items={[{ key: 'general', label: 'General' }, { key: 'detect', label: 'Detection' }]} />
        <Divider />
        {tab === 'general' ? (
          <>
            {picker('torch', 'Torch while framing', 'torch', st.previewTorch ? 'On' : 'Off', ['Off', 'On'], (v) => settings.set({ previewTorch: v === 'On' }))}
            {picker('views', 'Views per scan', 'views', String(st.views), ['3', '4', '5'], (v) => settings.set({ views: Number(v) }))}
            <Row icon="grid" title="Grid" trailing={<Switch label="Grid" value={st.grid} onChange={(v) => settings.set({ grid: v })} />} />
            <Divider />
            <Row icon="vibrate" title="Vibration" trailing={<Switch label="Vibration" value={st.vibration} onChange={(v) => settings.set({ vibration: v })} />} />
          </>
        ) : (
          <>
            {picker('sens', 'Sensitivity', 'sensitivity', cap(st.sensitivity), ['Low', 'Standard', 'High'], (v) => settings.set({ sensitivity: v.toLowerCase() as any }))}
            {picker('ir', 'Infrared camera', 'infrared', st.irCamera === 'front' ? 'Front' : 'Rear', ['Front', 'Rear'], (v) => settings.set({ irCamera: v === 'Front' ? 'front' : 'back' }))}
            <Text style={[T.caption, { marginTop: 12 }]}>
              Higher sensitivity flags weaker glints too: more spots to check, more false alarms.
            </Text>
          </>
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: C.raised, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 8 },
  grabber: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: C.rule, marginBottom: 16 },
});
