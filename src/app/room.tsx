import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Path } from 'react-native-svg';

import { GlintCameraView, GlintCameraViewRef } from '@glint';
import { feedback } from '@/lib/feedback';
import { settings, useSettings } from '@/lib/settings';
import { store } from '@/lib/store';
import { useCameraPermission } from '@/lib/useCameraPermission';
import { useRoomLight } from '@/lib/useRoomLight';
import { links } from '@/r3/screens/links';
import { instead } from '@/r3/shell/instead';
import { CameraStage } from '@/ui/CameraStage';
import { LightWarning } from '@/ui/LightWarning';
import { IconButton, ModeTabs, Shutter, Tag, TextButton, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

type Phase = 'frame' | 'metering' | 'sweep' | 'analysing';

/** Room scan: stand in the middle, turn slowly in a full circle while the torch pulses. */
function RoomScan() {
  const granted = useCameraPermission();
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const cam = useRef<GlintCameraViewRef>(null);
  const [focused, setFocused] = useState(true);
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState<Phase>('frame');
  const [bins, setBins] = useState<boolean[]>(() => Array(36).fill(false));
  const [heading, setHeading] = useState(0);
  const [found, setFound] = useState({ look: 0, unsure: 0 });
  const [slow, setSlow] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  const lastLook = useRef(0);
  const light = useRoomLight(focused && phase !== 'analysing');

  useFocusEffect(useCallback(() => { setFocused(true); setPhase('frame'); return () => setFocused(false); }, []));
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (phase === 'metering' || phase === 'sweep') { cam.current?.cancelScan(); return true; }
      if (phase === 'analysing') return true; // the map is being built; leaving would lose it
      return false;
    });
    return () => sub.remove();
  }, [phase]);

  if (granted === false) return <View style={styles.root} />;
  const covered = bins.filter(Boolean).length * 10;
  const sweeping = phase === 'metering' || phase === 'sweep';

  const start = async () => {
    setBins(Array(36).fill(false));
    setFound({ look: 0, unsure: 0 });
    lastLook.current = 0;
    setHint(null);
    try {
      await cam.current?.startScan({
        // 0 EV (not -1): at room distances the torch is weak, so keep lens glints bright enough
        room: true, stepDeg: 6, stableRadPerSec: 0.25, maxSeconds: 180, evBias: 0,
        sensitivity: settings.get().sensitivity, export: false,
      });
    } catch {
      setHint('Camera is still starting. Try again.');
    }
  };

  /** The camera could not be reopened by itself (GlintView already tried twice): start again from scratch. */
  const restartCamera = () => {
    setLost(false);
    setHint(null);
    setFocused(false);
    setTimeout(() => setFocused(true), 300);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={
          sweeping ? <IconButton icon="close" label="Cancel room scan" onPress={() => cam.current?.cancelScan()} />
            : phase === 'analysing' ? null
            : <IconButton icon="help" label="How room scan works" onPress={() => router.push('/intro')} />
        }
        right={sweeping ? <Tag text="TORCH PULSING" style={{ marginRight: 12 }} /> : phase === 'analysing' ? null : <IconButton icon="settings" label="Settings" onPress={() => router.push('/settings')} />}
      />
      <CameraStage grid={st.grid}>
        <GlintCameraView
          ref={cam}
          style={StyleSheet.absoluteFill}
          active={focused}
          facing="back"
          previewTorch={st.previewTorch && phase === 'frame'}
          onState={(e) => {
            const s = e.nativeEvent.state;
            if (s === 'ready') { setReady(true); setLost(false); setHint(null); }
            if (s === 'metering') { setPhase('metering'); feedback.say('Hold still.'); }
            if (s === 'scanning') { setPhase('sweep'); feedback.say('Now turn slowly in a full circle.'); }
            if (s === 'analysing') setPhase('analysing');
            if (s === 'cancelled') { setPhase('frame'); setHint('Room scan stopped.'); }
          }}
          onProgress={(e) => {
            const p = e.nativeEvent;
            if (p.steady !== undefined) setSlow(!p.steady);
            if (p.steady === false) feedback.say('Slower.');
            if (p.roomLook !== undefined) {
              setFound({ look: p.roomLook, unsure: 0 });
              if (p.roomLook > lastLook.current) { lastLook.current = p.roomLook; feedback.alert(); }
            }
          }}
          onViewCaptured={(e) => {
            const v = e.nativeEvent;
            const rel = v.relBearing ?? 0;
            setHeading(rel);
            // same 10° grid native uses for auto-finish and the map
            if (v.bin !== undefined && v.bin >= 0) setBins((b) => { const n = b.slice(); n[v.bin!] = true; return n; });
            setSlow(false);
            feedback.tick();
          }}
          onScanComplete={(e) => {
            const r = e.nativeEvent;
            if (!r.roomResult || !Array.isArray(r.roomResult.spots) || r.roomResult.error || r.views < 3) {
              setPhase('frame');
              setHint(r.roomResult?.error ? `Couldn’t build the room map: ${r.roomResult.error}.` : 'Not enough of the room was captured. Turn slowly and pause briefly every step.');
              return;
            }
            store.setRoom(r.roomResult);
            const n = r.roomResult.flaggedCount;
            if (n > 0) { feedback.alert(); feedback.say(n === 1 ? 'One spot to check in this room.' : `${n} spots to check in this room.`); }
            else { feedback.done(); feedback.say('Room scan finished. No spots flagged.'); }
            router.push('/room-result');
          }}
          onCameraError={(e) => {
            const { message, closed, retrying } = e.nativeEvent;
            setPhase('frame');
            if (closed) { setReady(false); setLost(!retrying); }
            setHint(retrying ? 'The camera stopped. Starting it again…' : message);
          }}
        />
        {sweeping ? <Crosshair /> : null}
        <LightWarning level={light} />
      </CameraStage>

      <View style={styles.rail}>
        {phase === 'frame' ? (
          <>
            <ModeTabs value="room" />
            <Txt v="caption" style={{ textAlign: 'center', paddingHorizontal: 24, marginTop: 4 }}>
              {hint ?? 'Stand in the middle of the room. Tap, then turn slowly in a full circle.'}
            </Txt>
            {lost ? <TextButton label="Restart camera" onPress={restartCamera} /> : null}
          </>
        ) : null}
        {sweeping ? (
          <View style={styles.sweepRow}>
            <Dial bins={bins} heading={heading} />
            <View style={{ marginLeft: 16, flex: 1 }}>
              <Txt v="bodyStrong">{phase === 'metering' ? 'Hold still' : slow ? 'Slow down' : 'Turn slowly'}</Txt>
              <Txt v="mono" style={{ marginTop: 4 }}>{covered}° OF 360°</Txt>
              <Txt v="caption" style={{ marginTop: 2, color: found.look ? C.focus : C.muted }}>
                {found.look ? `${found.look} spot${found.look > 1 ? 's' : ''} to check so far` : 'Nothing flagged so far'}
              </Txt>
            </View>
          </View>
        ) : null}
        {phase === 'analysing' ? (
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <ActivityIndicator color={C.ink} />
            <Txt v="bodyStrong" style={{ marginLeft: 12 }}>Building the room map…</Txt>
          </View>
        ) : null}
      </View>

      <View style={[styles.controls, { marginBottom: insets.bottom + 16 }]}>
        <View style={styles.side}>
          {phase === 'frame' ? <IconButton icon="room" label="Room report" filled onPress={() => router.push('/report')} /> : null}
        </View>
        {phase === 'analysing' ? <View style={{ width: 76 }} /> : (
          <Shutter
            mode={sweeping ? 'stop' : 'start'}
            label={sweeping ? 'Finish room scan' : 'Start room scan'}
            disabled={!ready && !sweeping}
            onPress={phase === 'sweep' ? () => cam.current?.finishScan() : phase === 'metering' ? () => cam.current?.cancelScan() : start}
          />
        )}
        <View style={styles.side} />
      </View>
    </View>
  );
}

/** 360° coverage: filled arcs where the sweep has been, a needle for where you face now. */
function Dial({ bins, heading }: { bins: boolean[]; heading: number }) {
  const S = 88, r = 38, c = S / 2;
  const arc = (i: number) => {
    const a0 = ((i * 10 - 90) * Math.PI) / 180, a1 = (((i + 1) * 10 - 90) * Math.PI) / 180;
    return `M ${c + r * Math.cos(a0)} ${c + r * Math.sin(a0)} A ${r} ${r} 0 0 1 ${c + r * Math.cos(a1)} ${c + r * Math.sin(a1)}`;
  };
  const h = ((heading - 90) * Math.PI) / 180;
  return (
    <Svg width={S} height={S} accessibilityLabel={`${bins.filter(Boolean).length * 10} degrees of the room covered`}>
      <Circle cx={c} cy={c} r={r} stroke={C.rule} strokeWidth={6} fill="none" />
      {bins.map((b, i) => (b ? <Path key={i} d={arc(i)} stroke={C.ink} strokeWidth={6} fill="none" /> : null))}
      <Line x1={c} y1={c} x2={c + (r - 10) * Math.cos(h)} y2={c + (r - 10) * Math.sin(h)} stroke={C.brand} strokeWidth={3} strokeLinecap="round" />
      <Circle cx={c} cy={c} r={4} fill={C.ink} />
    </Svg>
  );
}

function Crosshair() {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
      <View style={{ width: 28, height: 28, borderRadius: 14, borderWidth: 1.5, borderColor: 'rgba(243,243,240,0.7)' }} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  rail: { flex: 1, justifyContent: 'center', alignItems: 'center', minHeight: 110 },
  sweepRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 24, alignSelf: 'stretch' },
  controls: { height: 76, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 28 },
  side: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center' },
});

export default instead(RoomScan, links.camera());
