import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlintCameraView, type IrMark, type ProgressEvent } from '@glint';
import { feedback } from '@/lib/feedback';
import { settings, useSettings } from '@/lib/settings';
import { useCameraPermission } from '@/lib/useCameraPermission';
import { CameraStage } from '@/ui/CameraStage';
import { IconButton, ModeTabs, PrimaryButton, Tag, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

/**
 * 09 Infrared: many night-vision cameras light the room with infrared LEDs. Phone cameras
 * (front ones especially, which often lack an IR-cut filter) see them as a faint purple glow.
 */
export default function Infrared() {
  const granted = useCameraPermission();
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const [focused, setFocused] = useState(true);
  const [zoom, setZoom] = useState(1);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  const front = st.irCamera === 'front';
  const [marks, setMarks] = useState<IrMark[]>([]);
  const [dark, setDark] = useState(true);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const frame = useRef({ w: 960, h: 1280 });
  const seen = useRef(new Set<number>());
  const lastCue = useRef(0);

  const onProgress = useCallback((e: { nativeEvent: ProgressEvent }) => {
    const p = e.nativeEvent;
    if (!p.ir) return;
    if (p.frameW && p.frameH) frame.current = { w: p.frameW, h: p.frameH };
    setMarks(p.ir);
    // a bright room hides IR glows (auto exposure darkens them): ask for the lights off
    setDark((d) => (p.irMean === undefined ? d : d ? p.irMean < 110 : p.irMean < 90));
    const fresh = p.ir.filter((m) => !seen.current.has(m.id));
    fresh.forEach((m) => seen.current.add(m.id));
    if (fresh.length) console.log(`GLINT_IR ${JSON.stringify({ mean: Math.round(p.irMean ?? -1), marks: p.ir.map((m) => ({ n: m.n, s: m.strength, t: m.tint, miss: m.misses })) })}`);
    const now = Date.now();
    if (fresh.length && now - lastCue.current > 4000) {
      lastCue.current = now;
      feedback.alert();
      feedback.say('Possible infrared light. Look at the ring.');
    }
  }, []);

  // frame-normalised mark -> stage point (the preview is centre-cropped to fill the stage)
  const place = (m: IrMark) => {
    const { w: fw, h: fh } = frame.current;
    const k = Math.max(stage.w / fw, stage.h / fh);
    return { x: stage.w / 2 + (m.x - 0.5) * fw * k, y: stage.h / 2 + (m.y - 0.5) * fh * k, r: Math.max(18, Math.min(44, m.r * fw * k)) };
  };
  const shown = stage.w ? marks.map((m) => ({ m, ...place(m) })).filter((p) => p.x > 0 && p.y > 0 && p.x < stage.w && p.y < stage.h) : [];

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={
          <>
            <IconButton icon="help" label="How scanning works" onPress={() => router.push('/intro')} />
            <IconButton icon="grid" label={st.grid ? 'Hide grid' : 'Show grid'} color={st.grid ? C.focus : C.ink} onPress={() => settings.set({ grid: !st.grid })} />
          </>
        }
        right={<Tag text={front ? 'FRONT CAMERA' : 'REAR CAMERA'} style={{ marginRight: 12 }} />}
      />
      <CameraStage grid={st.grid} zoom={zoom} onZoom={setZoom}>
        {granted ? (
          <GlintCameraView
            style={StyleSheet.absoluteFill}
            active={focused}
            facing={front ? 'front' : 'back'}
            zoom={zoom}
            irDetect={focused}
            onProgress={onProgress}
          />
        ) : null}
        <View pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={(e) => setStage({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
          {shown.map(({ m, x, y, r }) => (
            <View
              key={m.id}
              style={{
                position: 'absolute', left: x - r, top: y - r, width: r * 2, height: r * 2, borderRadius: r,
                borderWidth: 3, borderColor: C.danger,
                // held for ~1 s after the glow was last seen, fading out instead of blinking
                opacity: m.misses <= 2 ? 1 : Math.max(0.3, 1 - (m.misses - 2) / 12),
              }}
            >
              <View style={[styles.badge, { left: r * 2 - 4, top: -10 }]}>
                <Txt v="mono" style={{ color: C.ink, fontSize: 11 }}>{m.n}</Txt>
              </View>
            </View>
          ))}
        </View>
      </CameraStage>
      <View style={styles.rail}>
        <Txt v="bodyStrong" style={{ textAlign: 'center', paddingHorizontal: 20 }}>
          {shown.length
            ? `${shown.length} possible infrared light${shown.length === 1 ? '' : 's'}. Check ${shown.length === 1 ? 'the ring' : 'each ring'}.`
            : dark
              ? 'Pan slowly. Glows are marked for you.'
              : 'Too bright for infrared. Turn the lights off.'}
        </Txt>
        {shown.length ? (
          <Txt v="caption" style={{ textAlign: 'center', paddingHorizontal: 24 }}>
            Remote controls, chargers and smart devices glow too. A ring of glows aimed at the bed or shower is the warning sign.
          </Txt>
        ) : (
          <Txt v="caption" style={{ textAlign: 'center', paddingHorizontal: 24 }}>{front ? 'Front camera sees infrared best.' : 'Pan slowly across the room.'}</Txt>
        )}
        <ModeTabs value="infrared" />
      </View>
      <View style={[styles.controls, { marginBottom: insets.bottom + 16 }]}>
        <IconButton icon="room" label="Room report" filled onPress={() => router.push('/report')} />
        <PrimaryButton label="Lights-off test" onPress={() => router.push('/dark-trigger')} style={{ flex: 1, marginHorizontal: 12 }} />
        <IconButton icon="switch" label={front ? 'Use rear camera' : 'Use front camera'} filled onPress={() => settings.set({ irCamera: front ? 'back' : 'front' })} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  rail: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 8, minHeight: 96 },
  badge: { position: 'absolute', minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, backgroundColor: C.danger, alignItems: 'center', justifyContent: 'center' },
  controls: { height: 76, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 28 },
});
