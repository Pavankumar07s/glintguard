import { router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { settings, useSettings } from '@/lib/settings';

import { CAMERA, COMMON, DARK, RESULT, SCAN, TESTS } from '../../data/copy';
import { ActionTiles, CameraPill, Group, HoldRing, message, Panel, PanelHeader, RoundButton, Shutter, Spinner, Txt, useTextScale, ValueRow } from '../../parts';
import { type DarkState, darkPlan, darkWords, onStage } from '../../scan/dark';
import { type CameraStatus, readyPill } from '../../scan/words';
import { useBack } from '../../shell';
import { useFrames, useReducedMotion } from '../../springs';
import { K, S } from '../../tokens';
import { links } from '../links';
import { CameraBottom, CameraTop, type ModeOptions, useLow } from './Frame';
import type { Session } from './session';

/** The bottom buttons with their hint, and the mode names over them. */
const BOTTOM = 216;

/** 078 to 080, over the camera picture. The first time it tries the camera with a TV remote; the answer is remembered. */
export function DarkMode({ session, state, camera, granted, stage, tabs, options, onBack, onRoom }: {
  session: Session; state: DarkState; camera: CameraStatus; granted: boolean; stage: { w: number; h: number };
  tabs: ReactNode; options: ModeOptions; onBack: () => void; onRoom: () => void;
}) {
  const st = useSettings();
  const { dark } = session;
  const [more, setMore] = useState(false);
  const plan = darkPlan(st);
  const { phase } = state;
  const ready = granted && camera === 'ready';
  const testing = phase === 'quiet' || phase === 'press' || phase === 'ask' || phase === 'unseen';

  const passed = () => {
    settings.set(plan.lens === 'front' ? { irFront: 'seen', irCamera: 'front' } : { irBack: 'seen', irCamera: 'back' });
    dark.close();
    message.show({ text: DARK.works, icon: 'ok' });
  };
  const press = () => {
    if (plan.state === 'ready') return dark.start();
    if (plan.state === 'none') settings.set({ irFront: 'unknown', irBack: 'unknown' });
    dark.test();
  };
  const closeUnseen = () => {
    if (plan.lens === 'back') settings.set({ irBack: 'no' });
    dark.close();
  };
  const openTest = (to: 'lightsOff' | 'twoLight') => {
    setMore(false);
    router.navigate(links[to](session.target.get() ?? {}));
  };

  const id = more ? 'more' : phase === 'ask' || phase === 'unseen' || phase === 'answer' ? phase : null;
  const closePanel = () => {
    if (more) setMore(false);
    else if (phase === 'ask') dark.notThat();
    else if (phase === 'unseen') closeUnseen();
    else dark.close();
  };
  useBack('panel', id !== null, closePanel);
  const [last, setLast] = useState({ id: 'more', state });
  if (id !== null && (last.id !== id || last.state !== state)) setLast({ id, state }); // kept while the panel slides away

  if (phase === 'sweeping' || phase === 'saving') return <Sweep state={state} onStop={() => void dark.finish()} />;

  const pill = !granted ? { text: '', warn: false }
    : phase === 'quiet' ? { text: DARK.wait, warn: true }
      : phase === 'press' || phase === 'ask' ? { text: DARK.press, warn: false }
        : readyPill(camera, plan.state === 'ready' ? DARK.ready : DARK.tryPill);
  const ring = phase === 'ask' && state.mark ? onStage(state.mark, state.frame, stage) : null;

  return (
    <>
      {testing ? null : <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim]} />}
      {ring ? <HoldRing x={ring.x} y={ring.y} progress={1} radius={38} /> : null}
      {granted && !testing && phase === 'idle' && camera !== 'lost' ? <Explain plan={plan} silent={!st.touch} /> : null}
      <CameraTop onBack={options.open ? null : onBack} right={testing || !granted ? null : options.button}>
        <CameraPill text={pill.text} warn={pill.warn} options={testing ? undefined : options.open} />
      </CameraTop>
      <CameraBottom
        above={testing ? null : tabs}
        left={!testing && granted ? <RoundButton icon="dark" label={DARK.more} onPress={() => setMore(true)} /> : null}
        button={testing
          ? <Shutter mode="stop" label={SCAN.stop} onPress={() => dark.close()} />
          : <Shutter mode="ready" label={CAMERA.check} disabled={!ready} onPress={press} />}
        hint={testing ? SCAN.tapStop : ''}
      />
      <Panel open={id !== null} id={last.id} label={CAMERA.modes.dark} dim={last.id !== 'ask'} onClose={id !== null ? closePanel : undefined}>
        {last.id === 'more' ? (
          <>
            <PanelHeader title={DARK.more} sub={DARK.moreSub} onClose={closePanel} />
            <View style={styles.body}>
              <Group>
                <ValueRow title={TESTS.lights.title} value={TESTS.experimental} opens="page" onPress={() => openTest('lightsOff')} />
                {st.twoLight ? <ValueRow title={TESTS.two.title} value={TESTS.experimental} opens="page" onPress={() => openTest('twoLight')} /> : null}
                {plan.state === 'ready' ? (
                  <ValueRow title={DARK.retest} onPress={() => { setMore(false); settings.set({ irFront: 'unknown', irBack: 'unknown' }); }} />
                ) : null}
              </Group>
            </View>
          </>
        ) : last.id === 'ask' ? (
          <>
            <PanelHeader title={DARK.ask.title} sub={DARK.ask.sub} onClose={() => dark.close()} />
            <ActionTiles
              style={styles.actions}
              items={[
                { key: 'yes', label: DARK.ask.yes, icon: 'check', onPress: passed },
                { key: 'no', label: DARK.ask.no, icon: 'close', onPress: dark.notThat },
              ]}
            />
          </>
        ) : last.id === 'unseen' ? (
          <>
            <PanelHeader title={DARK.unseen.title} onClose={closeUnseen} />
            <Txt t="detail" color={K.text2} style={styles.text}>{DARK.unseen.text}</Txt>
            <ActionTiles
              style={styles.actions}
              items={[
                ...(plan.lens === 'front'
                  ? [{ key: 'back', label: DARK.useBack, icon: 'cam' as const, onPress: () => { settings.set({ irFront: 'no' }); dark.close(); } }]
                  : [{ key: 'room', label: DARK.scan, icon: 'scan' as const, onPress: () => { closeUnseen(); onRoom(); } }]),
                { key: 'again', label: COMMON.tryAgain, icon: 'again', onPress: dark.test },
              ]}
            />
          </>
        ) : <Answer state={last.state} onClose={() => dark.close()} onRoom={() => { dark.close(); onRoom(); }} onAgain={dark.start} />}
      </Panel>
    </>
  );
}

function Answer({ state, onClose, onRoom, onAgain }: { state: DarkState; onClose: () => void; onRoom: () => void; onAgain: () => void }) {
  const a = state.answer;
  if (!a) return null;
  const { title, sub, text } = darkWords(a);
  const glowed = a.kind === 'glowed' ? a : null;
  const see = glowed?.placeId && glowed.roomId && glowed.findIds[0]
    ? links.room(glowed.placeId, glowed.roomId, { find: glowed.findIds[0] }) : null;
  return (
    <>
      <PanelHeader title={title} sub={sub} subColor={a.kind === 'nothing' ? K.mint : K.amberText} onClose={onClose} />
      {glowed && glowed.photos.length > 0 ? (
        <View style={styles.photos}>
          {glowed.photos.map((uri, i) => (
            <Image key={i} source={{ uri }} style={styles.photo} resizeMode="cover" accessible accessibilityRole="image" accessibilityLabel={DARK.glowed.title} />
          ))}
        </View>
      ) : null}
      <Txt t="detail" color={K.text2} style={styles.text}>{text}</Txt>
      {!a.saved ? <Txt t="detail" color={K.amberText} style={styles.text}>{COMMON.notSaved}</Txt> : null}
      <ActionTiles
        style={styles.actions}
        items={[
          ...(see ? [{ key: 'see', label: RESULT.see, icon: 'eye-sensitivity' as const, onPress: () => router.dismissTo(see) }]
            : a.kind === 'nothing' ? [{ key: 'room', label: DARK.scan, icon: 'scan' as const, onPress: onRoom }] : []),
          { key: 'again', label: DARK.again, icon: 'again', onPress: onAgain },
          { key: 'done', label: COMMON.done, icon: 'check', onPress: onClose },
        ]}
      />
    </>
  );
}

/** The phone, drawn, and what to do with it. It scrolls when large text needs more than there is. */
function Explain({ plan, silent }: { plan: ReturnType<typeof darkPlan>; silent: boolean }) {
  const insets = useSafeAreaInsets();
  const low = useLow();
  const [height, setHeight] = useState(600);
  const big = useTextScale() > 1.3;
  const say = plan.state === 'none' ? DARK.none : plan.state === 'ready' ? (plan.lens === 'front' ? DARK.turn : DARK.hold) : plan.lens === 'front' ? DARK.tryFront : DARK.tryBack;
  return (
    <View
      pointerEvents="box-none" style={[styles.explain, { top: insets.top + 68, bottom: BOTTOM + low }]}
      onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
    >
      <ScrollView contentContainerStyle={styles.explainIn} showsVerticalScrollIndicator={false} overScrollMode="never">
        {height > 420 && !big && plan.state !== 'none' ? <PhoneDrawing back={plan.lens === 'back'} /> : null}
        <Txt t="cardTitle" center heading style={styles.title}>{say.title}</Txt>
        <Txt t="settingsRow" center color={K.textOnCamera} style={styles.words}>{say.text}</Txt>
        {silent && plan.state === 'ready' ? <Txt t="settingsRow" center color={K.amberText} style={styles.words}>{DARK.noTouch}</Txt> : null}
      </ScrollView>
    </View>
  );
}

/** 078's phone. From behind, its camera sits in the corner. */
function PhoneDrawing({ back }: { back: boolean }) {
  const x = back ? 30 : 58;
  return (
    <View importantForAccessibility="no-hide-descendants" style={styles.phone}>
      <Svg width={114} height={231} viewBox="0 0 114 231" fill="none" strokeLinecap="round">
        <Rect x={1.5} y={1.5} width={111} height={228} rx={24} stroke="#FFFFFF" strokeWidth={3} fill="rgba(255,255,255,0.05)" />
        <Circle cx={x} cy={back ? 28 : 22} r={5} fill={K.green} />
        {[[19, 46], [28, 62], [37, 78]].map(([w, y]) => (
          <Path key={w} d={`M${x + (back ? 8 : 0) - w * (back ? 0.6 : 1)} ${y}q${w * (back ? 0.6 : 1)} ${w * 0.75} ${w * 2 * (back ? 0.6 : 1)} 0`} stroke={K.green} strokeWidth={3} />
        ))}
      </Svg>
    </View>
  );
}

/** 079: black, so that the screen adds no light. A tap anywhere stops it, because nobody looks at the screen now. */
function Sweep({ state, onStop }: { state: DarkState; onStop: () => void }) {
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const size = Math.min(323, win.width * 0.82, win.height * 0.4);
  const words = state.tooBright ? DARK.lightsOff : DARK.sweeping.text;
  const saving = state.phase === 'saving';
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={`${DARK.sweeping.title}. ${words}. ${DARK.tapStop}`} disabled={saving} onPress={onStop}
      style={[StyleSheet.absoluteFill, styles.black, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 24 }]}
    >
      <View style={styles.dot}><Rings size={size} glowing={state.glowing} /></View>
      <View style={styles.sweepWords}>
        {saving ? <Spinner /> : (
          <>
            <Txt t="cardTitle" center style={styles.sweepTitle}>{DARK.sweeping.title}</Txt>
            <Txt t="settingsRow" center color={state.tooBright ? K.amberText : 'rgba(255,255,255,0.82)'} style={styles.sweepText} accessibilityLiveRegion="polite">{words}</Txt>
          </>
        )}
      </View>
      <Txt t="hint" center color={K.text2}>{saving ? DARK.saving : DARK.tapStop}</Txt>
    </Pressable>
  );
}

function Rings({ size, glowing }: { size: number; glowing: boolean }) {
  const still = useReducedMotion();
  const t = useFrames(!still, 15);
  const color = glowing ? K.amber : K.green;
  return (
    <Svg width={size} height={size} viewBox="0 0 323 323" fill="none">
      {[[71, 0.65], [116, 0.4], [160, 0.16]].map(([r, o], i) => (
        <Circle key={r} cx={161.5} cy={161.5} r={r} stroke={color} strokeWidth={3} opacity={o * (still ? 1 : 0.75 + 0.25 * Math.sin(t * 2.4 - i * 1.1))} />
      ))}
      <Circle cx={161.5} cy={161.5} r={14} fill={color} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  dim: { backgroundColor: 'rgba(0,0,0,0.8)' },
  explain: { position: 'absolute', left: 0, right: 0 },
  explainIn: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, paddingVertical: 12 },
  phone: { marginBottom: 27 },
  title: { fontSize: 26, lineHeight: 31, letterSpacing: -0.6 },
  words: { marginTop: 8, lineHeight: 22, maxWidth: 320 },
  black: { backgroundColor: K.black, paddingHorizontal: 40 },
  dot: { flex: 1.35, alignItems: 'center', justifyContent: 'center' },
  sweepWords: { flex: 0.8, alignItems: 'center' },
  sweepTitle: { fontSize: 30, lineHeight: 36, letterSpacing: -0.7 },
  sweepText: { marginTop: 8, fontSize: 17, lineHeight: 23 },
  body: { paddingHorizontal: S.side },
  text: { paddingHorizontal: 24, paddingBottom: 12 },
  actions: { paddingHorizontal: S.side, paddingTop: 4 },
  photos: { flexDirection: 'row', gap: 8, paddingHorizontal: S.side, paddingBottom: 14 },
  photo: { flex: 1, height: 150, borderRadius: 20, backgroundColor: '#0C0D0E' },
});
