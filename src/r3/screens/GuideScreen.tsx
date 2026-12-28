import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, useWindowDimensions, View } from 'react-native';

import Glint, { GlintCameraView, type ProgressEvent } from '@glint';
import { useRoomLight } from '@/lib/useRoomLight';

import { db, useFind, usePicture } from '../data';
import { CAMERA, COMMON, FIND, GUIDE, ROOM, SCAN, SPOT_BY_KEY, WAY } from '../data/copy';
import type { FindView } from '../data/records';
import { tickEvery } from '../data/scanMachine';
import { fx } from '../fx';
import { CameraPill, EdgeArrow, HoldRing, MessageHost, Press, RoundButton, Shutter, Txt, useTextScale, ZoneRing } from '../parts';
import { type Direction, type FacingNow, optics, useDirection } from '../scan/direction';
import {
  answered, createSpeaker, crossed, deadEnd, goalOf, type GuideView, type Lead, moved, newLead, photoSize, sceneFor,
} from '../scan/guide';
import { useAwake, useCamera } from '../scan/useCamera';
import { Caption, useBack, useCaptions, useInFront, usePermission } from '../shell';
import { useFrames } from '../springs';
import { K, R } from '../tokens';
import { CameraBottom, CameraTop, Fades, Notice } from './camera/Frame';
import { PlaceProblem } from './common';
import { links } from './links';

const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/** "Right here" can be read before the close-up opens. */
const HERE_MS = 1400;
/** On a lower screen "I don't know the room again yet" reaches down to the main button, already with slightly larger text. */
const LOW_SCREEN = 700;

/** /r3/guide: 061 to 063. By direction, corrected by what the camera recognises of the room; there is no distance. */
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
type Brief = Pick<GuideView, 'state' | 'words' | 'arrow' | 'reached' | 'stuck'> & Pick<Lead, 'sameSession'>;

function Guide({ view }: { view: FindView }) {
  const { find, place, room } = view;
  const inFront = useInFront();
  const permission = usePermission('camera');
  const granted = permission.status === 'granted';
  const captions = useCaptions();
  const win = useWindowDimensions();
  const scale = useTextScale();
  const [stage, setStage] = useState({ w: win.width, h: win.height });
  const [torch, setTorch] = useState(true);
  const [hasTorch] = useState(() => Glint.deviceState().torch);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [gone, setGone] = useState(false);
  const [here, setHere] = useState(false);
  /** once it was recognised, or its direction reached: "I'm there" may be pressed from then on */
  const [there, setThere] = useState(false);
  const [large, setLarge] = useState(false);

  const goal = useMemo(() => goalOf(view.observations, room), [room, view.observations]);
  const photo = view.photos.find((p) => p.id === goal?.observation.torchOnPhotoId) ?? null;
  const { uri } = usePicture(photo?.pictureId ?? null);
  // To compare by eye any photo of it will do
  const { uri: other } = usePicture(photo ? null : (view.torchOn?.pictureId ?? null));
  const tile = uri ?? other;

  const [closing, setClosing] = useState(false);
  const camera = useCamera(inFront && granted && !closing);
  const bright = useRoomLight(inFront && granted && !here, false) === 'bright';
  useAwake(inFront && granted);

  const { say } = captions;
  const [speaker] = useState(createSpeaker);
  // Read when something is drawn or ticks; written by the sensor and the camera
  const live = useRef<{ lead: Lead; bearing: number }>({ lead: newLead(), bearing: 0 });

  const turned = (f: FacingNow, d: Direction) => {
    if (!goal || here) return;
    const lead = moved(live.current.lead, { ...f, heading: d.heading(f.bearing) }, goal, { optics: optics.now, stage });
    const v = lead.view;
    if (v && v.state !== 'look' && crossed(live.current.bearing, f.bearing)) fx('turn', { about: 'find' });
    live.current = { lead, bearing: f.bearing };
    if (!v) return setGone(true);
    if (v.reached || v.state === 'seen') setThere(true);
    const { sameSession } = lead;
    setBrief((b) => (b && b.state === v.state && b.words === v.words && b.arrow === v.arrow && b.reached === v.reached && b.stuck === v.stuck && b.sameSession === sameSession ? b
      : { state: v.state, words: v.words, arrow: v.arrow, reached: v.reached, stuck: v.stuck, sameSession }));
    // The words follow the direction. They are about a find: said aloud only if the settings allow it.
    const line = speaker(v.say, f.t);
    if (line) say(line, 'find');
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
    if (goal && !here) live.current.lead = answered(live.current.lead, p, performance.now(), goal, { optics: optics.now, stage });
  };

  // Faster the better it is aimed, and quiet once it is reached or there is nothing to aim at
  const ticking = inFront && !!brief && !brief.reached && brief.state !== 'look' && !here && !gone;
  useEffect(() => {
    if (!ticking) return;
    let t: ReturnType<typeof setTimeout>;
    const next = () => {
      const v = live.current.lead.view;
      if (v) fx('near', { about: 'find', level: v.aim, pan: v.pan });
      t = setTimeout(next, tickEvery(v?.turn ?? 180) * 1000);
    };
    t = setTimeout(next, 300);
    return () => clearTimeout(t);
  }, [ticking]);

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

  const end = deadEnd({ goal, known: !gone, noGyro });
  const lost = end !== null;
  const off = status === 'refused' || status === 'blocked';
  const cameraLost = granted && camera.status === 'lost';
  const stop = !there || here;
  const from = goal?.observation.spotKey ? SPOT_BY_KEY[goal.observation.spotKey].name : null;
  const stuck = !!brief?.stuck && !here;
  const big = large && tile !== null && !here && !stuck;
  // The notice has "Look closer" for the same find, and back is at the top
  const noRoom = stuck && win.height < LOW_SCREEN;
  const looking = brief?.state === 'look' && !here;
  const size = photoSize(win, scale);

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
          findTarget={lost || here ? null : uri} findTargetPos={goal?.observation.cropAt ?? null} findScene={lost || here ? null : sceneFor(goal, brief?.sameSession ?? null)}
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
          ) : <Mark read={() => live.current.lead.view ?? null} />}
          <EdgeArrow shown={!!brief?.arrow && !here} turn={() => live.current.lead.view?.turn ?? 0} tone="green" />
        </>
      ) : null}

      <CameraTop onBack={leave}>
        <CameraPill
          text={off ? CAMERA.offPill : cameraLost ? CAMERA.lostTitle : lost ? find.label : looking ? GUIDE.look : GUIDE.finding}
          // No arrow while it looks for the room: up would mean straight ahead
          directions={brief && granted && !lost && !cameraLost && !looking ? {
            title: here ? WAY.here : brief.words, sub: find.label, turn: () => live.current.lead.view?.point ?? 0, here,
          } : null}
        />
      </CameraTop>

      {granted && !lost && !cameraLost && !noRoom ? (
        <CameraBottom
          above={
            <>
              {big ? (
                <Press label={GUIDE.photo(find.label)} hint={GUIDE.smaller} state={{ expanded: true }} onPress={() => setLarge(false)} style={[styles.large, { width: size, height: size }]}>
                  <Image source={{ uri: tile }} style={styles.fill} resizeMode="cover" />
                </Press>
              ) : null}
              {bright && !here && !big && brief?.state !== 'look' ? <Txt t="hint" center color={K.amberText} style={styles.line}>{CAMERA.lightsOn}</Txt> : null}
              {/* The direction is from where they stood then */}
              {from && !there && !big && brief?.state === 'rough' ? <Txt t="subtitle" center color={K.textOnCamera} style={styles.line}>{GUIDE.start(from)}</Txt> : null}
              {tile && !big && !here && brief?.state === 'rough' && brief.reached ? <Txt t="subtitle" center color={K.textOnCamera} style={styles.line}>{GUIDE.compare}</Txt> : null}
              <Caption line={captions.line} style={styles.caption} />
            </>
          }
          // Large, it is the button itself: two with the same name would be one too many for TalkBack
          left={tile && !here && !big ? (
            <Press
              label={GUIDE.photo(find.label)} hint={GUIDE.larger} state={{ expanded: false }} disabled={stuck}
              onPress={() => setLarge(true)} style={styles.tile}
            >
              <Image source={{ uri: tile }} style={styles.fill} resizeMode="cover" />
            </Press>
          ) : null}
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
          title={end === 'noGyro' ? GUIDE.noGyro : FIND.noDirection} action={FIND.lookCloser} onAction={lookCloser}
          other={end === 'noGyro' ? undefined : ROOM.scanAgain}
          onOther={() => router.replace(links.camera({ placeId: place.id, roomId: room.id }))}
        />
      ) : cameraLost ? <Notice title={CAMERA.lostTitle} text={CAMERA.lostText} action={CAMERA.restart} onAction={camera.restart} /> : stuck ? (
        // The camera goes on looking behind it: once the room is recognised this is gone
        <Notice
          title={GUIDE.notKnown} text={GUIDE.notKnownText} action={FIND.lookCloser} onAction={lookCloser}
          other={ROOM.scanAgain} onOther={() => router.replace(links.camera({ placeId: place.id, roomId: room.id }))}
        />
      ) : null}
      <MessageHost />
    </View>
  );
}

/**
 * The green ring only while the camera recognises the place. While only the gyro keeps it there, a dashed circle that grows; a
 * direction alone gets the wide one.
 */
function Mark({ read }: { read: () => GuideView | null }) {
  useFrames(true, 30);
  const v = read();
  if (!v?.mark) return null;
  return v.state === 'seen' ? <HoldRing {...v.mark} progress={1} tone="green" /> : <ZoneRing {...v.mark} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.black },
  middle: { alignItems: 'center', justifyContent: 'center' },
  line: { marginBottom: 10, marginHorizontal: 40 },
  // Wider than the 48 beside the button, into the free space: 72 fits from 320 dp on
  tile: { position: 'absolute', left: -14, top: -12, width: 72, height: 72, borderRadius: R.tile, overflow: 'hidden', borderWidth: 2, borderColor: K.text },
  large: { alignSelf: 'center', marginBottom: 14, borderRadius: R.photo, overflow: 'hidden', borderWidth: 2, borderColor: K.text },
  fill: { width: '100%', height: '100%' },
  caption: { minHeight: 26, marginBottom: 50, marginHorizontal: 40 },
});
