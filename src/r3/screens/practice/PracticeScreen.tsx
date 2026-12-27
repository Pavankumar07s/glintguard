import { router, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type GestureResponderEvent, StyleSheet, useWindowDimensions, View } from 'react-native';

import { COMMON, ONBOARDING, PRACTICE, RESULT, SCAN } from '../../data/copy';
import { fx } from '../../fx';
import { ActionTiles, CameraPill, EdgeArrow, message, Panel, PanelHeader, Press, Shutter, Txt } from '../../parts';
import { type FacingNow, useDirection } from '../../scan/direction';
import { useAwake } from '../../scan/useCamera';
import { Caption, useBack, useCaptions } from '../../shell';
import { turnTo } from '../../springMath';
import { useReducedMotion, useSpring } from '../../springs';
import { K, S } from '../../tokens';
import { CameraBottom, CameraTop, Fades } from '../camera/Frame';
import { DP_PER_DEGREE, LENS, STAGE } from '../intro/scene';
import { links } from '../links';
import { AtLens, Pano, Torch } from './Pano';
import { createPractice, type PracticeNow, SHOW_DPS, START_YAW } from './practice';

const FRAME = 1000 / 30;
/** The phone turns and the room turns with it: tight, but smooth between two readings of the sensor. */
const FOLLOW = { stiffness: 240, damping: 30 };
/** One swipe of TalkBack, or one step of "Show me" without animations. */
const NUDGE = 10;
/** No direction for this long: another screen or app was in front. They come about 20 times a second. */
const GAP_MS = 500;

/** Back to where it was opened from: Help, or after the first minute the empty home. */
function leave(finished: boolean) {
  if (router.canGoBack()) router.back();
  else router.replace(links.home);
  if (finished) message.show({ text: ONBOARDING.practiceDone, icon: 'ok' });
}

/**
 * /r3/practice: a scan of the sample room, always called practice. It counts what is really turned past, by turning the
 * phone, by dragging, with "Show me", or with TalkBack. The camera and the torch stay off and nothing is stored: this file
 * must not import the store.
 */
export function PracticeScreen() {
  const inFront = useIsFocused();
  const still = useReducedMotion();
  const win = useWindowDimensions();
  const [size, setSize] = useState({ w: win.width, h: win.height });
  const captions = useCaptions();
  const [practice] = useState(createPractice);
  const [now, setNow] = useState<PracticeNow>(practice.get);
  const [past, setPast] = useState(0); // percent turned past, for TalkBack
  const [showing, setShowing] = useState(false); // "Show me" turns the view
  const [dragging, setDragging] = useState(false);

  const view = useSpring(START_YAW, FOLLOW);
  const running = inFront && (now.phase === 'turning' || now.phase === 'holding');
  useAwake(running);

  // ---- turning ----
  const last = useRef<{ bearing: number; t: number } | null>(null);
  const turned = useCallback((f: FacingNow) => {
    // After a gap the phone may be held another way: go on from there
    const by = last.current === null || f.t - last.current.t > GAP_MS ? 0 : turnTo(last.current.bearing, f.bearing);
    last.current = { bearing: f.bearing, t: f.t };
    // A hand is never quite still; and while a finger or "Show me" turns the view, the phone doesn't
    if (Math.abs(by) > 0.02 && !dragging && !showing) view.to(view.target() + by);
  }, [dragging, showing, view]);
  const direction = useDirection(inFront && now.phase !== 'done', turned);
  const [gyro, setGyro] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => setGyro(direction.available !== false), 300);
    return () => clearTimeout(t);
  }, [direction]);

  const scale = Math.max(size.w / STAGE.w, size.h / STAGE.h);
  const perDp = 1 / (DP_PER_DEGREE * scale);
  const finger = useRef({ x: 0, v: 0, t: 0 });
  const grab = (e: GestureResponderEvent) => {
    finger.current = { x: e.nativeEvent.pageX, v: 0, t: e.nativeEvent.timestamp };
    setShowing(false);
    setDragging(true);
    view.stop();
  };
  const drag = (e: GestureResponderEvent) => {
    const { pageX, timestamp } = e.nativeEvent;
    const by = (finger.current.x - pageX) * perDp;
    const ms = Math.max(1, timestamp - finger.current.t);
    finger.current = { x: pageX, v: finger.current.v * 0.6 + (by / ms) * 1000 * 0.4, t: timestamp };
    view.jump(view.now().x + by);
  };
  const letGo = () => {
    setDragging(false);
    const { v } = finger.current;
    if (!still && Math.abs(v) > 8) view.to(view.now().x + v * 0.24, { velocity: v, spring: { stiffness: 34, damping: 11.5 } });
  };

  // ---- the scan ----
  const { say, clear } = captions;
  const auto = useRef({ showing, still, since: 0 });
  useEffect(() => {
    auto.current = { ...auto.current, showing, still };
  }, [showing, still]);
  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let told = -1;
    const t = setInterval(() => {
      const at = performance.now();
      const ms = Math.min(100, at - last);
      last = at;
      const a = auto.current;
      if (a.showing && practice.get().phase === 'turning') {
        if (!a.still) view.to(view.target() + (SHOW_DPS * ms) / 1000);
        else if (at - a.since > (NUDGE / SHOW_DPS) * 1000) {
          a.since = at;
          view.jump(view.now().x + NUDGE);
        }
      }
      for (const e of practice.step(ms, view.now().x)) {
        if (e === 'drop') fx('drop');
        else if (e === 'hold') {
          fx('tick');
          say(SCAN.hold, 'find');
        } else if (e === 'found') {
          fx('found');
          say(SCAN.foundAloud, 'find', { quiet: SCAN.foundQuiet });
        } else if (e === 'slow') fx('slow');
        else if (e === 'nearly') say(SCAN.nearly, 'other');
        else if (e === 'done') {
          clear();
          fx('done');
          setShowing(false);
        }
      }
      setNow(practice.get());
      const tens = Math.floor(practice.progress() * 10) * 10;
      if (tens !== told) {
        told = tens;
        setPast(tens);
      }
    }, FRAME);
    return () => clearInterval(t);
  }, [clear, practice, running, say, view]);

  const start = () => {
    clear();
    if (practice.get().phase === 'done') view.jump(START_YAW);
    practice.start();
    setNow(practice.get());
    fx('start');
    say(SCAN.turn, 'other');
  };
  const back = () => {
    fx('close');
    leave(now.phase === 'done');
  };
  useBack('screen', true, back); // nothing is kept, so there is nothing to ask

  const nudge = (by: number) => view.to(view.target() + by);
  const ready = now.phase === 'ready';
  const done = now.phase === 'done';
  const text = ready ? PRACTICE.ready : now.phase === 'holding' ? SCAN.hold : now.tooFast ? SCAN.slow : now.goBack ? PRACTICE.goBack : PRACTICE.spot(1, 1);
  const how = gyro ? PRACTICE.how : PRACTICE.drag;
  const horizon = size.h * 0.41;
  const yaw = () => view.now().x;
  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
      }}
    >
      <View
        style={StyleSheet.absoluteFill}
        accessible={running} accessibilityRole="adjustable" accessibilityLabel={PRACTICE.view} accessibilityValue={{ min: 0, max: 100, now: past }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => nudge(e.nativeEvent.actionName === 'increment' ? NUDGE : -NUDGE)}
        onStartShouldSetResponder={() => !done}
        onResponderTerminationRequest={() => false}
        onResponderGrant={grab} onResponderMove={drag} onResponderRelease={letGo} onResponderTerminate={letGo}
      >
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Pano view={view} width={size.w} scale={scale} horizon={horizon} />
          <Torch width={size.w} height={size.h} />
          <AtLens
            yaw={yaw} width={size.w} scale={scale} horizon={horizon} holding={now.phase === 'holding'} found={now.found} hold={practice.hold} shine={!ready} live={inFront && !done}
          />
        </View>
      </View>
      <Fades />
      <EdgeArrow shown={now.goBack} turn={() => turnTo(yaw(), LENS.yaw)} tone="orange" />

      <CameraTop onBack={back}>
        <CameraPill
          text={text} warn={now.tooFast || now.goBack || now.phase === 'holding'}
          coverage={running ? { bins: practice.coverage, heading: yaw, finds: now.found ? [LENS.yaw] : [] } : null}
        />
      </CameraTop>
      {done ? null : (
        <CameraBottom
          above={
            <View style={styles.above}>
              <Caption line={captions.line} style={styles.caption} />
              {running && !showing ? (
                <Press label={ONBOARDING.find.show} onPress={() => setShowing(true)} style={styles.show}><Txt t="rowTitle" center>{ONBOARDING.find.show}</Txt></Press>
              ) : null}
            </View>
          }
          button={(
            <Shutter
              mode={ready ? 'ready' : 'stop'} label={ready ? PRACTICE.ready : SCAN.stop}
              onPress={ready ? start : back}
            />
          )}
          hint={ready ? how : PRACTICE.label(showing ? SCAN.tapStop : how)}
        />
      )}
      <Panel open={done} id="result" label={RESULT.title(0, 1)} dim onClose={() => leave(true)}>
        <PanelHeader title={RESULT.title(0, 1)} sub={PRACTICE.saved} onClose={() => leave(true)} />
        <View style={styles.result}>
          <Txt t="settingsRow" color={K.text}>{PRACTICE.result}</Txt>
          <ActionTiles
            style={styles.tiles}
            items={[
              { key: 'done', label: COMMON.done, icon: 'check', onPress: () => leave(true) },
              { key: 'again', label: COMMON.tryAgain, icon: 'again', onPress: start },
            ]}
          />
        </View>
      </Panel>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.black, overflow: 'hidden' },
  above: { alignItems: 'center', marginBottom: 26, gap: 16, paddingHorizontal: 40 },
  caption: { minHeight: 26 },
  show: { minHeight: 48, borderRadius: 24, paddingHorizontal: 22, justifyContent: 'center', backgroundColor: 'rgba(40,50,46,0.92)' },
  result: { paddingHorizontal: S.panelText },
  tiles: { marginTop: 18, marginHorizontal: S.side - S.panelText },
});
