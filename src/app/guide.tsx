import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/lib/theme';

const steps: [string, string][] = [
  ['Leave the private area', 'Move to a common area or step outside. Your safety comes first.'],
  ["Don't dismantle it", 'Opening or moving the object can destroy evidence. Take a photo from a distance instead.'],
  ['Report to the host or platform', 'Tell the hotel, PG owner or booking platform and ask for another room.'],
  ['Contact police if needed', 'Voyeurism is a crime in India (BNS §77). Dial 112, or 1091 for the women helpline.'],
];

export default function Guide() {
  return (
    <ScrollView contentContainerStyle={styles.root}>
      <Text style={styles.h1}>If a spot still looks suspicious</Text>
      {steps.map(([t, b], i) => (
        <View key={t} style={styles.card}>
          <Text style={styles.num}>{i + 1}</Text>
          <View style={{ flex: 1 }}>
            <Text style={styles.t}>{t}</Text>
            <Text style={styles.b}>{b}</Text>
          </View>
        </View>
      ))}
      <View style={styles.row}>
        <Pressable style={styles.call} onPress={() => Linking.openURL('tel:112')}>
          <Text style={styles.callText}>Call 112</Text>
        </Pressable>
        <Pressable style={styles.call} onPress={() => Linking.openURL('tel:1091')}>
          <Text style={styles.callText}>Women helpline 1091</Text>
        </Pressable>
      </View>

      <Text style={styles.h1}>How GlintGuard works</Text>
      <Text style={styles.b}>
        A camera lens bounces light straight back toward its source (the "cat's-eye" effect). GlintGuard pulses your
        torch on and off while you step sideways, and keeps only spots that are bright with the torch, dark without
        it, small, and pinned to the same place on the object across several views. Screws, glossy plastic and
        glass behave differently and are ignored.
      </Text>
      <Text style={styles.h1}>Limits</Text>
      <Text style={styles.b}>
        A lens facing away from you, or hidden behind a two-way mirror or dark cover, may not reflect. An empty result
        means "nothing flagged on this object", never "this room is safe". Everything runs on this phone; nothing is
        uploaded.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { padding: 16, gap: 12, paddingBottom: 40 },
  h1: { fontSize: 18, fontWeight: '800', color: colors.text, marginTop: 6 },
  card: { flexDirection: 'row', gap: 12, backgroundColor: colors.warnSoft, borderRadius: 14, padding: 14 },
  num: { fontSize: 18, fontWeight: '800', color: colors.warn, width: 20 },
  t: { fontSize: 15, fontWeight: '700', color: colors.text },
  b: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  row: { flexDirection: 'row', gap: 10 },
  call: { flex: 1, backgroundColor: colors.bad, borderRadius: 999, paddingVertical: 12, alignItems: 'center' },
  callText: { color: 'white', fontWeight: '700' },
});
