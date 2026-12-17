import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { bandLabel } from '@/lib/text';
import { useStore } from '@/lib/store';
import { colors } from '@/lib/theme';

export default function SpotScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { current } = useStore();
  const [torch, setTorch] = useState(true);
  const spot = current?.result.spots.find((s) => String(s.id) === id);
  if (!current || !spot) return <Text style={{ padding: 16 }}>Spot not found.</Text>;
  const f = spot.features;
  const rows: [string, string][] = [
    ['Brightness, torch on − off', `+${Math.round(f.torchGain)} / 255`],
    ['Brightness without torch', `${Math.round(f.unlitLevel)} / 255 (a lens is dark)`],
    ['Movement on the object', `${f.driftPx.toFixed(1)} px`],
    ['Seen in views', `${f.viewsSeen} of ${f.viewsTotal}`],
    ['Size / roundness', `${Math.round(f.areaPx)} px · ${f.circularity.toFixed(2)}`],
    ['Score', `${spot.score.toFixed(2)} · ${bandLabel[spot.band]}`],
  ];
  return (
    <ScrollView contentContainerStyle={styles.root}>
      <View style={styles.cropBox}>
        {(torch ? spot.cropLit : spot.cropUnlit) ? (
          <Image source={{ uri: (torch ? spot.cropLit : spot.cropUnlit)! }} style={styles.crop} resizeMode="contain" />
        ) : null}
        <View style={styles.seg}>
          <Pressable onPress={() => setTorch(true)} style={[styles.segBtn, torch && styles.segOn]}>
            <Text style={[styles.segText, torch && { color: 'white' }]}>Torch on</Text>
          </Pressable>
          <Pressable onPress={() => setTorch(false)} style={[styles.segBtn, !torch && styles.segOn]}>
            <Text style={[styles.segText, !torch && { color: 'white' }]}>Torch off</Text>
          </Pressable>
        </View>
      </View>
      <Text style={styles.zoomNote}>Close-up from the scan, about 4× magnified</Text>

      <View style={styles.card}>
        <Text style={styles.h}>Why it was flagged</Text>
        {spot.reasons.map((r) => (
          <Text key={r} style={styles.reason}>• {r}</Text>
        ))}
        <View style={styles.table}>
          {rows.map(([k, v]) => (
            <View key={k} style={styles.tr}>
              <Text style={styles.tk}>{k}</Text>
              <Text style={styles.tv}>{v}</Text>
            </View>
          ))}
        </View>
        <Text style={styles.note}>
          A reflection alone can't confirm a camera. Don't take the object apart.
        </Text>
      </View>
      <Pressable style={styles.primary} onPress={() => router.push('/guide')}>
        <Text style={styles.primaryText}>What to do next</Text>
      </Pressable>
      <Pressable style={styles.secondary} onPress={() => router.replace('/scan')}>
        <Text style={styles.secondaryText}>Rescan from a new angle</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { padding: 16, gap: 12, paddingBottom: 40 },
  cropBox: { backgroundColor: 'black', borderRadius: 16, overflow: 'hidden', alignItems: 'center' },
  crop: { width: '100%', aspectRatio: 1 },
  seg: { position: 'absolute', bottom: 12, flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.9)', borderRadius: 999, padding: 3 },
  segBtn: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 999 },
  segOn: { backgroundColor: colors.primary },
  segText: { fontWeight: '700', color: colors.text },
  zoomNote: { fontSize: 12, color: colors.muted, textAlign: 'center' },
  card: { backgroundColor: colors.card, borderRadius: 16, padding: 14, gap: 6, borderWidth: 1, borderColor: colors.border },
  h: { fontSize: 17, fontWeight: '800', color: colors.text },
  reason: { fontSize: 14, color: colors.text },
  table: { marginTop: 6, borderTopWidth: 1, borderColor: colors.border },
  tr: { flexDirection: 'row', paddingVertical: 7, borderBottomWidth: 1, borderColor: colors.border },
  tk: { flex: 1, color: colors.muted, fontSize: 13 },
  tv: { color: colors.text, fontWeight: '700', fontSize: 13 },
  note: { fontSize: 12, color: colors.warn, marginTop: 6 },
  primary: { backgroundColor: colors.primary, borderRadius: 999, paddingVertical: 14, alignItems: 'center' },
  primaryText: { color: 'white', fontWeight: '700' },
  secondary: { borderRadius: 999, paddingVertical: 14, alignItems: 'center', borderWidth: 1, borderColor: colors.primary },
  secondaryText: { color: colors.primary, fontWeight: '700' },
});
