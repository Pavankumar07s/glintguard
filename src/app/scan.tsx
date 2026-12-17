import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { GlintCameraView, GlintCameraViewRef } from '@glint';
import { feedback } from '@/lib/feedback';
import { store } from '@/lib/store';
import { colors } from '@/lib/theme';
import { useCameraPermission } from '@/lib/useCameraPermission';

const VIEWS = 5;
type Phase = 'frame' | 'metering' | 'sweep' | 'analysing' | 'error';

export default function ScanScreen() {
  const granted = useCameraPermission();
  const insets = useSafeAreaInsets();
  const cam = useRef<GlintCameraViewRef>(null);
  const [phase, setPhase] = useState<Phase>('frame');
  const [ready, setReady] = useState(false);
  const [msg, setMsg] = useState('Fill the frame with one object, about an arm’s length away.');
  const [hint, setHint] = useState('');
  const [views, setViews] = useState(0);
  const [stepFrac, setStepFrac] = useState(0); // 0..1 progress toward the next view (gyro yaw)
  const [tooFast, setTooFast] = useState(false);
  const [name, setName] = useState('');

  useEffect(() => {
    feedback.say('Point at one object and tap the button.');
    return () => feedback.setVoice(true);
  }, []);

  if (granted === false) return <Text style={{ padding: 16 }}>GlintGuard needs the camera to check for lenses.</Text>;
  if (granted === null) return null;

  const start = async () => {
    setViews(0);
    setHint('');
    try {
      await cam.current?.startScan({
        views: VIEWS,
        stepDeg: 3,
        stableRadPerSec: 0.25,
        maxSeconds: 25,
        export: store.get().saveScansForTesting,
      });
    } catch (e) {
      setPhase('error');
      setMsg(String(e));
    }
  };

  const analyse = async (scanId: string) => {
    setPhase('analysing');
    setMsg('Checking reflections on this phone…');
    try {
      const result = await Glint.analyzeScan(scanId);
      const label = name.trim() || `Object ${store.get().objects.length + 1}`;
      store.setCurrent({ scanId, name: label, at: Date.now(), result });
      if (result.flaggedCount > 0) {
        feedback.alert();
        feedback.say(`${result.flaggedCount} spot worth a closer look.`);
      } else {
        feedback.done();
        feedback.say('Nothing flagged on this object.');
      }
      router.replace('/result');
    } catch (e) {
      setPhase('error');
      setMsg('Analysis failed: ' + String(e));
    }
  };

  const busy = phase === 'metering' || phase === 'sweep' || phase === 'analysing';

  return (
    <View style={styles.root}>
      <GlintCameraView
        ref={cam}
        style={StyleSheet.absoluteFill}
        onState={(e) => {
          const { state, message } = e.nativeEvent;
          if (state === 'ready') setReady(true);
          if (state === 'metering') { setPhase('metering'); setMsg(message); feedback.say('Hold still.'); }
          if (state === 'scanning') {
            setPhase('sweep');
            setMsg('Step slowly to the right, keeping the object in the frame.');
            feedback.say('Now step slowly to the right. Pause at each buzz.');
          }
          if (state === 'cancelled') { setPhase('frame'); setMsg('Scan stopped. Frame the object and try again.'); }
        }}
        onProgress={(e) => {
          const p = e.nativeEvent;
          if (p.degrees !== undefined && p.stepDeg) setStepFrac(Math.min(1, p.degrees / p.stepDeg));
          if (p.steady !== undefined) setTooFast(!p.steady);
          if (p.warning) { setHint(p.warning); feedback.say(p.warning); }
          else if (p.hint) setHint(p.hint);
          if (p.hint?.startsWith('Too fast')) feedback.say('Slower.');
        }}
        onViewCaptured={(e) => {
          setViews(e.nativeEvent.count);
          setStepFrac(0);
          feedback.step();
          setHint(e.nativeEvent.count < VIEWS ? 'Got it. Keep stepping right.' : 'Done');
        }}
        onScanComplete={(e) => {
          const r = e.nativeEvent;
          if (r.views < 2) {
            setPhase('frame');
            setMsg(r.views === 0 ? 'Could not capture a steady view. Hold steadier or move closer.' : 'Only one view captured. Step to the right a little further next time.');
            feedback.say('Let’s try again. Move a little further to the right.');
            Glint.dropScan(r.scanId);
            return;
          }
          analyse(r.scanId);
        }}
        onCameraError={(e) => { setPhase('error'); setMsg(e.nativeEvent.message); }}
      />

      {/* framing guide */}
      <View pointerEvents="none" style={styles.frameGuide}>
        {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
          <View key={c} style={[styles.corner, styles[c]]} />
        ))}
      </View>

      <View style={[styles.top, { paddingTop: insets.top + 8 }]}>
        <Text style={styles.topText}>
          {phase === 'sweep' ? `View ${Math.min(views + 1, VIEWS)} of ${VIEWS} · torch pulsing` : phase === 'metering' ? 'Exposure & focus locking' : 'Frame the object'}
        </Text>
        <View style={styles.dots}>
          {Array.from({ length: VIEWS }).map((_, i) => (
            <View key={i} style={[styles.dot, i < views && styles.dotOn]} />
          ))}
        </View>
      </View>

      <View style={[styles.bottom, { paddingBottom: insets.bottom + 16 }]}>
        <Text style={styles.msg}>{msg}</Text>
        {phase === 'sweep' ? (
          <View style={styles.stepRow}>
            <Text style={styles.stepLabel}>{tooFast ? 'Slow down' : stepFrac >= 1 ? 'Hold still…' : 'Step right'}</Text>
            <View style={styles.stepTrack}>
              <View style={[styles.stepFill, { width: `${Math.round(stepFrac * 100)}%`, backgroundColor: tooFast ? '#F87171' : stepFrac >= 1 ? '#5EEAD4' : '#FCD34D' }]} />
            </View>
            <Text style={styles.stepArrow}>▸</Text>
          </View>
        ) : null}
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
        {phase === 'frame' || phase === 'error' ? (
          <>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder="What is it? (e.g. bedside clock)"
              placeholderTextColor="#9CA3AF"
              style={styles.input}
            />
            <Pressable disabled={!ready} onPress={start} style={[styles.shutter, !ready && { opacity: 0.4 }]}>
              <View style={styles.shutterInner} />
            </Pressable>
            <Text style={styles.small}>{ready ? 'Tap to start · about 5–10 seconds' : 'Starting camera…'}</Text>
          </>
        ) : null}
        {busy ? (
          <View style={{ alignItems: 'center', gap: 10 }}>
            {phase === 'analysing' ? <ActivityIndicator color="white" /> : null}
            {phase !== 'analysing' ? (
              <Pressable onPress={() => cam.current?.cancelScan()} style={styles.cancel}>
                <Text style={{ color: 'white', fontWeight: '600' }}>Cancel</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <Text style={styles.privacy}>Processed on this phone. Frames are deleted after the scan.</Text>
      </View>
    </View>
  );
}

const C = 34;
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'black' },
  frameGuide: { position: 'absolute', left: '10%', right: '10%', top: '22%', bottom: '30%' },
  corner: { position: 'absolute', width: C, height: C, borderColor: 'white' },
  tl: { left: 0, top: 0, borderLeftWidth: 3, borderTopWidth: 3 },
  tr: { right: 0, top: 0, borderRightWidth: 3, borderTopWidth: 3 },
  bl: { left: 0, bottom: 0, borderLeftWidth: 3, borderBottomWidth: 3 },
  br: { right: 0, bottom: 0, borderRightWidth: 3, borderBottomWidth: 3 },
  top: { position: 'absolute', left: 0, right: 0, top: 0, alignItems: 'center', gap: 8, backgroundColor: 'rgba(0,0,0,0.35)', paddingBottom: 10 },
  topText: { color: 'white', fontWeight: '600' },
  dots: { flexDirection: 'row', gap: 6 },
  dot: { width: 22, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.35)' },
  dotOn: { backgroundColor: '#5EEAD4' },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, gap: 10, alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.55)' },
  msg: { color: 'white', fontSize: 16, fontWeight: '600', textAlign: 'center' },
  hint: { color: '#FCD34D', fontSize: 14, textAlign: 'center' },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'stretch' },
  stepLabel: { color: 'white', fontWeight: '700', width: 92 },
  stepTrack: { flex: 1, height: 10, borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.2)', overflow: 'hidden' },
  stepFill: { height: 10, borderRadius: 5 },
  stepArrow: { color: 'white', fontSize: 22, fontWeight: '800' },
  input: { alignSelf: 'stretch', backgroundColor: 'rgba(255,255,255,0.12)', color: 'white', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 },
  shutter: { width: 74, height: 74, borderRadius: 37, borderWidth: 4, borderColor: 'white', alignItems: 'center', justifyContent: 'center' },
  shutterInner: { width: 58, height: 58, borderRadius: 29, backgroundColor: 'white' },
  small: { color: '#D1D5DB', fontSize: 12 },
  cancel: { borderWidth: 1, borderColor: 'white', borderRadius: 999, paddingHorizontal: 22, paddingVertical: 8 },
  privacy: { color: '#9CA3AF', fontSize: 11, marginTop: 4 },
});
