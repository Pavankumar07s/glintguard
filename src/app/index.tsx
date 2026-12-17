import { Link, router } from 'expo-router';
import { Image, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { headline } from '@/lib/text';
import { store, useStore } from '@/lib/store';
import { colors } from '@/lib/theme';

export default function Home() {
  const { objects, saveScansForTesting } = useStore();
  return (
    <ScrollView contentContainerStyle={styles.root}>
      <View style={styles.hero}>
        <Text style={styles.kicker}>ON-DEVICE · NO UPLOAD · NO ACCOUNT</Text>
        <Text style={styles.title}>Check this room</Text>
        <Text style={styles.body}>
          Scan one object at a time, starting with anything that faces the bed, shower or desk: clocks, chargers,
          smoke detectors, speakers, photo frames.
        </Text>
        <Pressable style={styles.primary} onPress={() => router.push('/scan')}>
          <Text style={styles.primaryText}>Start object scan</Text>
        </Pressable>
      </View>

      <Text style={styles.section}>This room</Text>
      {objects.length === 0 ? (
        <Text style={styles.muted}>No objects scanned yet.</Text>
      ) : (
        objects.map((o) => (
          <Pressable
            key={o.scanId}
            style={styles.row}
            onPress={() => {
              store.setCurrent(o);
              router.push('/result');
            }}
          >
            <Image source={{ uri: o.result.overview }} style={styles.thumb} />
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{o.name}</Text>
              <Text style={styles.muted}>{headline(o.result.flaggedCount, o.result.uncertainCount)}</Text>
            </View>
            {o.result.flaggedCount > 0 ? <Text style={styles.badge}>Check</Text> : null}
          </Pressable>
        ))
      )}

      <Link href="/guide" asChild>
        <Pressable style={styles.secondary}>
          <Text style={styles.secondaryText}>How it works · what to do if you find something</Text>
        </Pressable>
      </Link>

      <Text style={styles.section}>Developer</Text>
      <View style={styles.devRow}>
        <Text style={{ flex: 1, color: colors.text }}>Save raw scans for testing</Text>
        <Switch value={saveScansForTesting} onValueChange={(v) => store.setSaveScans(v)} />
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Link href="/probe" style={styles.devLink}>Camera probe</Link>
        <Link href="/sync" style={styles.devLink}>Torch sync test</Link>
      </View>
      <Text style={styles.footer}>
        GlintGuard ranks spots worth checking. It never says a room is safe: a lens facing away, or hidden behind
        a two-way mirror, may not reflect at all.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { padding: 16, gap: 12, paddingBottom: 40 },
  hero: { backgroundColor: colors.primarySoft, borderRadius: 20, padding: 18, gap: 8 },
  kicker: { fontSize: 11, fontWeight: '700', color: colors.primary, letterSpacing: 1 },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  body: { fontSize: 15, color: colors.muted, lineHeight: 21 },
  primary: { backgroundColor: colors.primary, borderRadius: 999, paddingVertical: 15, alignItems: 'center', marginTop: 6 },
  primaryText: { color: 'white', fontWeight: '700', fontSize: 16 },
  section: { fontSize: 13, fontWeight: '700', color: colors.muted, marginTop: 8, textTransform: 'uppercase' },
  muted: { fontSize: 14, color: colors.muted },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 14, padding: 10, borderWidth: 1, borderColor: colors.border },
  thumb: { width: 48, height: 64, borderRadius: 8, backgroundColor: '#000' },
  rowTitle: { fontSize: 16, fontWeight: '600', color: colors.text },
  badge: { backgroundColor: colors.warnSoft, color: colors.warn, fontWeight: '700', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, overflow: 'hidden' },
  secondary: { borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 14, backgroundColor: colors.card },
  secondaryText: { color: colors.primary, fontWeight: '600' },
  devRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.card, borderRadius: 12, padding: 12, borderWidth: 1, borderColor: colors.border },
  devLink: { color: colors.primary, padding: 8, fontWeight: '600' },
  footer: { fontSize: 12, color: colors.muted, marginTop: 8, lineHeight: 17 },
});
