import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, AppState, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { type DeviceStateInfo, GlintCameraView, type GlintCameraViewRef, GlintLiquidView, type ProgressEvent } from '@glint';
import { settings, useSettings } from '@/lib/settings';
import { useRoomLight } from '@/lib/useRoomLight';

import { db, usePlace, usePlaces } from '../data';
import { BEFORE, BUILDING, CAMERA, COMMON, LEAVE, NEW_PLACE, PLACES, SCAN, SPOTS } from '../data/copy';
import { roomView } from '../data/records';
import { LIMITS, liveCoverage, type Machine, openPart } from '../data/scanMachine';
import type { Find, PlaceType, RoomKind } from '../data/types';
import { CameraPill, EdgeArrow, HoldRing, message, MessageHost, ModeTabs, Panel, Press, ProgressRing, RoundButton, Shutter, Spinner, SpotCard, Txt, useTextScale } from '../parts';
import { type CloseUpAnswer, closeUpPill } from '../scan/closeUp';
import { optics, useDirection } from '../scan/direction';
import { endingScan, liquidCoverage, nearestTurn, zeroOf } from '../scan/live';
import type { RoomScanState } from '../scan/roomScan';
import { useAwake, useCamera } from '../scan/useCamera';
import { keepsAwake, type Pill, readyPill, roomButton, roomPill } from '../scan/words';
import { Caption, type Line, ObjectFrame, useBack, useCaptions, usePermission } from '../shell';
import { turnTo } from '../springMath';
import { useFrames, useReducedMotion } from '../springs';
import { K, S } from '../tokens';
import { CameraBottom, CameraTop, Fades, Grid, Notice, useLow } from './camera/Frame';
import { LabelSheet } from './camera/LabelSheet';
import { Options } from './camera/Options';
import { AnswerPanel, BeforePanel, LeavePanel } from './camera/Panels';
import { createSession, type Session, type Start } from './camera/session';
import { PlaceProblem, sayNotSaved, useSaveError } from './common';
import { type CameraParams, links } from './links';

const MODES = [{ key: 'room', label: CAMERA.modes.room }, { key: 'object', label: CAMERA.modes.object }];

/** Where the camera was opened from. */
const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/** /r3/camera: 024 to 045 and 075. The room is read first, so that the scan starts with the right list of spots. */
export function CameraScreen() {
  const p = useLocalSearchParams<Record<keyof CameraParams, string>>();
  const places = usePlaces();
  const { state, rec } = usePlace(p.placeId ?? null);
  const [start, setStart] = useState<Start | null>(null);
  const kind = p.kind && p.kind in SPOTS ? (p.kind as RoomKind) : 'bedroom';
  const type = p.type && p.type in NEW_PLACE.kinds ? (p.type as PlaceType) : undefined;
  const mode = p.mode === 'object' || p.findId ? 'object' : 'room';
  const room = rec && p.roomId ? roomView(rec, p.roomId) : null;
  if (!start) {
    if (!p.placeId) setStart({ placeId: null, roomId: null, kind, type, mode, findId: null, open: null });
    else if (rec && (!p.roomId || room)) {
      setStart({
        placeId: p.placeId, roomId: p.roomId ?? null, kind: room?.room.kind ?? kind, mode, findId: p.findId ?? null, open: p.resume === '1' ? (room?.openScan ?? null) : null,
      });
    }
    return (
      <View style={[styles.root, styles.middle]}>
        {p.placeId ? <PlaceProblem state={state === 'ready' ? 'missing' : state} gone={rec ? PLACES.roomGone : PLACES.gone} onRetry={() => void db.load(p.placeId)} onPlaces={leave} /> : null}
      </View>
    );
  }
  return <Camera start={start} storeFailed={places.state === 'failed'} storeReady={places.state === 'ready'} />;
}

function Camera({ start, storeFailed, storeReady }: { start: Start; storeFailed: boolean; storeReady: boolean }) {
  const [session] = useState(() => createSession(start));
  const inFront = useIsFocused();
  const st = useSettings();
  const still = useReducedMotion();
  const permission = usePermission('camera');
  const captions = useCaptions();
  useSaveError();
  const insets = useSafeAreaInsets();
  const view = useRef<GlintCameraViewRef>(null);
  const win = useWindowDimensions();
  const [stage, setStage] = useState({ w: win.width, h: win.height });
  const [mode, setMode] = useState<'room' | 'object'>(start.mode);
  const [options, setOptions] = useState(false);
  const [labelling, setLabelling] = useState(false);
  const [device, setDevice] = useState<DeviceStateInfo>(() => Glint.deviceState());

  const scan = useSyncExternalStore(session.room.subscribe, session.room.get);
  const close = useSyncExternalStore(session.closeUp.subscribe, session.closeUp.get);
  const m = scan.machine;
  const isRoom = mode === 'room';
  const building = isRoom && (m.phase === 'building' || endingScan(m));
  const over = isRoom && m.outcome === 'finished';
  const idle = isRoom ? m.phase === 'ready' : close.phase === 'ready';
  const checking = !isRoom && (close.phase === 'holding' || close.phase === 'moving' || close.phase === 'checking');

  const granted = permission.status === 'granted';
  // When every sweep is in, the camera has nothing left to do: it and the torch go off
  const camera = useCamera(inFront && granted && !over && !(isRoom && m.phase === 'building'));
  const direction = useDirection(inFront && granted, session.turned);
  const light = useRoomLight(inFront && granted && !over && !building, false);
  useAwake(inFront && (isRoom ? keepsAwake(m) : checking));

  // ---- what the scans need from the screen ----
  const { say } = captions;
  const finished = useCallback(() => {
    const t = session.target.get();
    if (t) router.dismissTo(links.room(t.placeId, t.roomId, { result: '1' }));
    else leave();
  }, [session]);
  useEffect(() => {
    Object.assign(session.hooks, {
      camera: view.current, direction, stage, left: leave, notSaved: sayNotSaved,
      say: (text: string, about: 'find' | 'other', quiet?: string) => {
        // The end of a scan is also the end of this page, which stops talking then: a message stays on the next one
        if (text === SCAN.spotDone || text === BUILDING.without) message.show({ text, icon: 'ok' });
        else say(text, about, { quiet });
      },
    });
  });
  useEffect(() => () => session.dispose(), [session]);

  const { room, closeUp } = session;
  // Said once: any lamp is enough for it, and the pill has to say which spot this is
  const lit = light === 'bright' && camera.status === 'ready';
  const saidLit = useRef(false);
  useEffect(() => {
    if (!lit || saidLit.current) return;
    saidLit.current = true;
    message.show({ text: CAMERA.lightsOn });
  }, [lit]);
  // The same for heat: in the pill it stood where "Spot 1 of 3" belongs, for the whole scan
  const hot = isRoom && m.hot;
  const saidHot = useRef(false);
  useEffect(() => {
    if (!hot || saidHot.current) return;
    saidHot.current = true;
    message.show({ text: SCAN.hot });
  }, [hot]);
  useEffect(() => {
    room.send({ type: 'heat', thermal: Glint.deviceState().thermal });
    const warm = Glint.addListener('onDeviceState', (e) => {
      if (e.changed === 'thermal') room.send({ type: 'heat', thermal: e.thermal });
    });
    const app = AppState.addEventListener('change', (s) => {
      if (s !== 'background') return;
      // During a call the microphone is taken. Only then can we tell that it was a call.
      room.interrupt(Glint.deviceState().micAvailable ? 'hidden' : 'call');
      closeUp.interrupt();
    });
    return () => {
      warm.remove();
      app.remove();
    };
  }, [closeUp, room]);
  // The scan ends here; its result is a page of its own
  useEffect(() => {
    if (m.outcome === 'finished' && inFront) finished();
  }, [finished, inFront, m.outcome]);

  // Asked for as soon as the camera is opened: that is what Scan was pressed for (docs/02, "Android asks for the camera")
  const { ask, status } = permission;
  useEffect(() => {
    if (status === 'ask' && inFront) void ask();
  }, [ask, inFront, status]);

  // ---- from the camera ----
  const onProgress = (p: ProgressEvent) => {
    if (p.focalPx && p.frameW && p.frameH) optics.now = { focalPx: p.focalPx, frameW: p.frameW, frameH: p.frameH };
    if (isRoom) room.onProgress(p, performance.now());
    else closeUp.onProgress(p);
  };

  // ---- the buttons ----
  const canStart = granted && camera.status === 'ready' && device.torch;
  const press = () => {
    setOptions(false);
    if (!isRoom) return closeUp.start();
    if (m.phase !== 'ready') return room.send({ type: 'shutter' });
    const now = Glint.deviceState();
    setDevice(now);
    if (!room.start({ ...now, orientation: direction.available !== false })) sayNotSaved();
  };
  const back = () => {
    if (isRoom) {
      // Leaving waits for the last part; building only for what is being stored. Both are over in a moment.
      if (!scan.leaving && m.phase !== 'building') room.send({ type: 'back' });
    } else if (checking) closeUp.stop();
    else leave();
  };
  const doneChecking = () => {
    const t = session.target.get();
    const findId = close.answer?.findId;
    // A find that was opened from its room: that page is underneath, and shows what has changed
    if (start.findId || !t || !findId) leave();
    else router.dismissTo(links.room(t.placeId, t.roomId, { find: findId }));
  };
  useBack('menu', options, () => setOptions(false));
  useBack('panel', !isRoom && close.phase === 'answer', doneChecking);
  useBack('scan', true, back);

  // ---- what is on the screen ----
  const noTorch = !device.torch; // then the native side opens no camera at all
  const pill: Pill = !granted || noTorch ? { text: permission.status === 'checking' ? '' : CAMERA.offPill, warn: false }
    : isRoom ? roomPill(scan, camera.status)
      : checking ? closeUpPill(close)
        : close.hint && camera.status === 'ready' ? { text: close.hint, warn: true } : readyPill(camera.status, CAMERA.objectReady);
  const button = roomButton(m);
  const sweeping = isRoom ? scan.sweep !== 'idle' && scan.sweep !== 'analysing' : checking;
  const paused = isRoom && (m.phase === 'paused' || m.phase === 'leaving' || m.phase === 'lost');
  const off = permission.status === 'refused' || permission.status === 'blocked';
  const lost = granted && camera.status === 'lost' && !building && !over;
  const strip = isRoom && ['scanning', 'holdStill', 'lost', 'paused', 'leaving'].includes(m.phase) && !scan.leaving;
  const rec = usePlace(session.target.get()?.placeId ?? null).rec;
  const find = rec?.finds.find((f) => f.id === close.answer?.findId) ?? null;
  const coverage = useStrip(session, scan, strip);

  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setStage((s) => (s.w === w && s.h === h ? s : { w, h }));
      }}
    >
      {granted ? (
        <GlintCameraView
          ref={view} style={StyleSheet.absoluteFill} active={camera.active} facing="back"
          // During a sweep the scan switches the torch itself; a phone that is too warm gets a rest
          previewTorch={st.previewTorch && !sweeping && !(m.phase === 'paused' && m.paused?.why === 'hot')}
          onState={(e) => {
            const { state } = e.nativeEvent;
            camera.onState(state);
            if (isRoom) room.onState(state);
            else closeUp.onState(state);
          }}
          onProgress={(e) => onProgress(e.nativeEvent)}
          onViewCaptured={(e) => (isRoom ? room.onView(e.nativeEvent, performance.now()) : closeUp.onView(e.nativeEvent))}
          onScanComplete={(e) => (e.nativeEvent.room ? room.onComplete(e.nativeEvent) : closeUp.onComplete(e.nativeEvent))}
          onCameraError={(e) => {
            camera.onError(e.nativeEvent);
            if (isRoom) room.onError();
            else closeUp.onError();
          }}
        />
      ) : null}
      {granted && isRoom && !over ? <Liquid scan={scan} paused={!inFront || building || m.phase === 'ready'} still={still} /> : null}
      {st.grid && granted && !building && !over ? <Grid /> : null}
      {paused || building || over ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: m.phase === 'lost' ? 'rgba(20,22,21,0.62)' : 'rgba(0,0,0,0.42)' }]} /> : null}
      <Fades strong={building} />
      {!isRoom && granted ? <ObjectFrame shown={close.phase !== 'answer'} style={[styles.frame, { top: stage.h * 0.292, height: Math.min(stage.h * 0.437, stage.h * 0.708 - 230) }]} /> : null}
      {isRoom && m.phase === 'holdStill' ? <Candidate session={session} m={m} /> : null}
      {isRoom && m.phase === 'scanning' && scan.sweep === 'running' ? <WayBack session={session} /> : null}

      {!building && !over ? (
        <>
          <CameraTop
            onBack={options ? null : back}
            right={idle && granted && !options ? <RoundButton icon="options" label={CAMERA.options} size={44} onPress={() => setOptions(true)} /> : null}
          >
            <CameraPill
              text={pill.text} warn={pill.warn} options={options && idle ? <Options onClose={() => setOptions(false)} /> : undefined}
              coverage={coverage}
            />
          </CameraTop>
          <CameraBottom
            above={
              <>
                {isRoom && m.visits[m.at] && !scan.leaving ? <NextSpot m={m} onSkip={() => room.send({ type: 'skip' })} /> : null}
                {idle && !start.findId ? (
                  <View style={styles.tabs}><ModeTabs modes={MODES} value={mode} onChange={(k) => { setOptions(false); setMode(k === 'object' ? 'object' : 'room'); }} /></View>
                ) : <Spoken line={captions.line} moving={isRoom && m.phase === 'moving' && !scan.leaving} />}
              </>
            }
            button={isRoom ? (
              <Shutter
                mode={button.sign} label={button.label} onPress={press} voice={scan.sweep === 'analysing' ? 'think' : 'quiet'}
                progress={m.phase === 'scanning' && scan.work !== null ? scan.work : undefined}
                disabled={!!scan.leaving || (['ready', 'paused', 'moving'].includes(m.phase) && !canStart) || (m.phase === 'ready' && !storeReady)}
              />
            ) : (
              <Shutter
                mode={checking ? 'stop' : 'ready'} label={checking ? SCAN.stop : CAMERA.check} disabled={!checking && !canStart}
                onPress={checking ? closeUp.stop : press}
              />
            )}
            right={!sweeping && device.torch && granted ? (
              <RoundButton
                icon="torch" label={st.previewTorch ? CAMERA.torchOff : CAMERA.torchOn} on={st.previewTorch} sound={st.previewTorch ? 'off' : 'on'}
                onPress={() => settings.set({ previewTorch: !st.previewTorch })}
              />
            ) : null}
            hint={scan.leaving && isRoom ? '' : isRoom ? button.hint : checking ? SCAN.tapStop : ''}
          />
        </>
      ) : null}
      {building ? <Building scan={scan} onSkip={room.skipPicture} /> : null}
      {(isRoom && scan.leaving) || over ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.middle]}><Spinner /></View> : null}

      {off ? (
        <Notice
          title={CAMERA.offTitle} text={CAMERA.offText}
          action={permission.status === 'blocked' ? COMMON.openSettings : COMMON.tryAgain}
          onAction={permission.status === 'blocked' ? permission.openSettings : () => void permission.ask()}
        />
      ) : granted && noTorch ? (
        <Notice title={BEFORE.torchNone} action={COMMON.back} onAction={leave} />
      ) : lost ? (
        <Notice title={CAMERA.lostTitle} text={CAMERA.lostText} action={CAMERA.restart} onAction={camera.restart} />
      ) : storeFailed && isRoom && idle ? (
        <Notice title={PLACES.failed} action={COMMON.tryAgain} onAction={() => void db.open()} />
      ) : null}

      <CameraPanel
        now={isRoom
          ? (m.phase === 'lowBattery' ? { id: 'before', m, answer: null, find: null } : m.phase === 'leaving' ? { id: 'leave', m, answer: null, find: null } : null)
          : close.phase === 'answer' ? { id: 'answer', m, answer: close.answer, find } : null}
        onClose={isRoom ? () => room.send({ type: m.phase === 'leaving' ? 'keepGoing' : 'closePanel' }) : doneChecking}
        render={(x) => (x.id === 'before' ? (
          <BeforePanel
            machine={x.m} device={device} onOne={() => room.send({ type: 'scanOne' })} onAll={() => room.send({ type: 'scanAll' })}
            onObject={() => { room.send({ type: 'closePanel' }); setMode('object'); }} onClose={() => room.send({ type: 'closePanel' })}
          />
        ) : x.id === 'leave' ? (
          <LeavePanel
            machine={x.m} onKeep={() => room.send({ type: 'keepGoing' })} onLater={() => room.send({ type: 'saveForLater' })}
            onDiscard={() => room.send({ type: 'discard' })}
          />
        ) : x.answer ? (
          <AnswerPanel answer={x.answer} find={x.find} onAgain={closeUp.again} onDone={doneChecking} onLabel={st.saveScans ? () => setLabelling(true) : undefined} />
        ) : null)}
      />
      {labelling && close.answer ? <LabelSheet scan={close.answer.analysis} host={find?.label ?? 'Object'} onClose={() => setLabelling(false)} /> : null}
      <MessageHost top={insets.top + 104} />
    </View>
  );
}

type Shown = { id: 'before' | 'leave' | 'answer'; m: Machine; answer: CloseUpAnswer | null; find: Find | null };
const PANEL_LABEL: Record<Shown['id'], string> = { before: BEFORE.title, leave: LEAVE.label, answer: CAMERA.modes.object };

/** The one panel of this screen. While it slides away it keeps showing what it was about. */
function CameraPanel({ now, render, onClose }: { now: Shown | null; render: (x: Shown) => React.ReactNode; onClose: () => void }) {
  const [last, setLast] = useState<Shown | null>(now);
  if (now && (now.id !== last?.id || now.m !== last.m || now.answer !== last.answer || now.find !== last.find)) setLast(now);
  const shown = now ?? last;
  return (
    <Panel open={now !== null} id={shown?.id ?? 'before'} label={PANEL_LABEL[shown?.id ?? 'before']} dim onClose={now ? onClose : undefined}>
      {shown ? render(shown) : null}
    </Panel>
  );
}

/** Above this text size the next-spot card needs all the room between the pill and the button. */
const LARGE = 1.3;

/**
 * The spoken line, under the card with the next spot. Its place stays as high as the line was until they get there, or
 * Skip would move under the finger when the words go. At large text the card, which says the same, stands alone.
 */
function Spoken({ line, moving }: { line: Line | null; moving: boolean }) {
  const cardOnly = useTextScale() > LARGE && moving;
  const [held, setHeld] = useState(0);
  if (!moving && held !== 0) setHeld(0);
  const text = cardOnly ? (line?.text ?? '') : '';
  const n = line?.n;
  useEffect(() => {
    if (text) AccessibilityInfo.announceForAccessibility(text);
  }, [n, text]);
  if (cardOnly) return null;
  return (
    <View
      style={[styles.caption, held > 0 && { minHeight: held }]}
      onLayout={(e) => {
        const h = Math.ceil(e.nativeEvent.layout.height);
        if (moving && h > held) setHeld(h);
      }}
    >
      <Caption line={line} />
    </View>
  );
}

/** The strip in the pill: what was turned past, which way the phone points, and what was marked. */
function useStrip(session: Session, scan: RoomScanState, shown: boolean) {
  const { machine: { visits, at, sweep }, marks } = scan;
  return useMemo(() => {
    if (!shown) return null;
    const covered = { visits, at, sweep };
    const zero = zeroOf(covered);
    return {
      bins: liveCoverage(covered),
      heading: () => {
        const now = session.hooks.direction?.now;
        return now && zero ? turnTo(zero.bearing, now.bearing) : 0;
      },
      finds: zero ? marks.map((x) => turnTo(zero.bearing, x.bearing)) : [],
    };
  }, [at, marks, session, shown, sweep, visits]);
}

const ALARM_MS = 1900;

/** Green over what is still to turn past; an orange wave from a glint that was marked. */
function Liquid({ scan, paused, still }: { scan: RoomScanState; paused: boolean; still: boolean }) {
  const { machine: m, found, foundAt, candidate } = scan;
  const [seen, setSeen] = useState(found);
  const [alarm, setAlarm] = useState(false);
  if (found !== seen) {
    setSeen(found);
    setAlarm(true);
  }
  useEffect(() => {
    if (!alarm) return;
    const t = setTimeout(() => setAlarm(false), ALARM_MS);
    return () => clearTimeout(t);
  }, [alarm, seen]);
  const on = ['scanning', 'holdStill', 'lost', 'paused', 'leaving'].includes(m.phase) && scan.sweep !== 'opening';
  const { visits, at, sweep } = m;
  const coverage = useMemo(() => liquidCoverage({ visits, at, sweep }), [at, sweep, visits]);
  // Without a direction the wave starts at the shutter: that is the one when a spot begins
  const wave = useMemo(() => (found > 0 && foundAt ? { id: found, ...foundAt } : { id: 1000 + m.at }), [found, foundAt, m.at]);
  const o = optics.now;
  return (
    <GlintLiquidView
      style={StyleSheet.absoluteFill} coverage={coverage} startBearing={zeroOf(m)?.bearing ?? null} amount={on ? 1 : 0} alarm={alarm ? 1 : 0}
      wave={on ? wave : null} glint={candidate ?? (alarm ? foundAt : null)} focalPx={o?.focalPx} frameW={o?.frameW} frameH={o?.frameH}
      paused={paused || m.phase === 'paused' || m.phase === 'leaving'} still={still}
    />
  );
}

/** 28: the ring on the point that shines, closing for as long as the phone is really held still. */
function Candidate({ session, m }: { session: Session; m: Machine }) {
  useFrames(true, 30);
  const at = session.room.get().candidate;
  const p = at ? session.pointOf(at) : null;
  const hold = m.hold;
  if (!p || !hold) return null;
  return <HoldRing x={p.x} y={p.y} progress={() => (performance.now() - hold.since) / LIMITS.holdMs} />;
}
/** Turn past it and it is on the edge (30). */
const OUT_OF_VIEW = 34;
const GAP_OUT_OF_VIEW = 12;
/** Orange back to what was marked; once the circle is nearly closed, green to the part that is still open. */
function WayBack({ session }: { session: Session }) {
  useFrames(true, 8);
  const gap = () => {
    const now = session.hooks.direction?.now;
    const { machine } = session.room.get();
    const zero = zeroOf(machine);
    if (!now || !zero) return null;
    const facing = turnTo(zero.bearing, now.bearing);
    const open = openPart(machine, facing);
    return open === null ? null : turnTo(facing, open);
  };
  const turn = () => {
    const now = session.hooks.direction?.now;
    return now ? nearestTurn(session.room.get().marks, now.bearing) : null;
  };
  const g = gap();
  const t = turn();
  const back = g === null && t !== null && Math.abs(t) > OUT_OF_VIEW;
  const { hooks } = session;
  useEffect(() => {
    if (!back || hooks.saidWayBack) return;
    hooks.saidWayBack = true; // once per visit: after that they know what it is
    message.show({ text: SCAN.wayBack });
  }, [back, hooks]);
  if (g !== null) return <EdgeArrow key="gap" shown={Math.abs(g) > GAP_OUT_OF_VIEW} turn={() => gap() ?? 0} tone="green" />;
  return <EdgeArrow key="find" shown={back} turn={() => turn() ?? 0} tone="orange" />;
}

/** 31: where to stand next. There is no arrow to it: nobody knows where the bed is (ROUND3, decision 3). */
function NextSpot({ m, onSkip }: { m: Machine; onSkip: () => void }) {
  const shown = m.phase === 'moving';
  const [ever, setEver] = useState(shown);
  if (shown && !ever) setEver(true);
  if (!ever || m.at === 0) return null;
  const spot = m.spots[m.at];
  return (
    <View style={[styles.card, !shown && styles.gone]} pointerEvents={shown ? 'box-none' : 'none'}>
      <SpotCard title={spot.name} reason={spot.why} spot={m.at + 1} total={m.spots.length} onSkip={onSkip} shown={shown} />
    </View>
  );
}

/** 35. The number is of work that is done: parts analysed, steps of the picture, photos stored. */
function Building({ scan, onSkip }: { scan: RoomScanState; onSkip: () => void }) {
  const low = useLow();
  const top = useSafeAreaInsets().top;
  const percent = scan.work === null ? null : Math.floor(scan.work * 100);
  return (
    <View style={[styles.building, { bottom: 74 + low, paddingTop: top }]}>
      <View
        style={styles.ring} accessible accessibilityRole="progressbar" accessibilityLabel={BUILDING.title}
        accessibilityValue={percent === null ? undefined : { min: 0, max: 100, now: percent }}
      >
        {percent === null ? <Spinner size={34} /> : (
          <>
            <View style={StyleSheet.absoluteFill}><ProgressRing value={scan.work ?? 0} size={88} /></View>
            <Txt t="cardTitle" center maxFontSizeMultiplier={1.3}>{`${percent}%`}</Txt>
          </>
        )}
      </View>
      <Txt t="step" center accessibilityLiveRegion="polite" style={styles.buildTitle}>{BUILDING.title}</Txt>
      <View style={styles.skipRoom}>
        {scan.canSkip ? <Press label={BUILDING.skip} onPress={onSkip} style={styles.skip}><Txt t="chip" center color="rgba(255,255,255,0.8)">{BUILDING.skip}</Txt></Press> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.black },
  middle: { alignItems: 'center', justifyContent: 'center' },
  frame: { position: 'absolute', left: 31, right: 31 },
  tabs: { marginBottom: 20 },
  caption: { minHeight: 26, marginBottom: 50, marginHorizontal: 40 },
  card: { marginHorizontal: S.side, marginBottom: 28 },
  gone: { position: 'absolute', left: 0, right: 0, bottom: 220 },
  building: { position: 'absolute', left: S.side, right: S.side, alignItems: 'center' },
  ring: { width: 88, height: 88, alignItems: 'center', justifyContent: 'center' },
  buildTitle: { marginTop: 16, fontSize: 18, lineHeight: 24 },
  skipRoom: { minHeight: 48, marginTop: 2, justifyContent: 'center' },
  skip: { minHeight: 48, paddingHorizontal: 20, justifyContent: 'center' },
});
