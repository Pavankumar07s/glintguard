import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, BackHandler, Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { GlintCameraView, type GlintCameraViewRef, type ProgressEvent, type TwoLightCompleteEvent, type TwoLightGlow, type TwoLightSpot } from '@glint';
import { feedback } from '@/lib/feedback';
import { settings, useSettings } from '@/lib/settings';
import { store, useStore } from '@/lib/store';
import { decideTest, traceJson, type TlDecision, type TlSpotDecision } from '@/lib/twolight';
import { useCameraPermission } from '@/lib/useCameraPermission';
import { links } from '@/r3/screens/links';
import { instead } from '@/r3/shell/instead';
import { CameraStage } from '@/ui/CameraStage';
import { IconButton, PrimaryButton, Ring, Shutter, Tag, TextButton, TopBar, Txt } from '@/ui/controls';
import { C, T } from '@/ui/theme';

type Phase = 'intro' | 'aim' | 'running' | 'analysing' | 'result' | 'failed';

/** docs/TWO_LIGHT.md §6: a glow from the dark frame (glows[] has no near/far pair, only its dark crop). */
const GLOW_REASON = 'Bright with the screen dark too: its own light (an LED or a screen), or a reflection of another light in the room.';
const MAX_SHOWN = 6;

/**
 * Two-light lens test (docs/TWO_LIGHT.md §3): the screen lights the object from a band next to the
 * front camera, then from the bottom edge. The bands are drawn natively (ScreenLight.kt) so their
 * timing is exact; this screen only starts and cancels the test, speaks, and shows the result.
 */
function TwoLight() {
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const { twoLightRef } = useStore();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const fromSpot = from === 'spot' && !!twoLightRef;
  const cam = useRef<GlintCameraViewRef>(null);
  const [phase, setPhaseState] = useState<Phase>('intro');
  const phaseRef = useRef<Phase>('intro');
  const setPhase = useCallback((p: Phase) => { phaseRef.current = p; setPhaseState(p); }, []);
  const [focused, setFocused] = useState(true);
  const [ready, setReady] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [res, setRes] = useState<{ r: TwoLightCompleteEvent; d: TlDecision } | null>(null);
  // running: progress goes into refs and speech only (no setState while the panel is up, §4 review 26)
  const spokeStart = useRef(false);
  const lastTick = useRef(0);
  const buzzed = useRef(false);
  // Back while analysing: that run's result still arrives and is dropped. Start stays off until it has, so an old
  // result can never be taken for a new run's (native also drops results tagged with an older light gen).
  const pendingRef = useRef(0);
  const [pending, setPendingState] = useState(0);
  const setPending = useCallback((n: number) => { pendingRef.current = n; setPendingState(n); }, []);

  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));

  const toAim = useCallback(() => { setHint(null); setReady(false); setPhase('aim'); }, [setPhase]);

  // Back during the test cancels it (native hides the panel) and returns to aim.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const p = phaseRef.current;
      if (p === 'running') { cam.current?.cancelTwoLight().catch(() => {}); setPhase('aim'); return true; }
      if (p === 'analysing') { setPending(pendingRef.current + 1); cam.current?.cancelTwoLight().catch(() => {}); setPhase('aim'); return true; }
      if (p === 'aim') { setPhase('intro'); return true; }
      return false;
    });
    return () => sub.remove();
  }, [setPhase, setPending]);

  const start = async () => {
    spokeStart.current = false;
    lastTick.current = 0;
    buzzed.current = false;
    if (pendingRef.current > 0) return;
    setHint(null);
    setPhase('running');
    try {
      await cam.current?.startTwoLight({ export: settings.get().saveScans });
    } catch (e) {
      const s = String(e);
      setHint(s.includes('E_NOT_READY') ? 'Camera is still starting. Try again.' : s.includes('E_NOT_FRONT') ? 'Two-light test needs the front camera.' : 'The test couldn’t start. Try again.');
      setPhase('aim');
    }
  };

  const onProgress = useCallback((e: { nativeEvent: ProgressEvent }) => {
    const p = e.nativeEvent.twoLight;
    if (!p || phaseRef.current !== 'running') return;
    if (p.phase === 'countdown') {
      if (!spokeStart.current) {
        spokeStart.current = true;
        feedback.say('Turn the screen to face the object, a hand-span away. Hold still.');
      }
      // a tick at 3, 2 and 1 s; none after the countdown (vibration would shake the frames)
      const sec = Math.ceil((p.remainingMs ?? 0) / 1000);
      if (sec >= 1 && sec <= 3 && sec !== lastTick.current) { lastTick.current = sec; feedback.tick(); }
    } else if (p.phase === 'cycles') {
      if (p.steady === false) feedback.say('Hold still.');
    } else if (p.phase === 'analysing') {
      if (!buzzed.current) { buzzed.current = true; feedback.done(); }
      setPhase('analysing'); // capture is over and the panel is gone
    }
  }, [setPhase]);

  const onComplete = useCallback((e: { nativeEvent: TwoLightCompleteEvent }) => {
    const r = e.nativeEvent;
    if (pendingRef.current > 0) { setPending(pendingRef.current - 1); return; }
    if (!r.ok && r.reason === 'cancelled') { setPhase('aim'); return; } // silent
    const d = decideTest(r);
    try { Glint.twoLightTrace(traceJson(r, d)); } catch {}
    if (r.ok) store.setTwoLight(r);
    if (!buzzed.current) { buzzed.current = true; feedback.done(); }
    feedback.say(d.speak);
    setRes({ r, d });
    setPhase(r.ok ? 'result' : 'failed');
  }, [setPhase, setPending]);

  const cue = st.voice
    ? 'GlintGuard speaks when it starts and when it\'s done.'
    : st.vibration
      ? 'Your phone vibrates when it\'s done.'
      : 'Turn on voice in Settings to hear when it starts and ends.';

  if (phase === 'intro') {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <TopBar left={<IconButton icon="back" label="Back" onPress={() => router.back()} />} title="Two-light test" />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}>
          <Txt v="heading" style={{ marginTop: 12 }}>Does it reflect like a lens?</Txt>
          <Txt v="body" style={{ color: C.muted, marginTop: 8 }}>
            Your screen lights the object twice: from a band next to the front camera, then from the bottom of the screen. A lens sends light back toward the light beside it, so it shows under the first light and fades under the second. Shiny things show under both.
          </Txt>
          <View style={styles.steps}>
            <Step label="TURN THE LIGHTS OFF" text="The screen is a weak light. A dark room works best." />
            <Step label="20–40 CM AWAY" text="Hold the screen facing the object, about a hand-span away." />
            <Step label="HOLD STILL FOR ABOUT 10 SECONDS" text="You won't see the screen. Hold the phone by its sides and keep your fingers off the top and bottom of the screen." extra={cue} last />
          </View>
          {fromSpot ? (
            <View style={styles.ref}>
              {twoLightRef?.crop ? <Image source={{ uri: twoLightRef.crop }} style={styles.thumb} accessibilityLabel={twoLightRef.title} /> : null}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Tag text="YOUR SPOT · REAR CAMERA" style={{ marginLeft: -8 }} />
                <Txt v="caption" style={{ marginTop: 4 }}>
                  Found with the rear camera. This test uses the front camera, so point the screen at the same object. It checks everything in front of the screen and can't tell which reflection was your spot.
                </Txt>
              </View>
            </View>
          ) : null}
        </ScrollView>
        <View style={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 24 }}>
          <PrimaryButton label="Continue" onPress={toAim} />
        </View>
      </View>
    );
  }

  if (phase === 'result' || phase === 'failed') {
    return res ? <ResultView r={res.r} d={res.d} failed={phase === 'failed'} onAgain={toAim} /> : null;
  }

  return <AimView
    cam={cam} focused={focused} ready={ready && pending === 0} phase={phase} hint={hint}
    onBack={() => setPhase('intro')}
    onStart={start}
    onState={(s) => { if (s === 'ready') setReady(true); }}
    onProgress={onProgress}
    onComplete={onComplete}
    onError={(m) => {
      // only leave a live-camera phase: a run's own failure screen ('Camera stopped') must stay up
      const p = phaseRef.current;
      if (p === 'result' || p === 'failed') return;
      setHint(m);
      if (p === 'running' || p === 'analysing') setPhase('aim');
    }}
  />;
}

/** aim · running · analysing: one live front camera (it must stay mounted until the result arrives). */
function AimView({ cam, focused, ready, phase, hint, onBack, onStart, onState, onProgress, onComplete, onError }: {
  cam: RefObject<GlintCameraViewRef | null>; focused: boolean; ready: boolean; phase: Phase; hint: string | null;
  onBack: () => void; onStart: () => void; onState: (s: string) => void;
  onProgress: (e: { nativeEvent: ProgressEvent }) => void; onComplete: (e: { nativeEvent: TwoLightCompleteEvent }) => void; onError: (m: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const granted = useCameraPermission();
  if (granted === false) return <NoCamera />;
  if (granted === null) return <View style={styles.root} />;
  const analysing = phase === 'analysing';
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={<IconButton icon="back" label="Back" onPress={onBack} disabled={phase !== 'aim'} />}
        title="Two-light test"
        right={<Tag text="FRONT CAMERA" style={{ marginRight: 12 }} />}
      />
      <CameraStage>
        <GlintCameraView
          ref={cam}
          style={StyleSheet.absoluteFill}
          active={focused}
          facing="front"
          onState={(e) => onState(e.nativeEvent.state)}
          onProgress={onProgress}
          onTwoLightComplete={onComplete}
          onCameraError={(e) => onError(e.nativeEvent.message)}
        />
        {analysing ? <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(8,9,10,0.35)' }]} /> : null}
      </CameraStage>
      <View style={styles.rail}>
        {analysing ? (
          <View style={styles.status} accessibilityLiveRegion="polite">
            <ActivityIndicator color={C.ink} size="small" />
            <Txt v="bodyStrong" style={{ marginLeft: 12 }}>Comparing the two lights…</Txt>
          </View>
        ) : (
          <>
            <Txt v="bodyStrong" style={{ textAlign: 'center', paddingHorizontal: 20 }}>Press start, then turn the screen to face the object, 20–40 cm away.</Txt>
            <Txt v="caption" style={{ textAlign: 'center', paddingHorizontal: 20, marginTop: 6 }}>Lights off works best.</Txt>
            {hint ? <Txt v="caption" style={{ textAlign: 'center', paddingHorizontal: 20, marginTop: 6, color: C.danger }}>{hint}</Txt> : null}
          </>
        )}
      </View>
      <View style={[styles.controls, { marginBottom: insets.bottom + 16 }]}>
        {analysing ? <View style={{ height: 76 }} /> : (
          <Shutter mode="start" label="Start two-light test" disabled={!ready || phase !== 'aim'} onPress={onStart} />
        )}
      </View>
    </View>
  );
}

type Block =
  | { kind: 'spot'; n: number; d: TlSpotDecision; s: TwoLightSpot }
  | { kind: 'glow'; n: number; g: TwoLightGlow };

/** result · failed */
function ResultView({ r, d, failed, onAgain }: { r: TwoLightCompleteEvent; d: TlDecision; failed: boolean; onAgain: () => void }) {
  const insets = useSafeAreaInsets();
  const [W, setW] = useState(0);
  const byId = new Map(r.spots.map((s) => [s.id, s]));
  const blocks: Block[] = [];
  for (const sd of d.spots) {
    const s = byId.get(sd.id);
    if (s && blocks.length < MAX_SHOWN) blocks.push({ kind: 'spot', n: blocks.length + 1, d: sd, s });
  }
  // glows found on the dark frame, unless the same light is already shown as a glows spot
  const glowSpots = blocks.filter((b) => b.kind === 'spot' && b.d.band === 'glows').map((b) => (b as { s: TwoLightSpot }).s);
  const ow = r.overviewW || 480;
  const oh = r.overviewH || 640;
  for (const g of r.glows ?? []) {
    if (blocks.length >= MAX_SHOWN) break;
    // same light as a glows spot: within 8 overview px, as decideTest counts it
    if (glowSpots.some((s) => Math.hypot((s.x - g.x) * ow, (s.y - g.y) * oh) <= 8)) continue;
    blocks.push({ kind: 'glow', n: blocks.length + 1, g });
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar left={<IconButton icon="close" label="Close" onPress={() => router.back()} />} title="Two-light test" />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
        {!failed && r.overview && W ? (
          <View style={{ width: W, height: (W * oh) / ow, backgroundColor: C.raised }}>
            <Image source={{ uri: r.overview }} style={{ width: W, height: (W * oh) / ow }} accessibilityLabel="The object under the near light" />
            {blocks.map((b) => {
              const p = b.kind === 'spot' ? b.s : b.g;
              return <Ring key={`${b.kind}${b.n}`} x={p.x * W} y={p.y * ((W * oh) / ow)} number={b.n} hollow={!(b.kind === 'spot' && b.d.band === 'lens')} />;
            })}
          </View>
        ) : null}
        <View style={{ paddingHorizontal: 20 }}>
          <Txt v="heading" style={{ marginTop: 16 }}>{d.title}</Txt>
          <Txt v="body" style={{ color: C.muted, marginTop: 8 }}>{d.body}</Txt>
          {!failed && d.verdict === 'glows' ? (
            <TextButton label="Open Infrared" icon="infrared" tone="focus" onPress={() => router.replace('/infrared')} style={{ marginLeft: -12, marginTop: 4 }} />
          ) : null}

          {!failed ? blocks.map((b) => (b.kind === 'spot' ? (
            <View key={`s${b.n}`} style={styles.block}>
              <Tag text={`${b.n} · ${b.d.label.toUpperCase()}`} style={{ marginLeft: -8 }} />
              <View style={styles.crops}>
                <Crop uri={b.s.cropNear} tag="NEAR LIGHT" />
                <Crop uri={b.s.cropFar} tag="FAR LIGHT" />
              </View>
              <View style={styles.facts}>
                {b.d.evidence.map((f) => <Fact key={f.k} k={f.k} v={f.v} />)}
              </View>
              <Txt v="caption">{b.d.reason}</Txt>
            </View>
          ) : (
            <View key={`g${b.n}`} style={styles.block}>
              <Tag text={`${b.n} · GLOWS ON ITS OWN`} style={{ marginLeft: -8 }} />
              <View style={styles.crops}>
                <Crop uri={b.g.cropDark} tag="SCREEN DARK" />
                <View style={{ flex: 1, maxWidth: 160 }} />
              </View>
              <View style={styles.facts}>
                <Fact k="SCREEN DARK" v={String(Math.round(b.g.peak))} />
                <Fact k="SIZE" v={`${Math.round(b.g.areaPx)} PX`} />
              </View>
              <Txt v="caption">{GLOW_REASON}</Txt>
            </View>
          ))) : null}

          <Txt v="caption" style={{ marginTop: 20 }}>{d.caveat}</Txt>
          {!failed && d.footer ? <Txt v="mono" style={{ marginTop: 8 }}>{d.footer}</Txt> : null}
        </View>
      </ScrollView>
      <View style={[styles.actions, { paddingBottom: insets.bottom + 24 }]}>
        {failed ? (
          <PrimaryButton label="Try again" onPress={onAgain} style={{ flex: 1 }} />
        ) : (
          <>
            <TextButton label="Run again" icon="rescan" onPress={onAgain} style={{ marginLeft: -12 }} />
            <PrimaryButton label="Done" onPress={() => router.back()} style={{ flex: 1, marginLeft: 8 }} />
          </>
        )}
      </View>
    </View>
  );
}

function Step({ label, text, extra, last }: { label: string; text: string; extra?: string; last?: boolean }) {
  return (
    <View style={[styles.step, last && { borderBottomWidth: 0 }]}>
      <Text style={T.label}>{label}</Text>
      <Txt v="caption" style={{ marginTop: 4 }}>{text}</Txt>
      {extra ? <Txt v="caption" style={{ marginTop: 4, color: C.ink }}>{extra}</Txt> : null}
    </View>
  );
}

/** One 160 dp square crop; near and far share one brightness scale (set natively). */
function Crop({ uri, tag }: { uri: string; tag: string }) {
  return (
    <View style={styles.crop}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel={tag.toLowerCase()} /> : null}
      <Tag text={tag} style={{ position: 'absolute', left: 6, top: 6 }} />
    </View>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <View style={{ width: '50%', paddingVertical: 6 }}>
      <Text style={T.label}>{k}</Text>
      <Text style={[T.mono, { color: C.ink }]}>{v}</Text>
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
      <PrimaryButton label="Try again" onPress={() => router.replace('/twolight')} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  steps: { marginTop: 20, borderTopWidth: 1, borderColor: C.rule },
  step: { paddingVertical: 12, borderBottomWidth: 1, borderColor: C.rule },
  ref: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginTop: 20 },
  thumb: { width: 72, height: 72, borderRadius: 4, backgroundColor: C.raised },
  rail: { flex: 1, justifyContent: 'center', alignItems: 'center', minHeight: 96 },
  status: { flexDirection: 'row', alignItems: 'center' },
  controls: { height: 76, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  block: { marginTop: 24 },
  crops: { flexDirection: 'row', gap: 12, marginTop: 8 },
  crop: { flex: 1, maxWidth: 160, aspectRatio: 1, backgroundColor: C.raised, overflow: 'hidden' },
  facts: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 12, marginBottom: 8, borderTopWidth: 1, borderBottomWidth: 1, borderColor: C.rule, paddingVertical: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: 12 },
});

export default instead(TwoLight, links.twoLight());
