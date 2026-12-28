import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { GlintCameraView, GlintCameraViewRef } from '@glint';
import { feedback } from '@/lib/feedback';
import { settings, useSettings } from '@/lib/settings';
import { store } from '@/lib/store';
import { useCameraPermission } from '@/lib/useCameraPermission';
import { useRoomLight } from '@/lib/useRoomLight';
import { links } from '@/r3/screens/links';
import { instead } from '@/r3/shell/instead';
import { CameraStage } from '@/ui/CameraStage';
import { LightWarning } from '@/ui/LightWarning';
import { ScanSettingsSheet } from '@/ui/ScanSettingsSheet';
import { IconButton, ModeTabs, PrimaryButton, ProgressDots, Shutter, Tabs, Tag, TextButton, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

type Phase = 'frame' | 'metering' | 'sweep' | 'analysing';

/**
 * 04 Object camera → 05 Guided scan → 06 Reflection analysis, on one live camera.
 * The camera stays open across phases so the sweep starts instantly.
 */
function ScanScreen() {
  const granted = useCameraPermission();
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const cam = useRef<GlintCameraViewRef>(null);
  const [focused, setFocused] = useState(true);
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState<Phase>('frame');
  const [saved, setSaved] = useState(0);
  const [slow, setSlow] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  const [sheet, setSheet] = useState(false);
  const cancelledAnalysis = useRef(false);
  const total = st.views;
  const light = useRoomLight(focused && phase !== 'analysing');

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      setPhase('frame');
      setHint(null);
      return () => setFocused(false);
    }, []),
  );

  // Hardware back during a sweep stops the sweep instead of leaving.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sheet) { setSheet(false); return true; }
      if (phase === 'metering' || phase === 'sweep') { cam.current?.cancelScan(); return true; }
      if (phase === 'analysing') { cancelledAnalysis.current = true; setPhase('frame'); return true; }
      return false;
    });
    return () => sub.remove();
  }, [phase, sheet]);

  if (granted === false) return <NoCamera />;
  if (granted === null) return <View style={{ flex: 1, backgroundColor: C.base }} />;

  const start = async () => {
    setSaved(0);
    setSlow(false);
    setHint(null);
    try {
      await cam.current?.startScan({
        views: total,
        stepDeg: 3,
        stableRadPerSec: 0.25,
        maxSeconds: 25,
        zoomRatio: 1, // 2x and 3x may switch to a lens further from the torch: not measured yet
        export: settings.get().saveScans,
      });
    } catch (e) {
      setHint(String(e).includes('E_NOT_READY') ? 'Camera is still starting. Try again.' : String(e));
    }
  };

  /** The camera could not be reopened by itself (GlintView already tried twice): start again from scratch. */
  const restartCamera = () => {
    setLost(false);
    setHint(null);
    setFocused(false);
    setTimeout(() => setFocused(true), 300);
  };

  const analyse = async (scanId: string) => {
    setPhase('analysing');
    cancelledAnalysis.current = false;
    try {
      const result = await Glint.analyzeScan(scanId, { sensitivity: settings.get().sensitivity });
      if (cancelledAnalysis.current) return;
      store.setCurrent({ scanId, name: store.nextName(), at: Date.now(), result });
      if (result.flaggedCount > 0) {
        feedback.alert();
        feedback.say(result.flaggedCount === 1 ? 'One spot to check.' : `${result.flaggedCount} spots to check.`);
      } else {
        feedback.done();
        feedback.say('No spots flagged in this scan.');
      }
      router.push('/result');
    } catch (e) {
      setPhase('frame');
      setHint('Analysis failed. Please rescan.');
    }
  };

  const sweeping = phase === 'metering' || phase === 'sweep';
  const instruction =
    phase === 'metering' ? 'Hold still' : slow ? 'Slow down' : saved === 0 ? 'Hold still' : 'Move slowly right';

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* top bar */}
      {sweeping || phase === 'analysing' ? (
        <TopBar
          left={<IconButton icon="close" label="Cancel scan" onPress={() => (phase === 'analysing' ? ((cancelledAnalysis.current = true), setPhase('frame')) : cam.current?.cancelScan())} />}
          right={sweeping ? <Tag text="TORCH PULSING" style={{ marginRight: 12 }} /> : null}
        />
      ) : (
        <TopBar
          left={
            <>
              <IconButton icon="help" label="How scanning works" onPress={() => router.push('/intro')} />
              <IconButton icon="grid" label={st.grid ? 'Hide grid' : 'Show grid'} color={st.grid ? C.focus : C.ink} onPress={() => settings.set({ grid: !st.grid })} />
            </>
          }
          right={
            <>
              <IconButton
                icon={st.previewTorch ? 'torch' : 'torchOff'}
                label={st.previewTorch ? 'Torch on while framing' : 'Torch off while framing'}
                onPress={() => settings.set({ previewTorch: !st.previewTorch })}
              />
              <IconButton icon="settings" label="Scan settings" onPress={() => setSheet(true)} />
            </>
          }
        />
      )}

      {/* live camera */}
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
            if (s === 'scanning') { setPhase('sweep'); feedback.say('Now move slowly to the right. Pause at each buzz.'); }
            if (s === 'cancelled') { setPhase('frame'); setHint('Scan stopped.'); }
          }}
          onProgress={(e) => {
            const p = e.nativeEvent;
            if (p.steady !== undefined) setSlow(!p.steady);
            if (p.warning) { setHint(p.warning); feedback.say(p.warning); }
            if (p.steady === false) feedback.say('Slow down.');
          }}
          onViewCaptured={(e) => {
            setSaved(e.nativeEvent.count);
            setSlow(false);
            feedback.step();
          }}
          onScanComplete={(e) => {
            const r = e.nativeEvent;
            if (r.views < 2) {
              setPhase('frame');
              setHint(r.views === 0 ? 'Couldn’t capture a steady view. Hold steadier, then move slowly right.' : 'Only one view captured. Keep moving right until the dots fill.');
              feedback.say('Let’s try again.');
              Glint.dropScan(r.scanId);
              return;
            }
            analyse(r.scanId);
          }}
          onCameraError={(e) => {
            const { message, closed, retrying } = e.nativeEvent;
            setPhase('frame');
            if (closed) { setReady(false); setLost(!retrying); }
            setHint(retrying ? 'The camera stopped. Starting it again…' : message);
          }}
        />
        {phase === 'analysing' ? <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(8,9,10,0.35)' }]} /> : null}
        <LightWarning level={light} />
      </CameraStage>

      {/* middle rail: mode tabs · sweep progress · analysis status */}
      <View style={styles.rail}>
        {phase === 'frame' ? (
          <>
            <ModeTabs value="object" />
            {hint ? <Txt v="caption" style={{ textAlign: 'center', paddingHorizontal: 20 }}>{hint}</Txt> : null}
            {lost ? <TextButton label="Restart camera" onPress={restartCamera} /> : null}
          </>
        ) : null}
        {sweeping ? (
          <View style={{ alignItems: 'center' }} accessibilityLiveRegion="polite" accessibilityLabel={`${instruction}. View ${Math.min(saved + 1, total)} of ${total}`}>
            <Txt v="bodyStrong">{instruction}</Txt>
            <View style={{ marginTop: 8 }}><ProgressDots total={total} saved={saved} /></View>
            <Txt v="mono" style={{ marginTop: 4 }}>
              {String(Math.min(saved + 1, total)).padStart(2, '0')} / {String(total).padStart(2, '0')}
            </Txt>
          </View>
        ) : null}
        {phase === 'analysing' ? (
          <View style={styles.status} accessibilityLiveRegion="polite">
            <ActivityIndicator color={C.ink} size="small" />
            <Txt v="bodyStrong" style={{ marginLeft: 12 }}>Checking reflections…</Txt>
          </View>
        ) : null}
      </View>

      {/* bottom controls */}
      <View style={[styles.controls, { marginBottom: insets.bottom + 16 }]}>
        <View style={styles.side}>
          {phase === 'frame' ? <IconButton icon="room" label="Room report" filled onPress={() => router.push('/report')} /> : null}
        </View>
        {phase === 'analysing' ? (
          <TextButton label="Cancel" tone="muted" onPress={() => { cancelledAnalysis.current = true; setPhase('frame'); }} />
        ) : (
          <Shutter
            mode={sweeping ? 'stop' : 'start'}
            label={sweeping ? 'Stop scan' : 'Start scan'}
            disabled={!ready && !sweeping}
            onPress={sweeping ? () => cam.current?.cancelScan() : start}
          />
        )}
        <View style={styles.side} />
      </View>

      {sheet ? <ScanSettingsSheet onClose={() => setSheet(false)} /> : null}
    </View>
  );
}

function NoCamera() {
  return (
    <View style={[styles.root, { justifyContent: 'center', padding: 20 }]}>
      <Txt v="heading">Camera access is off</Txt>
      <Txt v="body" style={{ color: C.muted, marginTop: 8, marginBottom: 24 }}>
        GlintGuard needs the camera to look for lens reflections. Pictures stay on this phone.
      </Txt>
      <PrimaryButton label="Try again" onPress={() => router.replace('/scan')} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  rail: { flex: 1, justifyContent: 'center', alignItems: 'center', minHeight: 96 },
  status: { flexDirection: 'row', alignItems: 'center' },
  controls: { height: 76, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 28 },
  side: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center' },
});

export default instead(ScanScreen, links.camera({ mode: 'object' }));
