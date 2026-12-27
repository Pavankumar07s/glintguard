import { useEffect, useMemo, useState } from 'react';
import { Animated, ScrollView, StyleSheet, View } from 'react-native';

import { GlintRoomView, type RoomProjectEvent } from '@glint';

import { BUILDING, COMMON, SHELL } from '../data/copy';
import { usePlace } from '../data';
import { MainButton } from '../parts/Buttons';
import { Marker } from '../parts/Marker';
import { Spinner } from '../parts/Message';
import { Txt, useTextScale } from '../parts/Txt';
import { useReducedMotion, useSpringTo } from '../springs';
import { K, S } from '../tokens';
import { FlatMap } from './FlatMap';
import { type Layer, LayerSwitch } from './LayerSwitch';
import { EMPTY_STAGE, markerArea, placeInRoom, roomPose, type StageData, type StageMarker, stageOf, type StageSpace } from './stage';

/** What a stored room can show. `state` is that of the place: loading, ready, missing, damaged or newer. */
export function useStage(placeId: string | null, roomId: string | null): { state: ReturnType<typeof usePlace>['state']; stage: StageData } {
  const { state, rec } = usePlace(placeId);
  const stage = useMemo(() => (rec && roomId ? stageOf(rec, roomId) : EMPTY_STAGE), [rec, roomId]);
  return { state, stage };
}

export type RoomStageProps = {
  /** From useStage. */
  stage: StageData;
  /** From PanelScreen: the picture sits above the panel and gets out of its way. */
  space: StageSpace;
  selectedId?: string | null;
  onMarker: (findId: string) => void;
  layer?: Layer;
  /** Left out: no switch. The switch also stays away while there is no picture, or no coverage that fits it. */
  onLayer?: (layer: Layer) => void;
  /** 0..1 darker, behind something else */
  dim?: number;
  /** Words when there is neither a picture nor a direction to show. */
  empty?: string;
  /** "Replay the scan": `stage` is then that of replayStage() too. `yaw` null = the flat map, turned past up to `facing`. */
  replay?: { yaw: number | null; facing: number } | null;
};

/**
 * The user's own room: the 3D picture with its finds as buttons, or the flat map of directions when there is no picture,
 * when it can't be opened, or when the chosen find is not on it. Fills its parent.
 */
export function RoomStage({ stage, space, selectedId = null, onMarker, layer = 'room', onLayer, dim = 0, empty = SHELL.noDirections, replay = null }: RoomStageProps) {
  const [tries, setTries] = useState(0);
  // Of one picture and one try, so another picture starts afresh
  const source = `${stage.pictureId}#${tries}`;
  const [seen, setSeen] = useState<{ source: string; state: 'ready' | 'error' } | null>(null);
  const picture = stage.pictureId === null ? 'none' : seen?.source === source ? seen.state : 'loading';

  const chosenSpot = selectedId === null ? undefined : stage.map.find((m) => m.finds.some((f) => f.id === selectedId));
  const onPicture = selectedId === null || stage.markers.some((m) => m.id === selectedId) || !chosenSpot;
  const flat = picture === 'none' || picture === 'error' || !onPicture || (replay !== null && replay.yaw === null);

  return (
    // Its own layer: Android flattens a plain view away, and the markers' zIndex then put them over the panel
    <View style={[StyleSheet.absoluteFill, styles.own]} collapsable={false} pointerEvents="box-none">
      {stage.pictureId !== null && picture !== 'error' ? (
        <View
          style={[StyleSheet.absoluteFill, flat && styles.hidden]} pointerEvents={flat ? 'none' : 'box-none'}
          importantForAccessibility={flat ? 'no-hide-descendants' : 'auto'}
        >
          <Picture
            key={source} pictureId={stage.pictureId} stage={stage} space={space} selectedId={selectedId} onMarker={onMarker} layer={replay ? 'room' : layer} dim={dim} turn={replay?.yaw ?? null}
            ready={picture === 'ready'} onState={(state) => setSeen({ source, state })}
          />
          {onLayer && !replay && stage.coverage && picture === 'ready' ? (
            <View style={[styles.layers, { top: space.top + 10 }]}><LayerSwitch value={layer} onChange={onLayer} /></View>
          ) : null}
        </View>
      ) : null}
      {flat ? (
        <Flat
          stage={stage} space={space} selectedId={selectedId} onMarker={onMarker} first={chosenSpot?.key} empty={empty} facing={replay?.facing}
          onRetry={picture === 'error' ? () => setTries(tries + 1) : undefined}
        />
      ) : null}
    </View>
  );
}

/** dp a marker's middle keeps from the panel, so it is never cut in half by it */
const MARKER_CLEAR = 14;

/** Where the markers are, moved without rendering anything: this comes 30 times a second. */
function createPlaces() {
  const places = new Map<string, Animated.ValueXY>();
  return (id: string) => {
    let p = places.get(id);
    if (!p) places.set(id, (p = new Animated.ValueXY({ x: 0, y: 0 })));
    return p;
  };
}

function Picture({ pictureId, stage, space, selectedId, onMarker, layer, dim, turn, ready, onState }: {
  pictureId: string; stage: StageData; space: StageSpace; selectedId: string | null; onMarker: (id: string) => void; layer: Layer; dim: number;
  /** Replay: look this way */
  turn: number | null;
  ready: boolean; onState: (state: 'ready' | 'error') => void;
}) {
  const still = useReducedMotion();
  const [placeOf] = useState(createPlaces);
  const [inView, setInView] = useState<ReadonlySet<string>>(new Set());
  const markers = useMemo(() => stage.markers.map((m) => ({ id: m.id, ...placeInRoom(m.rel, m.elevation) })), [stage.markers]);
  const selected = stage.markers.find((m) => m.id === selectedId);
  const pose = roomPose(space, !!selected);
  /** Between the top bar and the panel. With less than this there is no picture to speak of, so it isn't shown at all. */
  const free = space.height - space.bottom - space.top;
  const shown = free > 40;

  const project = ({ points }: RoomProjectEvent) => {
    const now = new Set<string>();
    for (const p of points) {
      const m = stage.markers.find((x) => x.id === p.id);
      if (!m) continue;
      const half = markerArea(m.state) / 2;
      placeOf(p.id).setValue({ x: p.x - half, y: p.y - half });
      // Only over the picture itself: not under the top bar, and not where the panel is
      if (p.visible && p.y > space.top && p.y < space.height - space.bottom - MARKER_CLEAR) now.add(p.id);
    }
    setInView((was) => (was.size === now.size && [...now].every((id) => was.has(id)) ? was : now));
  };

  return (
    <>
      <View
        style={[StyleSheet.absoluteFill, !shown && styles.hidden]} accessible accessibilityRole="image" accessibilityLabel={`${SHELL.picture}. ${BUILDING.approximate}`}
        importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      >
        <GlintRoomView
          style={StyleSheet.absoluteFill}
          source={{ kind: 'vault', id: pictureId }}
          // Turned so that the chosen find is on the far wall, facing us
          yaw={turn ?? (selected ? selected.rel : -34)}
          pitch={selected ? 24 : 33}
          distance={pose.distance}
          centreY={pose.centreY}
          layer={layer === 'checked' && stage.coverage ? 2 : 0}
          coverage={stage.coverage}
          markers={markers}
          dim={dim}
          still={still}
          onProject={(e) => project(e.nativeEvent)}
          onRoomState={(e) => {
            const { state } = e.nativeEvent;
            if (state !== 'loading') onState(state);
          }}
        />
      </View>
      {ready ? (
        <>
          {stage.markers.map((m, i) => (
            <PlacedMarker
              key={m.id} marker={m} place={placeOf(m.id)} shown={shown && inView.has(m.id)} selected={m.id === selectedId} onPress={onMarker}
              over={stage.markers.length - i}
            />
          ))}
          <Note bottom={space.bottom} shown={shown} more={free > 170 ? stage.elsewhere : 0} />
        </>
      ) : <Opening centreY={pose.centreY} />}
    </>
  );
}

function PlacedMarker({ marker, place, shown, selected, over, onPress }: {
  marker: StageMarker; place: Animated.ValueXY; shown: boolean; selected: boolean; over: number; onPress: (id: string) => void;
}) {
  return (
    <Animated.View
      pointerEvents={shown ? 'box-none' : 'none'}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[styles.marker, { zIndex: over, opacity: shown ? 1 : 0, transform: place.getTranslateTransform() }]}
    >
      <Marker state={marker.state} name={marker.name} selected={selected} onPress={() => onPress(marker.id)} />
    </Animated.View>
  );
}

/** Under the picture, just above the panel. Always there with the picture: the walls are of an assumed size (ROUND3 decision 6). */
function Note({ bottom, shown, more }: { bottom: number; shown: boolean; more: number }) {
  const y = useSpringTo(-bottom, 'pnH');
  if (!shown) return null;
  return (
    <Animated.View pointerEvents="none" style={[styles.note, { transform: [{ translateY: y.value }] }]}>
      <Txt t="hint" center color={K.textOnCamera} style={styles.shadow}>
        {more > 0 ? `${BUILDING.approximate}. ${SHELL.notMarked(more)}` : BUILDING.approximate}
      </Txt>
    </Animated.View>
  );
}

/** Only after a moment: most pictures are there before anyone could read it. */
function Opening({ centreY }: { centreY: number }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 350);
    return () => clearTimeout(t);
  }, []);
  if (!late) return null;
  return (
    <View pointerEvents="none" style={[styles.opening, { top: centreY - 30 }]} accessible accessibilityLiveRegion="polite" accessibilityLabel={SHELL.opening}>
      <Spinner />
      <Txt t="hint" center color={K.text2}>{SHELL.opening}</Txt>
    </View>
  );
}

function Flat({ stage, space, selectedId, onMarker, first, empty, onRetry, facing }: {
  stage: StageData; space: StageSpace; selectedId: string | null; onMarker: (id: string) => void; first: string | undefined; empty: string; onRetry?: () => void; facing?: number;
}) {
  const scale = useTextScale();
  const [picked, setPicked] = useState<{ spot: string; for: string | null } | null>(null);
  // A find that was chosen shows the spot it was seen from, until another spot is picked
  const spot = (picked && picked.for === selectedId ? picked.spot : (first ?? picked?.spot)) ?? stage.map[0]?.key ?? '';
  const free = Math.max(0, space.height - space.top - space.bottom);
  const words = (22 + (stage.map.length > 1 ? 60 : 0) + (onRetry ? 90 : 0)) * scale;
  const size = Math.max(200, Math.min(space.width - 2 * S.side, free - words - 24, 400));
  return (
    <ScrollView
      style={[styles.flat, { top: space.top + 6, height: Math.max(0, free - 6) }]}
      contentContainerStyle={styles.flatBody} showsVerticalScrollIndicator={false} overScrollMode="never"
    >
      {onRetry ? (
        <View style={styles.failed} accessibilityLiveRegion="polite">
          <Txt t="rowText" center color={K.text2}>{SHELL.notOpened}</Txt>
          <MainButton label={COMMON.tryAgain} tone="tile" style={styles.retry} onPress={onRetry} />
        </View>
      ) : null}
      {stage.map.length > 0 ? (
        <FlatMap spots={stage.map} spot={spot} onSpot={(key) => setPicked({ spot: key, for: selectedId })} selectedId={selectedId} onMarker={onMarker} size={size} facing={facing} />
      ) : (
        <Txt t="subtitle" center color={K.text2}>{empty}</Txt>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  own: { zIndex: 0 },
  hidden: { opacity: 0 },
  layers: { position: 'absolute', right: S.side - 1, zIndex: 1000 }, // over the markers, which have their own order
  marker: { position: 'absolute', left: 0, top: 0 },
  note: { position: 'absolute', left: 24, right: 24, bottom: 10 },
  shadow: { textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 },
  opening: { position: 'absolute', left: 24, right: 24, alignItems: 'center', gap: 8 },
  flat: { position: 'absolute', left: 0, right: 0 },
  flatBody: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 10, paddingVertical: 6 },
  failed: { alignItems: 'center', gap: 8, paddingHorizontal: 24 },
  retry: { alignSelf: 'center', minHeight: 48 },
});
