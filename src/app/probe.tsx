import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import Glint, { CameraInfo, CameraProbeResult } from '@glint';
import { colors } from '@/lib/theme';

/** What GlintGuard needs from a camera, as pass / fail / unknown lines. */
function checks(c: CameraInfo): [string, boolean | undefined, string?][] {
  const manual = c.capabilities.includes('MANUAL_SENSOR');
  return [
    ['Torch / flash', c.flashAvailable],
    ['AE lock', c.aeLockAvailable],
    ['AWB lock', c.awbLockAvailable],
    ['Manual ISO + shutter', manual, manual ? `ISO ${c.isoRange?.join('–')}` : undefined],
    ['Torch strength levels', (c.torchStrengthMax ?? 1) > 1, `max ${c.torchStrengthMax ?? 'n/a'}`],
    ['Zoom ratio', c.zoomRatioRange ? c.zoomRatioRange[1] > 1 : undefined, c.zoomRatioRange?.join('–')],
    ['Logical multi-camera', c.capabilities.includes('LOGICAL_MULTI_CAMERA'), c.physicalIds?.join(',')],
  ];
}

function CameraCard({ c }: { c: CameraInfo }) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>
        Camera {c.id} · {c.facing} {c.parentId ? `(physical of ${c.parentId})` : ''}
      </Text>
      <Text style={styles.meta}>
        {c.hardwareLevel} · {c.pixelArray} · f={c.focalLengthsMm?.join('/')}mm
      </Text>
      {c.error ? <Text style={{ color: colors.bad }}>{c.error}</Text> : null}
      {checks(c).map(([label, ok, note]) => (
        <Text key={label} style={styles.line}>
          <Text style={{ color: ok === undefined ? colors.muted : ok ? colors.ok : colors.bad }}>
            {ok === undefined ? '?' : ok ? '✓' : '✗'}
          </Text>{' '}
          {label}
          {note ? <Text style={styles.meta}>  {note}</Text> : null}
        </Text>
      ))}
      <Text style={styles.meta}>YUV: {c.yuvSizes?.slice(0, 4).join(', ')}</Text>
      <Text style={styles.meta}>FPS: {c.fpsRanges?.join(', ')}</Text>
    </View>
  );
}

export default function ProbeScreen() {
  const [result, setResult] = useState<CameraProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Glint.probeCameras()
      .then((r) => {
        setResult(r);
        // Full dump to logcat (tag ReactNativeJS) so it can be read with `adb logcat`.
        console.log('GLINT_PROBE ' + JSON.stringify(r));
      })
      .catch((e) => setError(String(e)));
  }, []);

  return (
    <ScrollView contentContainerStyle={styles.root}>
      {error ? <Text style={{ color: colors.bad }}>{error}</Text> : null}
      {!result && !error ? <Text>Probing cameras…</Text> : null}
      {result ? (
        <>
          <Text style={styles.meta}>
            {String(result.device.manufacturer)} {String(result.device.model)} · {String(result.device.soc)} · Android{' '}
            {String(result.device.release)} (SDK {String(result.device.sdk)})
          </Text>
          <Text style={styles.meta}>
            Gyro {result.sensors.gyroscope ? '✓' : '✗'} · Rotation vector {result.sensors.rotationVector ? '✓' : '✗'}
          </Text>
          {result.cameras.map((c) => (
            <CameraCard key={c.id} c={c} />
          ))}
          {result.physicalCameras.map((c) => (
            <CameraCard key={`p${c.id}`} c={c} />
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { padding: 16, gap: 12 },
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 14, gap: 4, borderWidth: 1, borderColor: colors.border },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  line: { fontSize: 14, color: colors.text },
  meta: { fontSize: 12, color: colors.muted },
});
