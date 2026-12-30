import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import Glint, { GlintCameraView, type GlintCameraViewRef, type TwoLightCompleteEvent, type TwoLightGlow, type TwoLightProgress, type TwoLightSpot } from '@glint';
import { settings, useSettings } from '@/lib/settings';
import { decideTest, traceJson, type TlDecision, type TlSpotDecision } from '@/lib/twolight';

import { TESTS } from '../../data/copy';
import { LIGHT, SAFETY } from '../../data/copyLegal';
import { db } from '../../data';
import { buzz } from '../../fx';
import { MainButton, PanelHeader, Spinner, Txt } from '../../parts';
import { beforeLight } from '../../scan/gate';
import { useCamera } from '../../scan/useCamera';
import { useBack, useInFront, usePermission } from '../../shell';
import { K } from '../../tokens';
import { sayAbout } from '../../voice';
import { SafetyPanel } from '../camera/SafetyPanel';
import { sayNotSaved } from '../common';
import { links, type TestParams } from '../links';
import { Again } from './LightsOffScreen';
import { curly, leaveTest, Steps, TestFrame, useTestTarget, Warning } from './TestFrame';

const T = TESTS.two;
const MAX_SHOWN = 6;
/** card: "Before your first scan", as in the camera, when it was never understood */
const STEPS = ['intro', 'card', 'running', 'working', 'answer'] as const;
type Step = (typeof STEPS)[number];
type Result = { r: TwoLightCompleteEvent; d: TlDecision };

/** /r3/two-light. Off unless the Developer switch is on: then every way to it is gone too, and an old link goes home. */
export function TwoLightScreen() {
  return useSettings().twoLight ? <TwoLight /> : <Redirect href={links.home} />;
}

/** Does it shine back like a lens? The bands of light are drawn natively, over this page; lib/twolight decides what it means. */
function TwoLight() {
  const p = useLocalSearchParams<TestParams>();
  const inFront = useInFront();
  const cam = useRef<GlintCameraViewRef>(null);
  const target = useTestTarget(p);
  const permission = usePermission('camera');
  const camera = useCamera(inFront && permission.status === 'granted', 'front');
  const [step, setStepState] = useState<Step>('intro');
  const now = useRef<Step>('intro');
  const setStep = useCallback((s: Step) => {
    now.current = s;
    setStepState(s);
  }, []);
  const [hint, setHint] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  /** results of runs that were left while they were being worked out: they still come, and are dropped */
  const [late, setLate] = useState(0);
  const lateNow = useRef(0);
  const told = useRef({ start: false, second: 0, end: false });

  const cancel = useCallback(() => {
    if (now.current === 'working') setLate(++lateNow.current);
    cam.current?.cancelTwoLight().catch(() => {});
    setStep('intro');
  }, [setStep]);
  const busy = step === 'running' || step === 'working';
  useBack('scan', busy, cancel);
  useEffect(() => {
    if (!inFront && (now.current === 'running' || now.current === 'working')) cancel();
  }, [cancel, inFront]);

  const start = async () => {
    if (lateNow.current > 0) return;
    if (beforeLight({ mode: 'twoLight', read: settings.get().safetyRead, putOff: false }) !== 'start') return setStep('card');
    told.current = { start: false, second: 0, end: false };
    setHint('');
    setStep('running');
    try {
      if (!cam.current) throw new Error('E_NOT_READY');
      await cam.current.startTwoLight({ export: settings.get().saveScans });
    } catch (e) {
      setHint(String(e).includes('E_NOT_READY') ? T.notReady : T.notStarted);
      setStep('intro');
    }
  };

  const onProgress = (x: TwoLightProgress) => {
    if (now.current !== 'running') return;
    const said = told.current;
    if (x.phase === 'countdown') {
      if (!said.start) sayAbout('Turn the screen to face the object, a hand-span away. Hold still.', 'other');
      said.start = true;
      // At 3, 2 and 1; nothing after that, or the vibration would shake the pictures
      const second = Math.ceil((x.remainingMs ?? 0) / 1000);
      if (second >= 1 && second <= 3 && second !== said.second) buzz('tick');
      said.second = second;
    } else if (x.phase === 'cycles' && x.steady === false) sayAbout('Hold still.', 'other');
    else if (x.phase === 'analysing') {
      if (!said.end) buzz('done');
      said.end = true;
      setStep('working');
    }
  };

  const onComplete = (r: TwoLightCompleteEvent) => {
    if (lateNow.current > 0) return setLate(--lateNow.current);
    if (!r.ok && r.reason === 'cancelled') return setStep('intro');
    const d = decideTest(r);
    try {
      Glint.twoLightTrace(traceJson(r, d));
    } catch {
      // only for testing
    }
    if (d.verdict !== 'failed') {
      const t = target.ensure();
      if (!t || !db.addCheck(t.placeId, { kind: 'twoLight', roomId: t.roomId, verdict: d.verdict, findId: p.findId ?? null })) sayNotSaved();
    }
    if (!told.current.end) buzz('done');
    // What went wrong may be said; what came out only when finds may be
    if (!sayAbout(d.speak, d.verdict === 'failed' ? 'other' : 'find')) sayAbout(TESTS.doneQuiet, 'other');
    setResult({ r, d });
    setStep('answer');
  };

  const error = () => {
    if (busy) {
      setHint(T.notStarted);
      setStep('intro');
    }
  };

  return (
    <TestFrame
      title={T.title} permission={permission} link={camera} step={step} steps={STEPS} onBack={busy ? cancel : step === 'card' ? () => setStep('intro') : leaveTest}
      camera={() => (
        <GlintCameraView
          ref={cam} style={StyleSheet.absoluteFill} active={camera.active} facing="front"
          onState={(e) => camera.onState(e.nativeEvent.state)}
          onProgress={(e) => { if (e.nativeEvent.twoLight) onProgress(e.nativeEvent.twoLight); }}
          onTwoLightComplete={(e) => onComplete(e.nativeEvent)}
          onCameraError={(e) => {
            camera.onError(e.nativeEvent);
            error();
          }}
        />
      )}
      panel={step === 'answer' && result ? <Answer {...result} onAgain={() => setStep('intro')} /> : busy ? (
        <View style={styles.run}>
          <Spinner />
          <Txt t="step" center accessibilityLiveRegion="polite">{step === 'working' ? T.working : T.aim}</Txt>
        </View>
      ) : step === 'card' ? (
        <SafetyPanel
          onYes={() => { settings.set({ safetyRead: SAFETY.version }); setStep('intro'); }}
          onNoLight={() => router.dismissTo(links.hand({ placeId: p.placeId, roomId: p.roomId, eye: '1' }))} onClose={() => setStep('intro')}
        />
      ) : (
        <>
          <PanelHeader title={T.title} />
          <View style={styles.body}>
            <Warning />
            <Txt t="detail" color={K.amberText}>{LIGHT.twoLight}</Txt>
            <Txt t="detail" color={K.text2}>{T.text}</Txt>
            <Steps items={T.steps} />
            {p.findId ? <Txt t="detail" color={K.text2}>{T.otherCamera}</Txt> : null}
            {hint ? <Txt t="detail" color={K.amberText} accessibilityLiveRegion="polite">{hint}</Txt> : null}
            <MainButton label={TESTS.start} disabled={camera.status !== 'ready' || late > 0} onPress={() => void start()} />
          </View>
        </>
      )}
    />
  );
}

type Shown = { d: TlSpotDecision; s: TwoLightSpot } | { d: null; s: TwoLightGlow };

/** What came out, and where. The numbers behind it stay in the older page (Round 3 off): a percentage would look like a probability. */
function Answer({ r, d, onAgain }: Result & { onAgain: () => void }) {
  const failed = d.verdict === 'failed';
  const w = r.overviewW ?? 480;
  const h = r.overviewH ?? 640;
  const spots = d.spots.flatMap((x): Shown[] => {
    const s = r.spots.find((y) => y.id === x.id);
    return s ? [{ d: x, s }] : [];
  });
  // Lights from the dark picture, unless the same one is listed already (within 8 px, as decideTest counts it)
  const glows = (r.glows ?? []).filter((g) => !spots.some((x) => x.d?.band === 'glows' && Math.hypot((x.s.x - g.x) * w, (x.s.y - g.y) * h) <= 8));
  const shown = [...spots, ...glows.map((s): Shown => ({ d: null, s }))].slice(0, failed ? 0 : MAX_SHOWN);
  return (
    <>
      <PanelHeader title={curly(d.title)} sub={failed ? TESTS.notKept : TESTS.experimental} subColor={K.amberText} onClose={leaveTest} />
      <View style={styles.body}>
        <Txt t="detail" color={K.text2}>{d.verdict === 'glows' ? T.glows : curly(d.body)}</Txt>
        <Warning />
        {!failed && r.overview ? (
          <View style={{ aspectRatio: w / h, width: '70%', alignSelf: 'center' }}>
            <Image source={{ uri: r.overview }} style={styles.overview} accessible accessibilityRole="image" accessibilityLabel={T.picture} />
            {shown.map(({ s }, i) => (
              <View key={i} pointerEvents="none" style={[styles.ring, { left: `${s.x * 100}%`, top: `${s.y * 100}%` }]}><Txt t="tileLabel" maxFontSizeMultiplier={1.2}>{i + 1}</Txt></View>
            ))}
          </View>
        ) : null}
        {shown.map((x, i) => (
          <View key={i} style={styles.spot}>
            <Txt t="rowTitle">{`${i + 1}. ${x.d?.label ?? T.glowsLabel}`}</Txt>
            <View style={styles.crops}>
              {x.d ? <><Crop uri={x.s.cropNear} words={T.top} /><Crop uri={x.s.cropFar} words={T.bottom} /></> : <Crop uri={x.s.cropDark} words={T.dark} />}
            </View>
          </View>
        ))}
        <Again onAgain={onAgain} />
      </View>
    </>
  );
}

function Crop({ uri, words }: { uri: string; words: string }): ReactNode {
  if (!uri) return null;
  return (
    <View style={styles.crop} accessible accessibilityRole="image" accessibilityLabel={words}>
      <Image source={{ uri }} style={styles.cropPicture} resizeMode="cover" />
      <Txt t="note" color={K.text2}>{words}</Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingHorizontal: 20 },
  run: { alignItems: 'center', gap: 14, paddingTop: 28, paddingBottom: 12, paddingHorizontal: 20 },
  overview: { width: '100%', height: '100%', borderRadius: 20, backgroundColor: '#0C0D0E' },
  ring: { position: 'absolute', width: 32, height: 32, marginLeft: -16, marginTop: -16, borderRadius: 16, borderWidth: 2, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  spot: { gap: 6 },
  crops: { flexDirection: 'row', gap: 10 },
  crop: { flex: 1, maxWidth: 170, gap: 4 },
  cropPicture: { aspectRatio: 1, borderRadius: 16, backgroundColor: '#0C0D0E' },
});
