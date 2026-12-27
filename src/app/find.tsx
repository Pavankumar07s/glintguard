import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import Glint, { GlintCameraView, type ProgressEvent } from '@glint';
import { feedback } from '@/lib/feedback';
import {
  FRAME_DELAY_MS, blendDir, dirFromBearing, frameToStage, matrixAt, projectDir, pushMatrix, stageToDir,
  type MatrixSample, type Vec3,
} from '@/lib/findRing';
import { useStore } from '@/lib/store';
import { useRoomLight } from '@/lib/useRoomLight';
import { CameraStage } from '@/ui/CameraStage';
import { LightWarning } from '@/ui/LightWarning';
import { IconButton, PrimaryButton, Tag, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

const diff = (a: number, b: number) => {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
};
const ON_TARGET = 5; // degrees
/** visual lock: match quality, and how much better than the next-best place it must be */
const LOCK_SCORE = 0.55;
const LOCK_MARGIN = 0.05;
/** only trust a match when the camera already points roughly at the spot */
const LOCK_GATE_DEG = 25;
const LOCK_HOLD_MS = 800;
/** how far each new match moves the ring (the rest is the previous match): steadies it without lag */
const LOCK_BLEND = 0.7;

/** A visual match: a world direction when the camera's focal length is known, else only a frame position. */
interface Lock { x: number; y: number; dir: Vec3 | null; at: number }

/** Guides the camera back to a spot found by the room scan, using the phone's orientation. */
export default function Find() {
  const insets = useSafeAreaInsets();
  const { room, roomSpot } = useStore();
  const spot = room?.spots.filter((s) => s.band !== undefined)[roomSpot];
  const [focused, setFocused] = useState(true);
  const light = useRoomLight(focused);
  const [o, setO] = useState<{ bearing: number; elevation: number; matrix: number[] } | null>(null);
  const [avail, setAvail] = useState(true);
  const [stale, setStale] = useState(false);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const stageRef = useRef(stage);
  const roomRef = useRef(room);
  roomRef.current = room;
  const matrices = useRef<MatrixSample[]>([]);
  const wasOn = useRef(false);
  // visual lock from the camera: where the saved crop of the spot matches the live preview
  const [lock, setLock] = useState<Lock | null>(null);
  const frame = useRef({ frameW: 960, frameH: 1280 });
  const sepRef = useRef(180);
  const wasLocked = useRef(false);
  const lastLog = useRef(0);
  const onProgress = useCallback((e: { nativeEvent: ProgressEvent }) => {
    const p = e.nativeEvent;
    if (p.lock === undefined) return;
    if (p.frameW && p.frameH) frame.current = { frameW: p.frameW, frameH: p.frameH };
    const l = p.lock;
    const now = Date.now();
    if (l && now - lastLog.current > 1000) { // ~1/s: match quality for tuning
      lastLog.current = now;
      console.log(`GLINT_LOCK ${JSON.stringify({ s: +l.score.toFixed(2), m: +l.margin.toFixed(2), sc: l.scale, sep: Math.round(sepRef.current), ms: p.lockMs })}`);
    }
    if (l && l.score >= LOCK_SCORE && l.margin >= LOCK_MARGIN && sepRef.current < LOCK_GATE_DEG) {
      // anchor the match to the world with the phone's orientation when its frame was taken, so the ring
      // follows the object between matches instead of trailing the camera (src/lib/findRing.ts)
      const taken = matrixAt(matrices.current, now - (p.lockMs ?? 0) - FRAME_DELAY_MS);
      const st = stageRef.current;
      const dir = taken && roomRef.current ? stageToDir(taken, frameToStage(l.x, l.y, frame.current, st), roomRef.current, st) : null;
      setLock((prev) => {
        const fresh = prev && now - prev.at < LOCK_HOLD_MS;
        return {
          x: fresh ? prev.x + LOCK_BLEND * (l.x - prev.x) : l.x,
          y: fresh ? prev.y + LOCK_BLEND * (l.y - prev.y) : l.y,
          dir: dir ? blendDir(fresh ? prev.dir : null, dir, LOCK_BLEND) : null,
          at: now,
        };
      });
    } else {
      setLock((prev) => (prev && now - prev.at > LOCK_HOLD_MS ? null : prev));
    }
  }, []);

  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  useEffect(() => {
    const st = Glint.startOrientation();
    setAvail(st.available);
    // the gyro heading reference resets when the sensor restarts: older room maps can't be pointed back to
    if (room?.epoch !== undefined && !room.absoluteBearing && st.epoch !== room.epoch) setStale(true);
    const sub = Glint.addListener('onOrientation', (e) => {
      matrices.current = pushMatrix(matrices.current, { t: Date.now(), m: e.matrix });
      setO(e);
    });
    return () => { sub.remove(); Glint.stopOrientation(); };
  }, []);

  if (!spot) return <View style={styles.root} />;
  const db = o ? diff(spot.bearing, o.bearing) : 0;
  const de = o ? spot.elevation - o.elevation : 0;
  // true angle between where the camera points and the spot (bearing shrinks by cos(elevation))
  const rad = Math.PI / 180;
  const sep = o
    ? Math.acos(Math.min(1, Math.max(-1,
        Math.sin(spot.elevation * rad) * Math.sin(o.elevation * rad) +
        Math.cos(spot.elevation * rad) * Math.cos(o.elevation * rad) * Math.cos(db * rad)))) / rad
    : 180;
  const dbS = db * Math.cos(((spot.elevation + (o?.elevation ?? 0)) / 2) * rad);
  sepRef.current = sep;
  // locked: the ring sits where the spot's picture was found, so "on target" means that ring is centred
  // anchored to the world: drawn with the latest orientation (gone once the object leaves the preview);
  // without a focal length (older room maps): where the last match was found in the frame
  const lockPt = !lock || !stage.w ? null
    : lock.dir ? (o && room ? projectDir(o.matrix, lock.dir, room, stage, 0) : null)
    : frameToStage(lock.x, lock.y, frame.current, stage);
  const locked = !!lockPt;
  const lockedNow = locked && !wasLocked.current;
  if (locked !== wasLocked.current) {
    wasLocked.current = locked;
    console.log(`GLINT_FIND ${JSON.stringify({ spot: roomSpot, locked, sep: Math.round(sep), lock })}`);
  }
  const onTarget = locked
    ? Math.hypot(lockPt!.x - stage.w / 2, lockPt!.y - stage.h / 2) < Math.min(stage.w, stage.h) * 0.1
    : !!o && sep < ON_TARGET;
  if (onTarget !== wasOn.current) {
    wasOn.current = onTarget;
    if (onTarget) { feedback.alert(); feedback.say('You are facing it. Look closely at the centre.'); }
  }
  // one prompt at a time: when both become true together, "you are facing it" is the useful one
  if (lockedNow && !onTarget) feedback.say('Locked on. Centre the blue ring.');
  const turn = Math.abs(dbS) < ON_TARGET / 2 ? '' : `Turn ${Math.round(Math.abs(db))}° ${db > 0 ? 'right' : 'left'}`;
  const tilt = Math.abs(de) < ON_TARGET ? '' : `tilt ${de > 0 ? 'up' : 'down'} ${Math.round(Math.abs(de))}°`;
  const angle = (Math.atan2(-de, dbS) * 180) / Math.PI; // screen angle for the arrow (0 = right)
  const mark = lockPt ?? (o && room ? projectDir(o.matrix, dirFromBearing(spot.bearing, spot.elevation), room, stage) : null);

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={<IconButton icon="back" label="Back to room map" onPress={() => router.back()} />}
        title={`Find spot ${roomSpot + 1}`}
        right={<Tag text={spot.band === 'look_closer' ? 'LOOK CLOSER' : 'UNCERTAIN'} style={{ marginRight: 12 }} />}
      />
      <CameraStage>
        <GlintCameraView
          style={StyleSheet.absoluteFill}
          active={focused}
          facing="back"
          previewTorch
          findTarget={spot.cropLit}
          findTargetPos={spot.cropGx !== undefined && spot.cropGy !== undefined ? [spot.cropGx, spot.cropGy] : null}
          onProgress={onProgress}
        />
        <View
          pointerEvents="none"
          onLayout={(e) => {
            const next = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
            stageRef.current = next;
            setStage(next);
          }}
          style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}
        >
          <View style={[styles.reticle, onTarget && { borderColor: C.focus, borderWidth: 3 }]} />
          {mark ? (
            <View style={[styles.mark, { left: mark.x - 30, top: mark.y - 30 }, (locked || onTarget) && { borderColor: C.focus }]}>
              {locked ? <View style={styles.lockTag}><Txt v="label" style={{ color: C.onLight, fontSize: 10 }}>LOCKED ON</Txt></View> : null}
            </View>
          ) : null}
          {!onTarget && o && !mark ? (
            <View style={{ position: 'absolute', transform: [{ rotate: `${angle}deg` }, { translateX: 92 }] }}>
              <Svg width={44} height={44} viewBox="0 0 24 24">
                <Path d="M5 12h12M12 6l6 6-6 6" stroke={C.ink} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" fill="none" />
              </Svg>
            </View>
          ) : null}
        </View>
        <LightWarning level={light} />
      </CameraStage>
      <View style={styles.rail}>
        {!avail ? (
          <Txt v="body" style={{ color: C.muted, textAlign: 'center' }}>This phone has no orientation sensor, so it can’t point the way.</Txt>
        ) : stale ? (
          <Txt v="body" style={{ color: C.muted, textAlign: 'center' }}>This room map is too old to point back to. Run the room scan again, then use Find it straight away.</Txt>
        ) : !o ? (
          <Txt v="body" style={{ color: C.muted, textAlign: 'center' }}>Finding direction…</Txt>
        ) : onTarget ? (
          <>
            <Txt v="heading" style={{ textAlign: 'center' }}>You’re facing it</Txt>
            <Txt v="caption" style={{ textAlign: 'center', marginTop: 6 }}>
              {locked ? 'The blue ring is on the spot the room scan saw. Walk closer and scan that object.' : 'The spot is near the centre ring. Walk closer and scan that object.'}
            </Txt>
          </>
        ) : (
          <>
            <Txt v="heading" style={{ textAlign: 'center' }}>{locked ? 'Locked on' : [turn, tilt].filter(Boolean).join(' · ') || 'Almost there'}</Txt>
            <Txt v="caption" style={{ textAlign: 'center', marginTop: 6 }}>
              {locked ? 'Move the phone until the blue ring is in the centre.' : mark ? 'The ring marks the spot. Centre it, then scan that object up close.' : 'Stand where you did the room scan.'}
            </Txt>
          </>
        )}
      </View>
      <View style={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 20 }}>
        <PrimaryButton label="Scan this object up close" onPress={() => router.dismissTo('/scan')} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  mark: { position: 'absolute', width: 60, height: 60, borderRadius: 30, borderWidth: 3, borderColor: C.danger },
  lockTag: { position: 'absolute', top: -22, left: -12, backgroundColor: C.focus, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 },
  reticle: { width: 64, height: 64, borderRadius: 32, borderWidth: 2, borderColor: 'rgba(243,243,240,0.85)' },
  rail: { flex: 1, justifyContent: 'center', paddingHorizontal: 20 },
});
