import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Animated, AppState, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { type DeviceStateInfo, GlintCameraView, type GlintCameraViewRef, GlintLiquidView, type ProgressEvent } from '@glint';
import { settings, useSettings } from '@/lib/settings';
import { useRoomLight } from '@/lib/useRoomLight';

import { db, isComparable, usePlace, usePlaces } from '../data';
import { BEFORE, BUILDING, CAMERA, COMMON, FLOOR, HAND, LEAVE, NEW_PLACE, PLACES, ROUND, SCAN, SPOTS } from '../data/copy';
import { SAFETY } from '../data/copyLegal';
import { gapsOf } from '../data/gaps';
import { roomView } from '../data/records';
import { arrow, canAddPlace, canFinishNow, LIMITS, liveCoverage, type Machine, openPart, viewOf, waitsThere, wayToPlace, wordsFor } from '../data/scanMachine';
import type { Find, HandThing, PlaceType, RoomKind } from '../data/types';
import { notice } from '../outside';
import { liveScan } from '../outside/live';
import { CameraPill, Chip, Chips, EdgeArrow, HoldRing, message, MessageHost, ModeTabs, Panel, Press, ProgressRing, RoundButton, Shutter, Spinner, SpotCard, TiltGuide, Txt, useTextScale } from '../parts';
import { type CloseUpAnswer, closeUpPill, cornersOn } from '../scan/closeUp';
import { darkPlan, looksForGlow } from '../scan/dark';
import { offersDepth } from '../scan/depth';
import { depthNow } from '../scan/depthNow';
import { optics, useDirection } from '../scan/direction';
import { beforeLight } from '../scan/gate';
import { endingScan, liquidCoverage, type PointMark, zeroOf } from '../scan/live';
import type { FloorView } from '../scan/floorLap';
import type { RoomScanState } from '../scan/roomScan';
import { useAwake, useCamera } from '../scan/useCamera';
import { keepsAwake, type Pill, readyPill, roomButton, roomPill } from '../scan/words';
import { Caption, type Line, ObjectFrame, useBack, useCaptions, useInFront, usePermission } from '../shell';
import { turnTo } from '../springMath';
import { fadeOf, useFrames, usePresence, useReducedMotion } from '../springs';
import { K, S, Z } from '../tokens';
import { DarkMode } from './camera/DarkMode';
import { DepthCard } from './camera/DepthCard';
import { CameraBottom, CameraTop, Fades, Grid, type ModeOptions, Notice, useLow } from './camera/Frame';
import { LabelSheet } from './camera/LabelSheet';
import { Options } from './camera/Options';
import { AnswerPanel, BeforePanel, LeavePanel } from './camera/Panels';
import { SafetyPanel } from './camera/SafetyPanel';
import { createSession, type Mode, type Session, type Start } from './camera/session';
import { TalkButton, TalkChips, useTalk } from './camera/Talk';
import { WifiMode } from './camera/WifiMode';
import { PlaceProblem, sayNotSaved, useSaveError } from './common';
import { type CameraParams, links } from './links';

const MODES = (['room', 'object', 'dark', 'wifi'] as const).map((key) => ({ key, label: CAMERA.modes[key] }));

/** Where the camera was opened from. */
const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/** /r3/camera: 024 to 045 and 075. The room is read first: its kind gives the words for what may be in the way. */
export function CameraScreen() {
  const p = useLocalSearchParams<Record<keyof CameraParams, string>>();
  const places = usePlaces();
  const { state, rec } = usePlace(p.placeId ?? null);
  const [start, setStart] = useState<Start | null>(null);
  // "Carry on" in the note about a paused scan, while a camera page is open. If that scan is in it, that page is the one.
  const link = JSON.stringify(p);
  const [opened, setOpened] = useState({ link, page: link });
  const [twin] = useState(() => p.resume === '1' && !!p.roomId && liveScan.get()?.roomId === p.roomId);
  if (opened.link !== link) {
    const other = p.resume === '1' && liveScan.get()?.roomId !== p.roomId;
    setOpened({ link, page: other ? link : opened.page });
    if (other) setStart(null);
  }
  useEffect(() => {
    if (twin) leave();
  }, [twin]);
  const kind = p.kind && p.kind in SPOTS ? (p.kind as RoomKind) : 'bedroom';
  const type = p.type && p.type in NEW_PLACE.kinds ? (p.type as PlaceType) : undefined;
  const hand = p.hand && p.hand in HAND.things ? (p.hand as HandThing) : undefined;
  const mode: Mode = p.findId || hand ? 'object' : MODES.find((m) => m.key === p.mode)?.key ?? 'room';
  const room = rec && p.roomId ? roomView(rec, p.roomId) : null;
  /** "Scan it now": one spot of the newest scan, whether that scan was left halfway or not */
  const was = room?.scans[0];
  const gap = rec && p.roomId && p.spot ? gapsOf(rec, p.roomId).find((g) => g.spot === p.spot) : undefined;
  const missed = gap && was?.spots.find((v) => v.key === gap.spot);
  if (twin) return <View style={styles.root} />;
  if (!start) {
    if (!p.placeId) setStart({ placeId: null, roomId: null, kind, type, mode, findId: null, hand, open: null });
    else if (rec && (!p.roomId || room)) {
      setStart({
        placeId: p.placeId, roomId: p.roomId ?? null, kind: room?.room.kind ?? kind, mode, findId: p.findId ?? null, hand,
        open: was && missed ? was : p.resume === '1' ? (room?.openScan ?? null) : null,
        finish: was && missed ? { spot: missed.key, keep: missed === was.spots[0] && isComparable(missed.heading), was } : undefined,
      });
    }
    return (
      <View style={[styles.root, styles.middle]}>
        {p.placeId ? <PlaceProblem state={state === 'ready' ? 'missing' : state} gone={rec ? PLACES.roomGone : PLACES.gone} onRetry={() => void db.load(p.placeId)} onPlaces={leave} /> : null}
      </View>
    );
  }
  return <Camera key={opened.page} start={start} storeFailed={places.state === 'failed'} storeReady={places.state === 'ready'} />;
}

function Camera({ start, storeFailed, storeReady }: { start: Start; storeFailed: boolean; storeReady: boolean }) {
  const [session] = useState(() => createSession(start));
  const focused = useIsFocused();
  const inFront = useInFront();
  const st = useSettings();
  const still = useReducedMotion();
  const permission = usePermission('camera');
  const captions = useCaptions();
  useSaveError();
  const insets = useSafeAreaInsets();
  const view = useRef<GlintCameraViewRef>(null);
  const win = useWindowDimensions();
  const [stage, setStage] = useState({ w: win.width, h: win.height });
  const [mode, setMode] = useState<Mode>(start.mode);
  const [options, setOptions] = useState(false);
  const [labelling, setLabelling] = useState(false);
  const [putOff, setPutOff] = useState(false); // "Before your first scan" was closed without an answer: it comes back with the button
  const [device, setDevice] = useState<DeviceStateInfo>(() => Glint.deviceState());

  const scan = useSyncExternalStore(session.room.subscribe, session.room.get);
  const close = useSyncExternalStore(session.closeUp.subscribe, session.closeUp.get);
  const dark = useSyncExternalStore(session.dark.subscribe, session.dark.get);
  const wifi = useSyncExternalStore(session.wifi.subscribe, session.wifi.get);
  const m = scan.machine;
  /** what to show: `m`, or already the way to the next place while the last turn is still analysed */
  const v = viewOf(m);
  const there = waitsThere(m);
  const isRoom = mode === 'room';
  /** Dark and Wi-Fi: the other ways to look. They bring their own buttons (camera/DarkMode, camera/WifiMode) */
  const other = mode === 'dark' || mode === 'wifi';
  // Both scans with the light blink the torch. Once, and again when the text has changed; from every way that leads here
  const gate = beforeLight({ mode, read: st.safetyRead, putOff });
  const warning = gate === 'card';
  const [first] = useState(() => st.safetyRead < SAFETY.version); // most visits never need the card
  /** the floor lap after the turn (scan/floorLap.ts); null = none, the normal case */
  const lap = isRoom ? scan.floor : null;
  const building = isRoom && !lap && (m.phase === 'building' || endingScan(m));
  const over = isRoom && m.outcome === 'finished';
  const idle = isRoom ? m.phase === 'ready' : close.phase === 'ready';
  const checking = !isRoom && (close.phase === 'holding' || close.phase === 'moving' || close.phase === 'checking');

  const granted = permission.status === 'granted';
  // When every sweep is in, the camera has nothing left to do: it and the torch go off
  const lens = mode === 'dark' ? darkPlan(st).lens : 'back';
  const camera = useCamera(inFront && granted && !over && !(isRoom && m.phase === 'building'), lens);
  const direction = useDirection(inFront && granted, session.turned);
  const light = useRoomLight(inFront && granted && !over && !building && !other, false);
  useAwake(inFront && (isRoom ? keepsAwake(m) : checking || looksForGlow(dark.phase) || wifi.phase === 'running'));

  // ---- talking to it, and the note about this scan ----
  const started = !['ready', 'lowBattery', 'building', 'done'].includes(m.phase);
  const talk = useTalk(session, scan, captions, inFront && isRoom && started && !building && !lap && !scan.leaving && m.phase !== 'leaving');
  const talking = talk.busy || talk.chips;
  const ended = useRef<(() => void) | null>(null);
  const scanId = started ? session.room.scanId() : null;
  const undecided = m.phase === 'leaving';
  useEffect(() => {
    const t = session.target.get();
    if (!scanId || !t) return;
    liveScan.set({
      ...t, scanId, undecided,
      // End, in the note
      finish: () => new Promise((done) => {
        ended.current = done;
        if (session.room.get().machine.phase !== 'leaving') session.room.send({ type: 'back' });
        session.room.send({ type: 'saveForLater' });
      }),
    });
    notice.follow({ placeId: t.placeId, scanId });
    return () => {
      liveScan.clear(scanId);
      notice.look(); // the question has its answer, or the page has gone
    };
  }, [scanId, session, undecided]);
  useEffect(() => () => ended.current?.(), []);

  // ---- what the scans need from the screen ----
  const { line } = talk.talk;
  const finished = useCallback(() => {
    const t = session.target.get();
    if (t) router.dismissTo(links.room(t.placeId, t.roomId, { result: '1' }));
    else leave();
  }, [session]);
  useEffect(() => {
    Object.assign(session.hooks, {
      camera: view.current, direction, stage, notSaved: sayNotSaved,
      left: () => {
        // End was pressed while another page was over this one
        if (ended.current && !focused) router.dismissTo(links.home);
        else leave();
        ended.current?.();
        ended.current = null;
      },
      say: (text: string, about: 'find' | 'other', quiet?: string) => {
        // The end of a scan is also the end of this page, which stops talking then: a message stays on the next one. No tick: that
        // page is the result, and a green tick over "Nothing found" would read as if all was well
        if (text === SCAN.spotDone || text === SCAN.roundDone || text === BUILDING.without) message.show({ text });
        else line(text, about, quiet);
      },
    });
  });
  useEffect(() => () => session.dispose(), [session]);

  const { room, closeUp, dark: sweep, wifi: network } = session;
  // Said once: any lamp is enough for it, and the pill has to say what to do here
  const lit = light === 'bright' && camera.status === 'ready';
  const saidLit = useRef(false);
  useEffect(() => {
    if (!lit || saidLit.current) return;
    saidLit.current = true;
    message.show({ text: CAMERA.lightsOn });
  }, [lit]);
  // The same for heat: in the pill it stood where "Turn all the way round" belongs, for the whole scan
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
      sweep.interrupt();
      network.stop();
    });
    return () => {
      warm.remove();
      app.remove();
    };
  }, [closeUp, network, room, sweep]);
  // Another page over this one: the camera goes, and nobody would see the answer
  useEffect(() => {
    if (inFront) return;
    sweep.interrupt();
    network.stop();
  }, [inFront, network, sweep]);
  // The scan ends here; its result is a page of its own
  useEffect(() => {
    if (m.outcome === 'finished' && inFront) finished();
  }, [finished, inFront, m.outcome]);

  // Asked for as soon as the camera is opened: that is what Scan was pressed for (docs/02, "Android asks for the camera")
  const { ask, status } = permission;
  useEffect(() => {
    if (status === 'ask' && inFront && !warning && mode !== 'wifi') void ask(); // Wi-Fi needs no camera
  }, [ask, inFront, mode, status, warning]);

  // ---- from the camera ----
  const onProgress = (p: ProgressEvent) => {
    if (p.focalPx && p.frameW && p.frameH) optics.now = { focalPx: p.focalPx, frameW: p.frameW, frameH: p.frameH };
    if (isRoom) room.onProgress(p, performance.now());
    else if (mode === 'dark') sweep.onProgress(p);
    else if (mode === 'object') closeUp.onProgress(p);
  };

  // ---- the buttons ----
  const canStart = granted && camera.status === 'ready' && device.torch;
  const press = () => {
    setOptions(false);
    if (gate !== 'start') return setPutOff(false);
    if (!isRoom) return closeUp.start();
    if (lap) return room.floorRing(); // never the pause of a turn that is over, and no Skip: it is pressed like a button that takes a photo
    if (scan.floorEnds) return; // nor with a second tap
    if (m.phase !== 'ready') return room.send({ type: 'shutter' });
    const now = Glint.deviceState();
    setDevice(now);
    // The 3D room is offered once: scanning without an answer is one too
    if (offersDepth({ asked: st.askedDepth, idle: true, why: depthNow() })) settings.set({ askedDepth: true });
    if (!room.start({ ...now, orientation: direction.available !== false })) sayNotSaved();
  };
  /** From "Check by hand": back to the six things, also when the first of them has made a place since. */
  const backToHand = () => {
    const t = start.hand ? session.target.get() : null;
    if (t) router.dismissTo(links.hand(t));
    return t !== null;
  };
  const back = () => {
    if (mode === 'dark' && sweep.back()) return;
    if (mode === 'wifi' && wifi.phase === 'running') return network.stop();
    if (lap && lap.step !== 'wait') return room.askSkipFloor();
    if (isRoom) {
      // Leaving waits for the last part; building only for what is being stored. Both are over in a moment.
      if (!scan.leaving && m.phase !== 'building') room.send({ type: 'back' });
    } else if (checking) closeUp.stop();
    else if (!backToHand()) leave();
  };
  const doneChecking = () => {
    const t = session.target.get();
    const findId = close.answer?.findId;
    if (backToHand()) return;
    // A find that was opened from its room: that page is underneath, and shows what has changed
    if (start.findId || !t || !findId) leave();
    else router.dismissTo(links.room(t.placeId, t.roomId, { find: findId }));
  };
  useBack('menu', options, () => setOptions(false));
  useBack('menu', talking, talk.talk.close);
  useBack('panel', !isRoom && close.phase === 'answer', doneChecking);
  useBack('panel', warning, () => setPutOff(true));
  useBack('scan', true, back);

  // ---- what is on the screen ----
  const noTorch = !device.torch; // then the native side opens no camera at all
  const pill: Pill = talk.pill ? { text: talk.pill, warn: false } : !granted || noTorch ? { text: permission.status === 'checking' ? '' : CAMERA.offPill, warn: false }
    : isRoom ? roomPill(scan, camera.status)
      : checking ? closeUpPill(close)
        : close.hint && camera.status === 'ready' ? { text: close.hint, warn: true } : readyPill(camera.status, start.hand ? HAND.frame(HAND.things[start.hand].name) : CAMERA.objectReady);
  const button = roomButton(m);
  const sweeping = isRoom ? scan.sweep !== 'idle' && scan.sweep !== 'analysing' : checking;
  const paused = isRoom && (m.phase === 'paused' || m.phase === 'leaving' || m.phase === 'lost');
  const off = permission.status === 'refused' || permission.status === 'blocked';
  const lost = granted && camera.status === 'lost' && !building && !over;
  const strip = isRoom && ['scanning', 'holdStill', 'lost', 'paused', 'leaving'].includes(v.phase) && !scan.leaving;
  const rec = usePlace(session.target.get()?.placeId ?? null).rec;
  const find = rec?.finds.find((f) => f.id === close.answer?.findId) ?? null;
  const coverage = useStrip(session, scan, strip);
  /** The room, or what was said of a place that isn't made yet */
  const here = () => session.target.get() ?? { placeId: start.placeId ?? undefined, kind: start.kind, type: start.type };
  const toHand = () => router.navigate(links.hand(here()));
  /** "Check by hand" as a list for the eyes: no camera, and no light */
  const byEye = () => router.dismissTo(links.hand({ ...here(), eye: '1' }));
  const tabs = (
    <View style={styles.tabs}>
      <ModeTabs modes={MODES} value={mode} onChange={(k) => { setOptions(false); setMode(MODES.find((x) => x.key === k)?.key ?? 'room'); }} />
    </View>
  );
  /** 26, in every mode */
  const more: ModeOptions = {
    button: options ? null : <RoundButton icon="options" label={CAMERA.options} size={44} onPress={() => setOptions(true)} />,
    open: options ? <Options onClose={() => setOptions(false)} /> : undefined,
  };
  /** The lap has the torch itself; and when the phone was too warm for it, no light until the result is here */
  const rests = lap !== null || (isRoom && scan.floorHot);
  const torch = gate === 'start' && !sweeping && !rests && device.torch && granted ? (
    <RoundButton
      icon="torch" label={st.previewTorch ? CAMERA.torchOff : CAMERA.torchOn} on={st.previewTorch} sound={st.previewTorch ? 'off' : 'on'}
      onPress={() => settings.set({ previewTorch: !st.previewTorch })}
    />
  ) : null;

  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setStage((s) => (s.w === w && s.h === h ? s : { w, h }));
      }}
    >
      {/* Not collapsable: the camera must not move to another native parent when the card comes or goes */}
      <View collapsable={false} pointerEvents="box-none" importantForAccessibility={warning ? 'no-hide-descendants' : 'auto'} style={StyleSheet.absoluteFill}>
        {granted ? (
          <GlintCameraView
            ref={view} style={StyleSheet.absoluteFill} active={camera.active} facing={lens} irDetect={mode === 'dark' && looksForGlow(dark.phase)}
            // During a sweep the scan switches the torch itself; a phone that is too warm gets a rest. Before the card is understood: no light
            previewTorch={st.previewTorch && gate === 'start' && !sweeping && !rests && mode !== 'dark' && !(m.phase === 'paused' && m.paused?.why === 'hot')}
            onState={(e) => {
              const { state } = e.nativeEvent;
              camera.onState(state);
              if (isRoom) room.onState(state);
              else if (mode === 'object') closeUp.onState(state);
            }}
            onProgress={(e) => onProgress(e.nativeEvent)}
            onViewCaptured={(e) => (isRoom ? room.onView(e.nativeEvent, performance.now()) : closeUp.onView(e.nativeEvent))}
            onScanComplete={(e) => (e.nativeEvent.room ? room.onComplete(e.nativeEvent) : closeUp.onComplete(e.nativeEvent))}
            onCameraError={(e) => {
              camera.onError(e.nativeEvent);
              if (isRoom) room.onError();
              else if (mode === 'object') closeUp.onError();
              else if (mode === 'dark' && e.nativeEvent.closed) sweep.interrupt();
            }}
          />
        ) : null}
        {granted && isRoom && !over && !lap ? <Liquid scan={scan} paused={!inFront || building || m.phase === 'ready'} still={still} /> : null}
        {st.grid && granted && !building && !over ? <Grid /> : null}
        {paused || building || over ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: m.phase === 'lost' ? 'rgba(20,22,21,0.62)' : 'rgba(0,0,0,0.42)' }]} /> : null}
        <Fades strong={building} />
        {mode === 'object' && granted ? <ObjectFrame shown={close.phase !== 'answer'} style={[styles.frame, cornersOn(stage)]} /> : null}
        {isRoom && m.phase === 'holdStill' ? <Candidate session={session} m={m} /> : null}
        {isRoom && scan.sweep === 'running' && (m.phase === 'scanning' || m.phase === 'holdStill') ? <Points session={session} marks={scan.marks} /> : null}
        {isRoom && m.phase === 'scanning' && scan.sweep === 'running' ? <WayOn session={session} /> : null}

        {mode === 'dark' ? (
          <DarkMode session={session} state={dark} camera={camera.status} granted={granted} stage={stage} tabs={tabs} options={more} onBack={back} onRoom={() => setMode('room')} />
        ) : mode === 'wifi' ? (
          <WifiMode session={session} state={wifi} tabs={tabs} options={more} torch={torch} onBack={back} onRoom={() => setMode('room')} />
        ) : !building && !over ? (
          <>
            <CameraTop
              onBack={options ? null : back}
              right={idle && granted ? more.button : null}
            >
              <ScanPill
                session={session} moving={isRoom && v.phase === 'moving' && !there && !scan.leaving && !talk.pill && !pill.warn}
                text={pill.text} warn={pill.warn} options={idle ? more.open : undefined}
                coverage={coverage}
              />
            </CameraTop>
            {lap && lap.step !== 'wait' ? <View pointerEvents="none" style={[styles.tilt, { top: insets.top + 118 }]}><TiltGuide elevation={() => session.hooks.direction?.now?.elevation ?? null} aim={lap.aim} /></View> : null}
            <CameraBottom
              above={
                <>
                  {isRoom && v.visits[v.at] && !scan.leaving ? <NextSpot m={v} away={talking || there} onSkip={() => room.send({ type: 'skip' })} /> : null}
                  {isRoom && !scan.leaving && !talking ? <RoundChips m={v} send={room.send} onSkip={there && scan.canSkip ? room.skipPicture : undefined} /> : null}
                  <TalkChips link={talk} />
                  <DepthCard idle={isRoom && idle && granted && !options && !start.findId && !start.hand} />
                  {idle && !start.findId && !start.hand ? tabs : <Spoken line={captions.line} moving={isRoom && v.phase === 'moving' && !there && !scan.leaving && !talking} />}
                </>
              }
              button={lap ? (
                <LapRing lap={lap} onPress={press} />
              ) : isRoom ? (
                <Shutter
                  mode={talk.shape && button.sign === 'paused' ? 'scan' : button.sign} label={button.label} onPress={press} voice={talk.shape ?? (scan.sweep === 'analysing' ? 'think' : 'quiet')} level={talk.shape === 'listen' ? talk.talk.level : undefined}
                  progress={m.phase === 'scanning' && scan.work !== null ? scan.work : undefined}
                  disabled={!!scan.leaving || scan.floorEnds || there || (['ready', 'paused', 'moving'].includes(v.phase) && !canStart) || (m.phase === 'ready' && !storeReady)}
                />
              ) : (
                <Shutter
                  mode={checking ? 'stop' : 'ready'} label={checking ? SCAN.stop : CAMERA.check} disabled={!checking && !canStart}
                  onPress={checking ? closeUp.stop : press}
                />
              )}
              left={lap && lap.step !== 'wait' ? (
                <Press label={lap.sure ? FLOOR.sure : FLOOR.skip} onPress={room.askSkipFloor} style={styles.skipLap}><Txt t="chip" center>{lap.sure ? FLOOR.sureShort : FLOOR.skipShort}</Txt></Press>
              ) : talk.on ? <TalkButton link={talk} /> : null}
              right={torch}
              hint={lap ? (lap.step === 'wait' ? '' : FLOOR.auto) : scan.leaving && isRoom ? '' : isRoom ? button.hint : checking ? SCAN.tapStop : ''}
            />
          </>
        ) : null}
        {building ? <Building scan={scan} onSkip={room.skipPicture} onAdd={canAddPlace(m) && !scan.floorEnds ? () => room.send({ type: 'addPlace' }) : undefined} /> : null}
        {(isRoom && scan.leaving) || over ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.middle]}><Spinner /></View> : null}

        {off && mode !== 'wifi' ? (
          <Notice
            title={CAMERA.offTitle} text={CAMERA.offText}
            action={permission.status === 'blocked' ? COMMON.openSettings : COMMON.tryAgain}
            onAction={permission.status === 'blocked' ? permission.openSettings : () => void permission.ask()}
            other={start.hand ? undefined : HAND.title} onOther={toHand}
          />
        ) : granted && noTorch && !other ? (
          <Notice title={BEFORE.torchNone} action={COMMON.back} onAction={leave} />
        ) : lost && mode !== 'wifi' ? (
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
              onHand={() => { room.send({ type: 'closePanel' }); toHand(); }} onClose={() => room.send({ type: 'closePanel' })}
            />
          ) : x.id === 'leave' ? (
            <LeavePanel
              machine={x.m} onKeep={() => room.send({ type: 'keepGoing' })} onLater={() => room.send({ type: 'saveForLater' })}
              onDiscard={() => room.send({ type: 'discard' })} asBefore={!!start.finish}
            />
          ) : x.answer ? (
            <AnswerPanel answer={x.answer} find={x.find} onAgain={closeUp.again} onDone={doneChecking} onLabel={st.saveScans ? () => setLabelling(true) : undefined} />
          ) : null)}
        />
        {labelling && close.answer ? <LabelSheet scan={close.answer.analysis} host={find?.label ?? 'Object'} onClose={() => setLabelling(false)} /> : null}
      </View>
      {first ? (
        <Panel open={warning} id="safety" label={SAFETY.title} dim onClose={warning ? () => setPutOff(true) : undefined}>
          <SafetyPanel onYes={() => settings.set({ safetyRead: SAFETY.version })} onNoLight={byEye} onClose={() => setPutOff(true)} />
        </Panel>
      ) : null}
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
  const { machine: { visits, at, sweep }, marks, floor } = scan;
  return useMemo(() => {
    if (!shown || floor?.step === 'wait') return null;
    if (floor) {
      const { bins, zero } = floor;
      return {
        bins, finds: [],
        heading: () => {
          const now = session.hooks.direction?.now;
          return now && zero ? turnTo(zero.bearing, now.bearing) : 0;
        },
      };
    }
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
  }, [at, floor, marks, session, shown, sweep, visits]);
}

/** Green over what is still to turn past. Nothing here is an alarm: what shines is not checked yet. */
function Liquid({ scan, paused, still }: { scan: RoomScanState; paused: boolean; still: boolean }) {
  const { candidate } = scan;
  const m = viewOf(scan.machine);
  const on = ['scanning', 'holdStill', 'lost', 'paused', 'leaving'].includes(m.phase) && scan.sweep !== 'opening';
  const { visits, at, sweep } = m;
  const coverage = useMemo(() => liquidCoverage({ visits, at, sweep }), [at, sweep, visits]);
  // Without a direction the wave starts at the shutter: that is the one when a round begins
  const wave = useMemo(() => ({ id: 1000 + m.at }), [m.at]);
  const o = optics.now;
  return (
    <GlintLiquidView
      style={StyleSheet.absoluteFill} coverage={coverage} startBearing={zeroOf(m)?.bearing ?? null} amount={on ? 1 : 0} alarm={0}
      wave={on ? wave : null} glint={candidate} focalPx={o?.focalPx} frameW={o?.frameW} frameH={o?.frameH}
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
/** A small ring where something shines, for as long as it does. No words and no arrow back: the result says what it was. */
function Points({ session, marks }: { session: Session; marks: readonly PointMark[] }) {
  const [drawn, setDrawn] = useState<readonly PointMark[]>(marks);
  const [last, setLast] = useState(marks);
  if (last !== marks) {
    setLast(marks);
    // Those that are gone stay in the list until they have faded
    setDrawn([...drawn.filter((d) => !marks.some((m) => m.n === d.n)), ...marks]);
  }
  return drawn.map((p) => (
    <Point key={p.n} session={session} at={p} shown={marks.some((m) => m.n === p.n)} />
  ));
}
function Point({ session, at, shown }: { session: Session; at: PointMark; shown: boolean }) {
  const [s, here] = usePresence(shown, 'cm');
  useFrames(here, 30);
  const p = here ? session.pointOf(at) : null;
  if (!p) return null;
  return <Animated.View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={[styles.point, { left: p.x - POINT_SIZE / 2, top: p.y - POINT_SIZE / 2, opacity: fadeOf(s) }]} />;
}

const GAP_OUT_OF_VIEW = 12;
/** Once a round is nearly closed, or a part of it was missed: green to the part that is still open. */
function WayOn({ session }: { session: Session }) {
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
  const g = gap();
  return <EdgeArrow shown={g !== null && Math.abs(g) > GAP_OUT_OF_VIEW} turn={() => gap() ?? 0} tone="green" />;
}

/** Degrees to turn towards the next place. Null = there is no arrow: its direction is not known, or not any more. */
function turnToPlace(session: Session): number | null {
  const now = session.hooks.direction?.now;
  const to = wayToPlace(viewOf(session.room.get().machine));
  return now && to && isComparable(to) ? turnTo(now.bearing, to.bearing) : null;
}

/**
 * The pill. On the way to another place it is the arrow there. The direction is from where the first turn was made, and the
 * card says so: how far they have walked is not known.
 */
function ScanPill({ session, moving, ...pill }: { session: Session; moving: boolean } & Pick<ComponentProps<typeof CameraPill>, 'text' | 'warn' | 'options' | 'coverage'>) {
  useFrames(moving, 8);
  const turn = moving ? turnToPlace(session) : null;
  return <CameraPill {...pill} directions={turn === null ? null : { title: arrow(turn, 'guide').words, sub: ROUND.more, turn: () => turnToPlace(session) ?? 0 }} />;
}

/** What is never decided for them: enough, or one place more. While the turn runs there is nothing to tap but pause. */
function RoundChips({ m, send, onSkip }: {
  m: Machine; send: (e: { type: 'finishNow' } | { type: 'addPlace' }) => void;
  /** they stand at the next place, and only the picture of the last one keeps them waiting */
  onSkip?: () => void;
}) {
  if (m.phase !== 'moving' && m.phase !== 'paused') return null;
  const [end, add] = [canFinishNow(m), canAddPlace(m)];
  if (!end && !add && !onSkip) return null;
  return (
    <Chips style={styles.rounds}>
      {onSkip ? <Chip camera label={BUILDING.skip} sound="tap" onPress={onSkip} /> : null}
      {end ? <Chip camera label={CAMERA.finishNow} sound="tap" onPress={() => send({ type: 'finishNow' })} /> : null}
      {add ? <Chip camera label={CAMERA.addPlace} sound="tap" onPress={() => send({ type: 'addPlace' })} /> : null}
    </Chips>
  );
}

/** 31: where to look from next, and why. */
function NextSpot({ m, away, onSkip }: { m: Machine; /** the answer or the ready-made questions are in its place */ away: boolean; onSkip: () => void }) {
  const shown = m.phase === 'moving' && !away;
  const [ever, setEver] = useState(shown);
  if (shown && !ever) setEver(true);
  if (!ever || m.at === 0) return null;
  const place = wordsFor(m, m.at);
  return (
    <View style={[styles.card, !shown && styles.gone]} pointerEvents={shown ? 'box-none' : 'none'}>
      <SpotCard title={place.name} reason={place.why} onSkip={onSkip} shown={shown} />
    </View>
  );
}

/** The floor turn in the place of the big button: how much of the circle is photographed. It takes the photos by itself, so a press only says that. */
function LapRing({ lap, onPress }: { lap: FloorView; onPress: () => void }) {
  if (lap.step === 'wait') return <Shutter mode="stop" label={SCAN.leaving} disabled onPress={onPress} />;
  const part = lap.bins.filter(Boolean).length / lap.bins.length;
  return (
    <Press label={`${FLOOR.auto} ${Math.round(part * 100)}%`} onPress={onPress} sound={null} small={1} style={styles.lapRing}>
      <View style={StyleSheet.absoluteFill}><ProgressRing value={part} size={88} /></View>
      <Txt t="cardTitle" center maxFontSizeMultiplier={1.3}>{`${Math.round(part * 100)}%`}</Txt>
    </Press>
  );
}

/** 35. The number is of work that is done: parts analysed, steps of the picture, photos stored. */
function Building({ scan, onSkip, onAdd }: { scan: RoomScanState; onSkip: () => void; /** left out: the scan is over */ onAdd?: () => void }) {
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
      {scan.floorNote ? <Txt t="chip" center color="rgba(255,255,255,0.8)" accessibilityLiveRegion="polite">{scan.floorNote}</Txt> : null}
      <View style={styles.skipRoom}>
        {scan.canSkip ? <Press label={BUILDING.skip} onPress={onSkip} style={styles.skip}><Txt t="chip" center color="rgba(255,255,255,0.8)">{BUILDING.skip}</Txt></Press> : null}
        {onAdd ? <Press label={CAMERA.addPlace} onPress={onAdd} style={styles.skip}><Txt t="chip" center color="rgba(255,255,255,0.8)">{CAMERA.addPlace}</Txt></Press> : null}
      </View>
    </View>
  );
}

/** dp: seen when looked for, and no more */
const POINT_SIZE = 18;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.black },
  middle: { alignItems: 'center', justifyContent: 'center' },
  frame: { position: 'absolute' },
  tabs: { marginBottom: 20 },
  tilt: { position: 'absolute', left: 0, right: 0 },
  lapRing: { width: 88, height: 88, borderRadius: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(5,8,7,0.62)' },
  skipLap: { width: Z.cameraButton, height: Z.cameraButton, borderRadius: Z.cameraButton / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(5,8,7,0.62)' },
  caption: { minHeight: 26, marginBottom: 50, marginHorizontal: 40 },
  card: { marginHorizontal: S.side, marginBottom: 28 },
  rounds: { justifyContent: 'center', marginBottom: 16, paddingHorizontal: S.side },
  point: { position: 'absolute', width: POINT_SIZE, height: POINT_SIZE, borderRadius: POINT_SIZE / 2, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.85)' },
  gone: { position: 'absolute', left: 0, right: 0, bottom: 220 },
  building: { position: 'absolute', left: S.side, right: S.side, alignItems: 'center' },
  ring: { width: 88, height: 88, alignItems: 'center', justifyContent: 'center' },
  buildTitle: { marginTop: 16, fontSize: 18, lineHeight: 24 },
  skipRoom: { minHeight: 48, marginTop: 2, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  skip: { minHeight: 48, paddingHorizontal: 20, justifyContent: 'center' },
});
