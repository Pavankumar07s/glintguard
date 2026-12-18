import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import Glint, { GlintCameraView } from '@glint';
import { feedback } from '@/lib/feedback';
import { useStore } from '@/lib/store';
import { CameraStage } from '@/ui/CameraStage';
import { IconButton, PrimaryButton, Tag, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

const diff = (a: number, b: number) => {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
};
const ON_TARGET = 6; // degrees

/** Guides the camera back to a spot found by the room scan, using the phone's orientation. */
export default function Find() {
  const insets = useSafeAreaInsets();
  const { room, roomSpot } = useStore();
  const spot = room?.spots.filter((s) => s.band !== undefined)[roomSpot];
  const [focused, setFocused] = useState(true);
  const [o, setO] = useState<{ bearing: number; elevation: number } | null>(null);
  const [avail, setAvail] = useState(true);
  const wasOn = useRef(false);

  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  useEffect(() => {
    const st = Glint.startOrientation();
    setAvail(st.available);
    const sub = Glint.addListener('onOrientation', setO);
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
  const onTarget = !!o && sep < ON_TARGET;
  if (onTarget !== wasOn.current) {
    wasOn.current = onTarget;
    if (onTarget) { feedback.alert(); feedback.say('You are facing it. Look closely at the centre.'); }
  }
  const turn = Math.abs(dbS) < ON_TARGET / 2 ? '' : `Turn ${Math.round(Math.abs(db))}° ${db > 0 ? 'right' : 'left'}`;
  const tilt = Math.abs(de) < ON_TARGET ? '' : `tilt ${de > 0 ? 'up' : 'down'} ${Math.round(Math.abs(de))}°`;
  const angle = (Math.atan2(-de, dbS) * 180) / Math.PI; // screen angle for the arrow (0 = right)

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={<IconButton icon="back" label="Back to room map" onPress={() => router.back()} />}
        title={`Find spot ${roomSpot + 1}`}
        right={<Tag text={spot.band === 'look_closer' ? 'LOOK CLOSER' : 'UNCERTAIN'} style={{ marginRight: 12 }} />}
      />
      <CameraStage>
        <GlintCameraView style={StyleSheet.absoluteFill} active={focused} facing="back" previewTorch />
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
          <View style={[styles.reticle, onTarget && { borderColor: C.focus, borderWidth: 3 }]} />
          {!onTarget && o ? (
            <View style={{ position: 'absolute', transform: [{ rotate: `${angle}deg` }, { translateX: 92 }] }}>
              <Svg width={44} height={44} viewBox="0 0 24 24">
                <Path d="M5 12h12M12 6l6 6-6 6" stroke={C.ink} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" fill="none" />
              </Svg>
            </View>
          ) : null}
        </View>
      </CameraStage>
      <View style={styles.rail}>
        {!avail ? (
          <Txt v="body" style={{ color: C.muted, textAlign: 'center' }}>This phone has no orientation sensor, so it can’t point the way.</Txt>
        ) : !o ? (
          <Txt v="body" style={{ color: C.muted, textAlign: 'center' }}>Finding direction…</Txt>
        ) : onTarget ? (
          <>
            <Txt v="heading" style={{ textAlign: 'center' }}>You’re facing it</Txt>
            <Txt v="caption" style={{ textAlign: 'center', marginTop: 6 }}>The spot is near the centre ring. Walk closer and scan that object.</Txt>
          </>
        ) : (
          <>
            <Txt v="heading" style={{ textAlign: 'center' }}>{[turn, tilt].filter(Boolean).join(' · ')}</Txt>
            <Txt v="caption" style={{ textAlign: 'center', marginTop: 6 }}>Stand where you did the room scan.</Txt>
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
  reticle: { width: 64, height: 64, borderRadius: 32, borderWidth: 2, borderColor: 'rgba(243,243,240,0.85)' },
  rail: { flex: 1, justifyContent: 'center', paddingHorizontal: 20 },
});
