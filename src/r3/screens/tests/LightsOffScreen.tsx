import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { GlintCameraView } from '@glint';
import type { Phase } from '@/lib/darkTrigger';
import { settings, useSettings } from '@/lib/settings';

import { COMMON, FIND, SCAN, TESTS } from '../../data/copy';
import { LIGHT } from '../../data/copyLegal';
import { db } from '../../data';
import { ActionTiles, HoldRing, MainButton, PanelHeader, Spinner, Txt } from '../../parts';
import { onStage } from '../../scan/dark';
import { useCamera } from '../../scan/useCamera';
import { useBack, useInFront, usePermission } from '../../shell';
import { K } from '../../tokens';
import { sayNotSaved } from '../common';
import { Choices } from '../intro/Choices';
import type { TestParams } from '../links';
import { curly, leaveTest, Steps, TestFrame, useTestTarget, Warning } from './TestFrame';
import { useLightsOff } from './useLightsOff';

const T = TESTS.lights;
/** The camera frames are 3:4, upright. */
const FRAME = { w: 3, h: 4 };
const STEPS = ['intro', 'aim', 'run', 'answer', 'stopped'] as const;
const WORDS: Partial<Record<Phase, string>> = { arming: T.arming, waitDark: T.waitDark, D1: T.darkNow, S1: T.lit, S2: T.lit, D2: T.unlit, D3: T.unlit };

/** /r3/lights-off: does something switch its infrared with the light? Opened from Dark, or from a find. Experimental. */
export function LightsOffScreen() {
  const p = useLocalSearchParams<TestParams>();
  const st = useSettings();
  const inFront = useInFront();
  const target = useTestTarget(p);
  const permission = usePermission('camera');
  const mode = st.irCamera === 'back' ? 'torch' : 'screen';
  const lens = mode === 'torch' ? 'back' : 'front';
  const camera = useCamera(inFront && permission.status === 'granted', lens);
  const { cam, ui, rings, start, onDark, stop, reset } = useLightsOff(mode, (v) => {
    if (v.band === 'inconclusive') return; // it says nothing about the room
    const t = target.ensure();
    if (!t || !db.addCheck(t.placeId, { kind: 'lightsOff', roomId: t.roomId, band: v.band, findId: p.findId ?? null })) sayNotSaved();
  });
  const running = ui.kind === 'run';
  const [aim, setAim] = useState(false);
  const aiming = aim && ui.kind === 'intro';
  useBack('scan', running, stop);
  const spots = ui.kind === 'answer' && ui.verdict.site ? [ui.verdict.site] : rings;

  return (
    <TestFrame
      title={T.title} permission={permission} link={camera} step={aiming ? 'aim' : ui.kind} steps={STEPS} onBack={running ? stop : aiming ? () => setAim(false) : leaveTest}
      camera={(space) => (
        <>
          <GlintCameraView
            ref={cam} style={StyleSheet.absoluteFill} active={camera.active} facing={lens} previewTorch={false} irDetect={false}
            onState={(e) => camera.onState(e.nativeEvent.state)} onCameraError={(e) => camera.onError(e.nativeEvent)}
            onDarkTrigger={(e) => onDark(e.nativeEvent)}
          />
          <View pointerEvents="none" style={StyleSheet.absoluteFill} accessible={spots.length > 0} accessibilityLabel={spots.length > 0 ? T.ring : undefined}>
            {spots.map((s, i) => {
              const at = onStage(s, FRAME, { w: space.width, h: space.height });
              return <HoldRing key={i} x={at.x} y={at.y} progress={1} radius={26} />;
            })}
          </View>
        </>
      )}
      panel={aiming ? (
        <>
          <PanelHeader title={T.aim} onBack={() => setAim(false)} />
          <View style={styles.body}>
            <Choices
              low label={T.light} value={st.irCamera} onChange={(irCamera) => settings.set({ irCamera })}
              items={[{ key: 'back', icon: 'torch', title: T.torch, sub: T.torchHow }, { key: 'front', icon: 'touch', title: T.screen, sub: T.screenHow }]}
            />
            <MainButton label={TESTS.start} disabled={camera.status !== 'ready'} onPress={() => void start()} />
          </View>
        </>
      ) : ui.kind === 'intro' ? (
        <>
          <PanelHeader title={T.title} />
          <View style={styles.body}>
            <Warning />
            <Txt t="detail" color={K.amberText}>{LIGHT.lightsOff}</Txt>
            <Txt t="detail" color={K.text2}>{T.text}</Txt>
            <Steps items={T.steps} />
            <MainButton label={COMMON.cont} disabled={permission.status !== 'granted'} onPress={() => setAim(true)} />
          </View>
        </>
      ) : ui.kind === 'run' ? (
        <View style={styles.run}>
          <Spinner />
          <Txt t="step" center accessibilityLiveRegion="polite">{WORDS[ui.phase] ?? T.arming}</Txt>
          {ui.already && ui.phase !== 'arming' ? <Txt t="detail" center color={K.text2}>{T.already}</Txt> : null}
          <MainButton label={SCAN.stop} tone="tile" onPress={stop} />
        </View>
      ) : ui.kind === 'answer' ? (
        <>
          <PanelHeader title={curly(ui.verdict.title)} sub={ui.verdict.band === 'inconclusive' ? TESTS.notKept : TESTS.experimental} subColor={K.amberText} onClose={leaveTest} />
          <View style={styles.body}>
            <Txt t="detail" color={K.text2}>{curly(ui.verdict.body)}</Txt>
            <Warning />
            <Again onAgain={reset} />
          </View>
        </>
      ) : (
        <>
          <PanelHeader title={T.stopped} sub={TESTS.notKept} subColor={K.amberText} onClose={leaveTest} />
          <View style={styles.body}>
            {ui.why ? <Txt t="detail" color={K.text2}>{ui.why}</Txt> : null}
            <Again onAgain={reset} />
          </View>
        </>
      )}
    />
  );
}

export const Again = ({ onAgain }: { onAgain: () => void }) => (
  <ActionTiles
    noLead
    items={[{ key: 'again', label: FIND.again, spoken: TESTS.again, icon: 'again', onPress: onAgain }, { key: 'done', label: COMMON.done, icon: 'check', onPress: leaveTest }]}
  />
);

const styles = StyleSheet.create({
  body: { gap: 14, paddingHorizontal: 20 },
  run: { alignItems: 'center', gap: 14, paddingTop: 28, paddingHorizontal: 20 },
});
