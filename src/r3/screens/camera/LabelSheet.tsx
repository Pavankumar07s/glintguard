import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { type AnalysisResult } from '@glint';

import { MainButton, message, PanelHeader } from '../../parts';
import { useBack } from '../../shell';
import { K } from '../../tokens';

/**
 * Developer only, while "save scans" is on: tap the real lenses in the picture, or save "no lens". Writes the same label.json
 * beside the exported scan as the old result screen, for tools/eval.py.
 */
export function LabelSheet({ scan, host, onClose }: { scan: AnalysisResult; host: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [points, setPoints] = useState<[number, number][]>([]);
  useBack('photo', true, onClose);
  const scale = width / scan.width;
  const save = () => {
    let ok = false;
    try {
      ok = Glint.writeLabel(scan.scanId, JSON.stringify({ host, lenses: points, at: Date.now() }));
    } catch {
      // said below
    }
    message.show(ok ? { text: points.length > 0 ? `Label saved: ${points.length}` : 'Label saved: no lens', icon: 'ok' } : { text: 'Label not saved', icon: 'bad' });
    if (ok) onClose();
  };
  return (
    <View style={[StyleSheet.absoluteFill, styles.page, { paddingTop: insets.top }]} accessibilityViewIsModal>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <PanelHeader title="Label for testing" sub="Tap each real lens" onBack={onClose} />
        <Pressable
          accessibilityLabel="Picture of the scan" style={{ width, height: scan.height * scale }}
          onPress={(e) => {
            const { locationX, locationY } = e.nativeEvent;
            setPoints((p) => [...p, [Math.round(locationX / scale), Math.round(locationY / scale)]]);
          }}
        >
          <Image source={{ uri: scan.overview }} style={styles.fill} />
          {points.map(([x, y], i) => <View key={i} pointerEvents="none" style={[styles.point, { left: x * scale - 16, top: y * scale - 16 }]} />)}
        </Pressable>
        <View style={styles.actions}>
          <MainButton label={points.length > 0 ? `Save ${points.length}` : 'Save “no lens”'} onPress={save} />
          <MainButton label="Clear" tone="tile" disabled={points.length === 0} onPress={() => setPoints([])} />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { backgroundColor: K.night },
  fill: { width: '100%', height: '100%' },
  point: { position: 'absolute', width: 32, height: 32, borderRadius: 16, borderWidth: 3, borderColor: K.green },
  actions: { padding: 16, gap: 8 },
});
