import { router } from 'expo-router';
import { useState } from 'react';
import { Image, LayoutChangeEvent, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import Glint, { type Spot } from '@glint';
import { bandLabel, headline } from '@/lib/text';
import { useStore } from '@/lib/store';
import { colors } from '@/lib/theme';

export default function ResultScreen() {
  const { current, saveScansForTesting } = useStore();
  const [labelMode, setLabelMode] = useState(false);
  const [labelPts, setLabelPts] = useState<[number, number][]>([]);
  const [labelSaved, setLabelSaved] = useState<string | null>(null);
  const [boxW, setBoxW] = useState(0);
  const [showTorch, setShowTorch] = useState(true);
  const [showBaseline, setShowBaseline] = useState(false);
  if (!current) return <Text style={{ padding: 16 }}>No scan yet.</Text>;
  const r = current.result;
  const scale = boxW / r.width;
  const boxH = r.height * scale;
  const active = r.spots.filter((s) => !s.dropped && s.band !== 'ordinary');
  const ignored = r.spots.filter((s) => s.dropped || s.band === 'ordinary');

  const ring = (s: Spot, i: number) => {
    const color = s.band === 'look_closer' ? '#F59E0B' : '#FDE68A';
    return (
      <Pressable
        key={s.id}
        onPress={() => router.push({ pathname: '/spot', params: { id: String(s.id) } })}
        style={[styles.ring, { left: s.x * scale - 22, top: s.y * scale - 22, borderColor: color }]}
      >
        <Text style={[styles.ringNum, { backgroundColor: color }]}>{i + 1}</Text>
      </Pressable>
    );
  };

  return (
    <ScrollView contentContainerStyle={styles.root}>
      <Text style={styles.title}>{current.name}</Text>
      <View style={styles.imageBox} onLayout={(e: LayoutChangeEvent) => setBoxW(e.nativeEvent.layout.width)}>
        {boxW > 0 ? (
          <Pressable
            disabled={!labelMode}
            onPress={(e) => {
              const { locationX, locationY } = e.nativeEvent;
              setLabelPts((p) => [...p, [Math.round(locationX / scale), Math.round(locationY / scale)]]);
            }}
            style={{ width: boxW, height: boxH }}
          >
            <Image source={{ uri: showTorch ? r.overview : r.overviewUnlit }} style={{ width: boxW, height: boxH }} />
            {showBaseline
              ? r.baseline.map((b, i) => (
                  <View key={`b${i}`} style={[styles.baseDot, { left: b.x * scale - 14, top: b.y * scale - 14 }]} />
                ))
              : labelMode ? null : active.map(ring)}
            {labelPts.map(([x, y], i) => (
              <View key={`l${i}`} pointerEvents="none" style={[styles.labelPt, { left: x * scale - 16, top: y * scale - 16 }]} />
            ))}
          </Pressable>
        ) : null}
      </View>
      <View style={styles.toggles}>
        <Pressable onPress={() => setShowTorch(!showTorch)} style={styles.toggle}>
          <Text style={styles.toggleText}>{showTorch ? 'Torch on' : 'Torch off'} view</Text>
        </Pressable>
        <Pressable onPress={() => setShowBaseline(!showBaseline)} style={[styles.toggle, showBaseline && styles.toggleOn]}>
          <Text style={[styles.toggleText, showBaseline && { color: 'white' }]}>
            {showBaseline ? 'Showing: plain torch check' : `Plain torch: ${r.baseline.length} bright spots`}
          </Text>
        </Pressable>
      </View>

      {saveScansForTesting ? (
        <View style={styles.labelBox}>
          <Text style={styles.cardTitle}>Test label (developer)</Text>
          <Text style={styles.muted}>
            {labelMode ? 'Tap exactly on each real camera lens in the photo.' : 'Record where the real lens is, for measuring accuracy.'}
            {labelSaved ? `  Saved: ${labelSaved}` : ''}
          </Text>
          <View style={styles.toggles}>
            <Pressable style={styles.toggle} onPress={() => { setLabelMode(!labelMode); setLabelSaved(null); }}>
              <Text style={styles.toggleText}>{labelMode ? 'Done tapping' : 'Tap lens position'}</Text>
            </Pressable>
            <Pressable style={styles.toggle} onPress={() => setLabelPts([])}>
              <Text style={styles.toggleText}>Clear</Text>
            </Pressable>
            <Pressable
              style={[styles.toggle, styles.toggleOn]}
              onPress={() => {
                const json = JSON.stringify({ host: current.name, lenses: labelPts, at: Date.now() });
                Glint.writeLabel(r.scanId, json);
                setLabelSaved(labelPts.length ? `${labelPts.length} lens point(s)` : 'no lens in this object');
                setLabelMode(false);
              }}
            >
              <Text style={[styles.toggleText, { color: 'white' }]}>
                {labelPts.length ? `Save ${labelPts.length} lens point(s)` : 'Save: no lens here'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <View style={[styles.banner, r.flaggedCount > 0 ? styles.bannerWarn : styles.bannerOk]}>
        <Text style={styles.bannerTitle}>{headline(r.flaggedCount, r.uncertainCount)}</Text>
        {!r.enoughViews ? (
          <Text style={[styles.bannerBody, { color: colors.warn }]}>
            Only {r.alignedViews} view{r.alignedViews === 1 ? '' : 's'} could be lined up, so results are uncertain. Rescan,
            stepping right slowly with the object in the frame.
          </Text>
        ) : null}
        <Text style={styles.bannerBody}>
          {r.flaggedCount > 0
            ? 'Bright only with the torch and stayed in the same place on the object as you moved.'
            : `Checked ${r.alignedViews} of ${r.views} views. This does not prove the object is safe: a lens facing away may not reflect.`}
        </Text>
      </View>

      {active.map((s, i) => (
        <Pressable key={s.id} style={styles.card} onPress={() => router.push({ pathname: '/spot', params: { id: String(s.id) } })}>
          {s.cropLit ? <Image source={{ uri: s.cropLit }} style={styles.crop} /> : null}
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.cardTitle}>Spot {i + 1} · {bandLabel[s.band]}</Text>
            <Text style={styles.muted}>{s.reasons[0]}</Text>
            <Text style={styles.muted}>{s.reasons[1]}</Text>
          </View>
          <Text style={styles.chev}>›</Text>
        </Pressable>
      ))}

      {ignored.length > 0 ? <Text style={styles.section}>Ignored reflections ({r.ignoredCount})</Text> : null}
      {ignored.slice(0, 5).map((s) => (
        <View key={s.id} style={styles.ignoredRow}>
          <Text style={styles.ignoredDot}>•</Text>
          <Text style={[styles.muted, { flex: 1 }]}>{s.dropped ?? 'Weak or inconsistent reflection'}</Text>
        </View>
      ))}

      <Text style={styles.meta}>
        Analysed on this phone in {r.analysisMs} ms · {r.alignedViews}/{r.views} views aligned
      </Text>
      <View style={styles.actions}>
        <Pressable style={styles.secondary} onPress={() => router.replace('/scan')}>
          <Text style={styles.secondaryText}>Rescan</Text>
        </Pressable>
        <Pressable style={styles.primary} onPress={() => router.dismissTo('/')}>
          <Text style={styles.primaryText}>Next object</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { padding: 16, gap: 12, paddingBottom: 40 },
  title: { fontSize: 22, fontWeight: '800', color: colors.text },
  imageBox: { borderRadius: 16, overflow: 'hidden', backgroundColor: 'black' },
  ring: { position: 'absolute', width: 44, height: 44, borderRadius: 22, borderWidth: 3 },
  ringNum: { position: 'absolute', right: -8, top: -8, width: 20, height: 20, borderRadius: 10, textAlign: 'center', fontSize: 12, fontWeight: '800', overflow: 'hidden' },
  labelPt: { position: 'absolute', width: 32, height: 32, borderRadius: 16, borderWidth: 3, borderColor: '#22C55E' },
  labelBox: { backgroundColor: colors.card, borderRadius: 14, padding: 12, gap: 8, borderWidth: 1, borderColor: '#22C55E' },
  baseDot: { position: 'absolute', width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderColor: '#F87171', borderStyle: 'dashed' },
  toggles: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  toggle: { borderRadius: 999, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: colors.card },
  toggleOn: { backgroundColor: colors.bad, borderColor: colors.bad },
  toggleText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  banner: { borderRadius: 14, padding: 14, gap: 4 },
  bannerWarn: { backgroundColor: colors.warnSoft },
  bannerOk: { backgroundColor: colors.primarySoft },
  bannerTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
  bannerBody: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  card: { flexDirection: 'row', gap: 12, alignItems: 'center', backgroundColor: colors.card, borderRadius: 14, padding: 10, borderWidth: 1, borderColor: colors.border },
  crop: { width: 64, height: 64, borderRadius: 10, backgroundColor: 'black' },
  cardTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  chev: { fontSize: 26, color: colors.muted },
  section: { fontSize: 13, fontWeight: '700', color: colors.muted, marginTop: 6, textTransform: 'uppercase' },
  ignoredRow: { flexDirection: 'row', gap: 8 },
  ignoredDot: { color: colors.muted },
  muted: { fontSize: 13, color: colors.muted },
  meta: { fontSize: 12, color: colors.muted, marginTop: 6 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  primary: { flex: 1, backgroundColor: colors.primary, borderRadius: 999, paddingVertical: 14, alignItems: 'center' },
  primaryText: { color: 'white', fontWeight: '700' },
  secondary: { flex: 1, borderRadius: 999, paddingVertical: 14, alignItems: 'center', borderWidth: 1, borderColor: colors.primary },
  secondaryText: { color: colors.primary, fontWeight: '700' },
});
