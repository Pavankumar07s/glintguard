import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import Glint, { CameraInfo, CameraProbeResult } from '@glint';
import { Check, DevCard, DevScreen, DEV, KV, LogLine } from '@/ui/Dev';
import { SectionHead } from '@/ui/controls';
import { C, T } from '@/ui/theme';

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
    ['Logical multi-camera', c.capabilities.includes('LOGICAL_MULTI_CAMERA'), c.physicalIds?.join(', ')],
  ];
}

function CameraCard({ c }: { c: CameraInfo }) {
  const list = checks(c);
  const passed = list.filter(([, ok]) => ok).length;
  return (
    <DevCard
      title={`Camera ${c.id} · ${c.facing}${c.parentId ? ` · physical of ${c.parentId}` : ''}`}
      meta={`${c.hardwareLevel} · ${c.pixelArray} · f ${c.focalLengthsMm?.join('/')} mm · ${passed}/${list.length} checks`}
    >
      {c.error ? <LogLine text={c.error} level="bad" /> : null}
      {list.map(([label, ok, note]) => <Check key={label} label={label} ok={ok} note={note} />)}
      <View style={{ height: 8 }} />
      <KV k="YUV sizes" v={c.yuvSizes?.slice(0, 4).join(', ') ?? '—'} />
      <KV k="FPS ranges" v={c.fpsRanges?.join(', ') ?? '—'} />
    </DevCard>
  );
}

/** Dev: what each camera on this phone can do (Camera2), plus a full JSON dump to logcat as GLINT_PROBE. */
export default function ProbeScreen() {
  const [result, setResult] = useState<CameraProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Glint.probeCameras()
      .then((r) => {
        setResult(r);
        // One line for each camera: logcat cuts long lines. adb logcat -d -s ReactNativeJS:I
        const { cameras, ...phone } = r;
        console.log('GLINT_PROBE ' + JSON.stringify(phone));
        cameras.forEach((c) => console.log('GLINT_PROBE ' + JSON.stringify(c)));
      })
      .catch((e) => setError(String(e)));
  }, []);

  const back = result?.cameras.find((c) => c.facing === 'back');
  return (
    <DevScreen title="Camera probe" tag="DEV" log={result ? () => JSON.stringify(result, null, 1) : undefined}>
      {error ? <LogLine text={error} level="bad" /> : null}
      {!result && !error ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 24 }}>
          <ActivityIndicator color={C.muted} />
          <Text style={T.caption}>Probing cameras…</Text>
        </View>
      ) : null}
      {result ? (
        <>
          <DevCard title={`${String(result.device.manufacturer)} ${String(result.device.model)}`}>
            <KV k="Chip" v={String(result.device.soc)} />
            <KV k="Android" v={`${String(result.device.release)} (SDK ${String(result.device.sdk)})`} />
            <Check label="Gyroscope" ok={!!result.sensors.gyroscope} />
            <Check label="Rotation vector" ok={!!result.sensors.rotationVector} />
            <Check label="Rear torch for the glint scan" ok={back ? !!back.flashAvailable : false} />
          </DevCard>
          <SectionHead title="Cameras" count={result.cameras.length} />
          {result.cameras.map((c) => <CameraCard key={c.id} c={c} />)}
          {result.physicalCameras.length ? <SectionHead title="Physical cameras" count={result.physicalCameras.length} /> : null}
          {result.physicalCameras.map((c) => <CameraCard key={`p${c.id}`} c={c} />)}
          <Text style={[T.caption, { color: DEV.unknown }]}>Full dump in logcat as GLINT_PROBE.</Text>
        </>
      ) : null}
    </DevScreen>
  );
}
