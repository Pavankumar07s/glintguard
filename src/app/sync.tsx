import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { GlintCameraView, GlintCameraViewRef, ScanCompleteEvent } from '@glint';
import { colors } from '@/lib/theme';
import { useCameraPermission } from '@/lib/useCameraPermission';

/**
 * Dev screen: checks that torch pulses line up with frames on this phone.
 * Shows each frame's centre brightness, coloured by the lit/unlit label the app assigned.
 */
export default function SyncTest() {
  const granted = useCameraPermission();
  const cam = useRef<GlintCameraViewRef>(null);
  const [status, setStatus] = useState('Starting camera…');
  const [hint, setHint] = useState('');
  const [result, setResult] = useState<ScanCompleteEvent | null>(null);
  const [runLength, setRunLength] = useState(4);

  if (granted === false) return <Text style={{ padding: 16 }}>Camera permission is needed.</Text>;
  if (granted === null) return null;

  const run = () => {
    setResult(null);
    cam.current?.startScan({ views: 3, stepDeg: 3, runLength, dropFirst: 1, maxSeconds: 10, diagnostic: true, export: true });
  };

  const diag = result?.diagnostics ?? [];
  const lumas = diag.map((d) => d.luma);
  const lo = Math.min(...lumas, 255);
  const hi = Math.max(...lumas, 0);

  return (
    <ScrollView contentContainerStyle={styles.root}>
      <View style={styles.preview}>
        <GlintCameraView
          ref={cam}
          style={StyleSheet.absoluteFill}
          onState={(e) => setStatus(e.nativeEvent.message)}
          onProgress={(e) => setHint(e.nativeEvent.warning ?? e.nativeEvent.hint ?? '')}
          onViewCaptured={(e) => setHint(`View ${e.nativeEvent.count}/${e.nativeEvent.target} captured`)}
          onScanComplete={(e) => {
            setResult(e.nativeEvent);
            setStatus(`Done: ${e.nativeEvent.reason}`);
            const { diagnostics, ...rest } = e.nativeEvent;
            console.log('GLINT_SCAN ' + JSON.stringify(rest));
            console.log('GLINT_DIAG ' + JSON.stringify(diagnostics));
          }}
          onCameraError={(e) => setStatus('Error: ' + e.nativeEvent.message)}
        />
      </View>
      <Text style={styles.status}>{status}</Text>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}

      <View style={styles.row}>
        {[2, 3, 4, 6].map((r) => (
          <Pressable key={r} onPress={() => setRunLength(r)} style={[styles.chip, runLength === r && styles.chipOn]}>
            <Text style={{ color: runLength === r ? 'white' : colors.text }}>{r} on / {r} off</Text>
          </Pressable>
        ))}
      </View>
      <Pressable style={styles.button} onPress={run}>
        <Text style={styles.buttonText}>Run torch sync test</Text>
      </Pressable>

      {result ? (
        <View style={styles.card}>
          <Text style={styles.line}>
            Torch lag: {result.torchLag} frames · views {result.views} · frames {result.frames}
          </Text>
          <Text style={styles.line}>
            Exposure {(result.exposureNs / 1e6).toFixed(1)} ms · ISO {result.iso} · manual {String(result.manualSensor)}
          </Text>
          <Text style={styles.meta}>Saved: {result.exportedTo ?? 'not exported'}</Text>
          <View style={styles.bars}>
            {diag.slice(0, 120).map((d) => (
              <View
                key={d.i}
                style={{
                  width: 3,
                  height: 8 + (72 * (d.luma - lo)) / Math.max(1, hi - lo),
                  backgroundColor: d.lit === null ? '#D1D5DB' : d.lit ? '#F59E0B' : '#1F2937',
                }}
              />
            ))}
          </View>
          <Text style={styles.meta}>orange = labelled lit · dark = unlit · grey = dropped / calibrating</Text>
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { padding: 16, gap: 12 },
  preview: { height: 420, borderRadius: 16, overflow: 'hidden', backgroundColor: 'black' },
  status: { fontSize: 16, fontWeight: '600', color: colors.text },
  hint: { fontSize: 14, color: colors.warn },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: { borderRadius: 999, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 6 },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  button: { backgroundColor: colors.primary, borderRadius: 999, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: 'white', fontWeight: '600', fontSize: 16 },
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 14, gap: 6, borderWidth: 1, borderColor: colors.border },
  line: { fontSize: 14, color: colors.text },
  meta: { fontSize: 12, color: colors.muted },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 1, height: 84, marginTop: 6 },
});
