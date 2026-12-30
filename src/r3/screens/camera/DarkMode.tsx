import { router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { settings, useSettings } from '@/lib/settings';

import { CAMERA, COMMON, DARK, RESULT, SCAN, TESTS } from '../../data/copy';
import { ActionTiles, CameraPill, Group, message, Panel, PanelHeader, RoundButton, Shutter, Spinner, Txt, useTextScale, ValueRow } from '../../parts';
import { type DarkState, darkPlan, darkWords } from '../../scan/dark';
import { type CameraStatus, readyPill } from '../../scan/words';
import { useBack } from '../../shell';
import { K, S } from '../../tokens';
import { links } from '../links';
import { CameraBottom, CameraTop, type ModeOptions, useLow } from './Frame';
import { LiveGlows } from './LiveGlows';
import type { Session } from './session';

/** The bottom buttons with their hint, and the mode names over them. */
const BOTTOM = 216;
const PHOTO_H = 150;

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
    if (plan.lens === 'front') settings.set({ irFront: 'no' });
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

  if (phase === 'sweeping' || phase === 'saving') {
    return <Sweep session={session} state={state} stage={stage} front={plan.lens === 'front'} onStop={() => void dark.finish()} />;
  }

  const pill = !granted ? { text: '', warn: false }
    : phase === 'quiet' ? { text: DARK.wait, warn: true }
      : phase === 'press' || phase === 'ask' ? { text: DARK.press, warn: false }
        : readyPill(camera, plan.state === 'ready' ? DARK.ready : DARK.tryPill);

  return (
    <>
      {testing ? null : <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim]} />}
      {phase === 'ask' ? <LiveGlows scan={dark} frame={state.frame} stage={stage} /> : null}
      {granted && !testing && phase === 'idle' && camera !== 'lost' ? <Explain plan={plan} silent={!st.touch} /> : null}
      <CameraTop onBack={options.open ? null : onBack} right={testing || !granted ? null : options.button}>
        <CameraPill text={pill.text} warn={pill.warn} options={testing ? undefined : options.open} />
      </CameraTop>
      <CameraBottom
        above={testing ? null : tabs}
        left={!testing && granted ? <RoundButton icon="infrared" label={DARK.more} onPress={() => setMore(true)} /> : null}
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
                ...(plan.lens === 'back'
                  ? [{ key: 'front', label: DARK.useFront, icon: 'cam' as const, onPress: () => { settings.set({ irBack: 'no' }); dark.close(); } }]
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
      <PanelHeader title={title} sub={sub} subColor={a.kind === 'nothing' ? K.text2 : K.amberText} onClose={onClose} />
      {glowed && glowed.photos.length > 0 ? (
        <View style={styles.photos}>
          {glowed.photos.map((p, i) => <GlowPhoto key={i} {...p} />)}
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

/** A square photo with a ring on what glowed. The photo fills its frame, so the frame shows the part of it with the glow. */
function GlowPhoto({ uri, x, y }: { uri: string; x: number; y: number }) {
  const [w, setW] = useState(0);
  const side = Math.max(w, PHOTO_H);
  const left = Math.min(0, Math.max(w - side, w / 2 - x * side));
  const top = Math.min(0, Math.max(PHOTO_H - side, PHOTO_H / 2 - y * side));
  return (
    <View
      style={styles.photo} onLayout={(e) => setW(e.nativeEvent.layout.width)}
      accessible accessibilityRole="image" accessibilityLabel={DARK.glowed.title}
    >
      {w > 0 ? (
        <>
          <Image source={{ uri }} style={{ position: 'absolute', left, top, width: side, height: side }} />
          <View style={[styles.photoRing, { left: left + x * side - 23, top: top + y * side - 23 }]} />
        </>
      ) : null}
    </View>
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
        {height > 420 && !big && plan.state !== 'none' ? <PhoneDrawing back={plan.lens === 'back'} remote={plan.state === 'try'} /> : null}
        <Txt t="cardTitle" center heading style={styles.title}>{say.title}</Txt>
        <Txt t="settingsRow" center color={K.textOnCamera} style={styles.words}>{say.text}</Txt>
        {silent && plan.state === 'ready' ? <Txt t="settingsRow" center color={K.amberText} style={styles.words}>{DARK.noTouch}</Txt> : null}
      </ScrollView>
    </View>
  );
}

/** What looks (a night camera with its ring of infrared lights, or the remote of the check), its light, and the camera of the phone that sees it. */
function PhoneDrawing({ back, remote }: { back: boolean; remote: boolean }) {
  return (
    <View importantForAccessibility="no-hide-descendants" style={styles.phone}>
      <Svg width={150} height={231} viewBox="0 0 150 231" fill="none" strokeLinecap="round" stroke="#FFFFFF" strokeWidth={3}>
        {remote ? (
          <>
            <Rect x={62} y={1.5} width={26} height={54} rx={8} fill="rgba(255,255,255,0.05)" />
            {[14, 24, 34].map((y) => <Path key={y} d={`M70.5 ${y}h.01M79.5 ${y}h.01`} strokeWidth={4} />)}
            <Circle cx={75} cy={56} r={4.5} fill={K.green} stroke="none" />
          </>
        ) : (
          <>
            <Circle cx={75} cy={32} r={10} fill="rgba(255,255,255,0.05)" />
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Circle key={i} cx={75 + 24 * Math.sin((i * Math.PI) / 4)} cy={32 - 24 * Math.cos((i * Math.PI) / 4)} r={3.6} fill={K.green} stroke="none" />)}
          </>
        )}
        {[[14, 72], [22, 84], [30, 96]].map(([w, y], i) => (
          <Path key={y} d={`M${75 - w} ${y}q${w} ${w * 0.62} ${w * 2} 0`} stroke={K.green} opacity={1 - i * 0.22} />
        ))}
        <Rect x={46} y={117} width={58} height={112} rx={15} fill="rgba(255,255,255,0.05)" />
        {back ? (
          <>
            <Rect x={53} y={124} width={20} height={36} rx={8.5} strokeWidth={2.4} />
            <Circle cx={63} cy={134.5} r={4.4} fill={K.green} stroke="none" />
            <Circle cx={63} cy={149.5} r={3.2} strokeWidth={2.2} />
          </>
        ) : (
          <>
            <Circle cx={75} cy={129} r={4.4} fill={K.green} stroke="none" />
            <Path d="M66 220h18" strokeWidth={2.4} opacity={0.5} />
          </>
        )}
      </Svg>
    </View>
  );
}

/**
 * 079, with the live picture and a ring on what glows (the design's page is black). With the front camera the screen faces the
 * room: the picture is dimmed there, so that it lights the room less, and a tap anywhere stops it, because nobody sees the button.
 */
function Sweep({ session, state, stage, front, onStop }: {
  session: Session; state: DarkState; stage: { w: number; h: number }; front: boolean; onStop: () => void;
}) {
  const saving = state.phase === 'saving';
  const pill = saving ? { text: DARK.saving, warn: false }
    : state.tooBright ? { text: DARK.lightsOff, warn: true }
      : state.glowing ? { text: DARK.glowsHere, warn: true }
        : { text: state.kept > 0 ? DARK.kept(state.kept) : DARK.sweeping.title, warn: false };
  return (
    <>
      {front ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dimFront]} /> : null}
      <LiveGlows scan={session.dark} frame={state.frame} stage={stage} />
      {front && !saving ? <Pressable importantForAccessibility="no" accessible={false} onPress={onStop} style={StyleSheet.absoluteFill} /> : null}
      <CameraTop onBack={onStop}><CameraPill text={pill.text} warn={pill.warn} /></CameraTop>
      <CameraBottom
        above={saving || state.glowing || state.kept > 0 ? null : (
          <Txt t="settingsRow" center color={K.textOnCamera} style={styles.sweepText}>{DARK.sweeping.text}</Txt>
        )}
        button={saving ? <Spinner /> : <Shutter mode="stop" label={SCAN.stop} onPress={onStop} />}
        hint={saving ? '' : front ? DARK.tapStop : SCAN.tapStop}
      />
    </>
  );
}

const styles = StyleSheet.create({
  dim: { backgroundColor: 'rgba(0,0,0,0.8)' },
  explain: { position: 'absolute', left: 0, right: 0 },
  explainIn: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, paddingVertical: 12 },
  phone: { marginBottom: 27 },
  title: { fontSize: 26, lineHeight: 31, letterSpacing: -0.6 },
  words: { marginTop: 8, lineHeight: 22, maxWidth: 320 },
  dimFront: { backgroundColor: 'rgba(0,0,0,0.35)' },
  sweepText: { alignSelf: 'center', maxWidth: 320, marginBottom: 30, paddingHorizontal: S.side, lineHeight: 22 },
  body: { paddingHorizontal: S.side },
  text: { paddingHorizontal: 24, paddingBottom: 12 },
  actions: { paddingHorizontal: S.side, paddingTop: 4 },
  photos: { flexDirection: 'row', gap: 8, paddingHorizontal: S.side, paddingBottom: 14 },
  photo: { flex: 1, height: PHOTO_H, borderRadius: 20, backgroundColor: '#0C0D0E', overflow: 'hidden' },
  photoRing: { position: 'absolute', width: 46, height: 46, borderRadius: 23, borderWidth: 3, borderColor: K.amber },
});
