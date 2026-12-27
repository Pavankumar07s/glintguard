import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import Glint, { GlintCameraView, type ProgressEvent } from '@glint';
import { useRoomLight } from '@/lib/useRoomLight';

import { db, useFind, usePicture } from '../data';
import { CAMERA, COMMON, FIND, GUIDE, ROOM, SCAN, SPOT_BY_KEY, WAY } from '../data/copy';
import type { FindView } from '../data/records';
import { tickEvery } from '../data/scanMachine';
import { fx } from '../fx';
import { CameraPill, EdgeArrow, HoldRing, MessageHost, RoundButton, Shutter, Txt } from '../parts';
import { type Direction, type FacingNow, optics, useDirection } from '../scan/direction';
import { crossed, type GuideView, guideView, type LockMatch, nextLock, wayOf } from '../scan/guide';
import { separation } from '../scan/live';
import { useAwake, useCamera } from '../scan/useCamera';
import { Caption, useBack, useCaptions, usePermission } from '../shell';
import { useFrames } from '../springs';
import { K } from '../tokens';
import { CameraBottom, CameraTop, Fades, Notice } from './camera/Frame';
import { PlaceProblem } from './common';
import { links } from './links';

const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/** "I'm there" stays for a moment after the ring has left the middle: pressing it moves the phone. */
const THERE_STAYS_MS = 2500;
/** "Right here" can be read before the close-up opens. */
const HERE_MS = 1400;

/** /r3/guide: 061 to 063. By direction and by the find's own picture; there is no distance. */
export function GuideScreen() {
  const { placeId, findId } = useLocalSearchParams<{ placeId: string; findId: string }>();
  const { state, view } = useFind(placeId ?? null, findId ?? null);
  if (view) return <Guide key={view.find.id} view={view} />;
  return (
    <View style={[styles.root, styles.middle]}>
      <PlaceProblem state={state === 'ready' ? 'missing' : state} gone={FIND.gone} onRetry={() => void db.load(placeId)} onPlaces={leave} />
    </View>
  );
}

/** What the words and buttons need: it changes a few times, not 20 times a second. */
type Brief = Pick<GuideView, 'words' | 'say' | 'arrow' | 'centred' | 'ahead'>;

function Guide({ view }: { view: FindView }) {
  const { find, place, room } = view;
  const inFront = useIsFocused();
  const permission = usePermission('camera');
  const granted = permission.status === 'granted';
  const captions = useCaptions();
  const win = useWindowDimensions();
  const [stage, setStage] = useState({ w: win.width, h: win.height });
  const [torch, setTorch] = useState(true);
  const [hasTorch] = useState(() => Glint.deviceState().torch);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [gone, setGone] = useState(false);
  const [there, setThere] = useState(false);
  const [here, setHere] = useState(false);
  const [everAhead, setEverAhead] = useState(false);

  const way = useMemo(() => wayOf(view.observations), [view.observations]);
  const photo = view.photos.find((p) => p.id === way?.observation.torchOnPhotoId) ?? null;
  const { uri } = usePicture(photo?.pictureId ?? null);

  const [closing, setClosing] = useState(false);
  const camera = useCamera(inFront && granted && !closing);
  const bright = useRoomLight(inFront && granted && !here, false) === 'bright';
  useAwake(inFront && granted);

  // Read when something is drawn or ticks; written by the sensor and the camera
  const live = useRef<{ view: GuideView | null; lock: LockMatch | null; bearing: number; off: number }>({ view: null, lock: null, bearing: 0, off: 180 });

  const turned = (f: FacingNow, d: Direction) => {
    if (!way || here) return;
    const heading = d.heading(f.bearing);
    const v = guideView(way.direction, { ...f, heading }, live.current.lock, { optics: optics.now, stage }, live.current.view);
    if (v && crossed(live.current.bearing, f.bearing)) fx('turn', { about: 'find' });
    const to = way.direction.heading;
    live.current = {
      ...live.current, view: v, bearing: f.bearing,
      off: to ? separation(f.bearing, f.elevation, to.bearing + way.direction.rel, way.direction.elevation) : 180,
    };
    if (!v) return setGone(true);
    if (v.ahead) setEverAhead(true);
    setBrief((b) => (b && b.words === v.words && b.arrow === v.arrow && b.centred === v.centred && b.ahead === v.ahead ? b
      : { words: v.words, say: v.say, arrow: v.arrow, centred: v.centred, ahead: v.ahead }));
  };
  const direction = useDirection(inFront && granted && !gone, turned);
  // Without the sensor nothing ever comes: then say so instead of "Finding which way it is"
  const [noGyro, setNoGyro] = useState(false);
  const waiting = inFront && granted && !brief && !gone;
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setNoGyro(direction.available === false), 500);
    return () => clearTimeout(t);
  }, [direction, waiting]);

  const onProgress = (p: ProgressEvent) => {
    live.current.lock = nextLock(live.current.lock, p, performance.now(), { off: live.current.off, history: direction.history, optics: optics.now, stage });
  };

  // The words follow the direction. They are about a find: said aloud only if the settings allow it.
  const { say } = captions;
  const words = brief?.say;
  useEffect(() => {
    if (words && !here) say(words, 'find');
  }, [here, say, words]);

  // Faster the better it is aimed, and quiet once it is in the middle
  const ticking = inFront && !!brief && !brief.centred && !here && !gone;
  useEffect(() => {
    if (!ticking) return;
    let t: ReturnType<typeof setTimeout>;
    const next = () => {
      const v = live.current.view;
      if (v) fx('near', { about: 'find', level: v.aim, pan: v.pan });
      t = setTimeout(next, tickEvery(v?.turn ?? 180) * 1000);
    };
    t = setTimeout(next, 300);
    return () => clearTimeout(t);
  }, [ticking]);

  const centred = !!brief?.centred;
  const [wasCentred, setWasCentred] = useState(false);
  if (centred !== wasCentred) {
    setWasCentred(centred);
    if (centred) setThere(true);
  }
  useEffect(() => {
    if (centred || !there) return;
    const t = setTimeout(() => setThere(false), THERE_STAYS_MS);
    return () => clearTimeout(t);
  }, [centred, there]);

  const { ask, status } = permission;
  useEffect(() => {
    if (status === 'ask' && inFront) void ask();
  }, [ask, inFront, status]);

  const lookCloser = useCallback(() => {
    router.replace(links.camera({ placeId: place.id, roomId: room.id, mode: 'object', findId: find.id }));
  }, [find.id, place.id, room.id]);
  // Only the person can say this: nothing here measures how far it is
  const arrived = () => {
    setHere(true);
    fx('arrive', { about: 'find' });
    say(WAY.sayHere, 'find');
  };
  useEffect(() => {
    if (!here || !inFront) return;
    // Our camera closes first: the close-up opens the same one
    const c = setTimeout(() => setClosing(true), HERE_MS - 250);
    const t = setTimeout(lookCloser, HERE_MS);
    return () => {
      clearTimeout(c);
      clearTimeout(t);
    };
  }, [here, inFront, lookCloser]);

  useBack('screen', true, leave);

  const lost = gone || !way || noGyro;
  const off = status === 'refused' || status === 'blocked';
  const cameraLost = granted && camera.status === 'lost';
  const stop = !there || here;
  const from = way?.observation.spotKey ? SPOT_BY_KEY[way.observation.spotKey].name : null;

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
          style={StyleSheet.absoluteFill} active={camera.active} facing="back" previewTorch={torch}
          findTarget={lost || here ? null : uri} findTargetPos={way?.observation.cropAt ?? null}
          onState={(e) => camera.onState(e.nativeEvent.state)}
          onProgress={(e) => onProgress(e.nativeEvent)}
          onCameraError={(e) => camera.onError(e.nativeEvent)}
        />
      ) : null}
      <Fades />
      {granted && !lost && !cameraLost ? (
        <>
          {here ? (
            <HoldRing x={stage.w / 2} y={stage.h / 2} progress={1} radius={Math.min(130, stage.w * 0.33)} here />
          ) : <Ring read={() => live.current.view} />}
          <EdgeArrow shown={!!brief?.arrow && !here} turn={() => live.current.view?.turn ?? 0} tone="green" />
        </>
      ) : null}

      <CameraTop onBack={leave}>
        <CameraPill
          text={off ? CAMERA.offPill : cameraLost ? CAMERA.lostTitle : lost ? find.label : GUIDE.finding}
          directions={brief && granted && !lost && !cameraLost ? {
            title: here ? WAY.here : brief.words, sub: find.label, turn: () => live.current.view?.turn ?? 0, here,
          } : null}
        />
      </CameraTop>

      {granted && !lost && !cameraLost ? (
        <CameraBottom
          above={
            <>
              {bright && !here ? <Txt t="hint" center color={K.amberText} style={styles.line}>{CAMERA.lightsOn}</Txt> : null}
              {/* The direction is from where they stood then */}
              {from && !everAhead ? <Txt t="subtitle" center color={K.textOnCamera} style={styles.line}>{GUIDE.start(from)}</Txt> : null}
              <Caption line={captions.line} style={styles.caption} />
            </>
          }
          button={
            <Shutter
              mode={stop ? 'stop' : 'ready'} label={stop ? SCAN.stop : SCAN.there} onPress={stop ? leave : arrived}
            />
          }
          right={hasTorch ? (
            <RoundButton icon="torch" label={torch ? CAMERA.torchOff : CAMERA.torchOn} on={torch} sound={torch ? 'off' : 'on'} onPress={() => setTorch(!torch)} />
          ) : null}
          hint={stop ? SCAN.tapStop : GUIDE.tapThere}
        />
      ) : null}

      {off ? (
        <Notice
          title={CAMERA.offTitle} text={CAMERA.offText} action={status === 'blocked' ? COMMON.openSettings : COMMON.tryAgain}
          onAction={status === 'blocked' ? permission.openSettings : () => void permission.ask()}
        />
      ) : lost ? (
        <Notice
          title={noGyro ? GUIDE.noGyro : FIND.noDirection} action={FIND.lookCloser} onAction={lookCloser}
          other={noGyro ? undefined : ROOM.scanAgain}
          onOther={() => router.replace(links.camera({ placeId: place.id, roomId: room.id }))}
        />
      ) : cameraLost ? <Notice title={CAMERA.lostTitle} text={CAMERA.lostText} action={CAMERA.restart} onAction={camera.restart} /> : null}
      <MessageHost />
    </View>
  );
}

/** Round the find while it is in the picture; closed when it is in the middle. */
function Ring({ read }: { read: () => GuideView | null }) {
  useFrames(true, 30);
  const v = read();
  if (!v?.mark) return null;
  return <HoldRing x={v.mark.x} y={v.mark.y} progress={v.centred ? 1 : 0} radius={30} tone="green" />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.black },
  middle: { alignItems: 'center', justifyContent: 'center' },
  line: { marginBottom: 10, marginHorizontal: 40 },
  caption: { minHeight: 26, marginBottom: 50, marginHorizontal: 40 },
});
