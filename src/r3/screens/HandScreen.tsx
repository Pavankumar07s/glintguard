import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { Image, type ImageSourcePropType, StyleSheet, View } from 'react-native';

import { COMMON, DECIDED_WORDS, FIND_WORDS, HAND, NEW_PLACE, PLACES, SPOTS, STATUS } from '../data/copy';
import { db, usePlace, usePlaces } from '../data';
import { HAND_THINGS, type HandTick, handToday } from '../data/checks';
import { sortRooms } from '../data/records';
import type { HandThing, PlaceType, RoomKind } from '../data/types';
import { Icon, MainButton, PanelHeader, Press, RippleDots, SOLID, StateBadge, Txt, useTextScale } from '../parts';
import { openFind } from '../panels/find';
import { noGyro } from '../scan/direction';
import { createTarget } from '../scan/target';
import { PanelScreen, RoomStage, TopBar, usePanels, usePermission, useStage } from '../shell';
import { K, S } from '../tokens';
import { InSpace, Loading, Notice, sayNotSaved, useNow, useSaveError } from './common';
import { links, openCamera } from './links';
import { placeLine } from './lists';

type Panels = { hand: undefined };

/** The design's own photos of the six kinds: pictures of what is meant, never of this room. */
const PICTURE: Record<HandThing, ImageSourcePropType> = {
  alarm: require('../../../assets/r3/photos/smoke-alarm.jpg'),
  clock: require('../../../assets/r3/photos/alarm-clock.jpg'),
  plug: require('../../../assets/r3/photos/wall-charger.jpg'),
  vent: require('../../../assets/r3/photos/air-vent.jpg'),
  picture: require('../../../assets/r3/photos/picture-frame.jpg'),
  shelf: require('../../../assets/r3/photos/tissue-box.jpg'),
};

const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/** /r3/hand: 076, and 077 when no room is chosen. Six kinds of thing, one by one; with the camera refused, or without the light, a list for the eyes. */
export function HandScreen() {
  const p = useLocalSearchParams<{ placeId?: string; roomId?: string; eye?: string; kind?: string; type?: string }>();
  const nav = usePanels<Panels>('hand');
  const inFront = useIsFocused();
  const now = useNow();
  const places = usePlaces();
  const { state, rec } = usePlace(p.placeId ?? null);
  const permission = usePermission('camera');
  useSaveError();
  const room = rec ? (rec.rooms.find((r) => r.id === p.roomId) ?? sortRooms(rec.rooms)[0]) : undefined;
  const { stage } = useStage(rec && room ? rec.place.id : null, room?.id ?? null);

  const off = permission.status === 'refused' || permission.status === 'blocked';
  const byEye = off || p.eye === '1';
  const ticks = handToday(rec, now);
  const done = HAND_THINGS.filter((t) => ticks[t]).length;
  // Of a place that isn't made yet, when the user has said it
  const kind = p.kind && p.kind in SPOTS ? (p.kind as RoomKind) : 'bedroom';
  const type = p.type && p.type in NEW_PLACE.kinds ? (p.type as PlaceType) : undefined;
  const at = rec && room ? { placeId: rec.place.id, roomId: room.id } : { kind, type };
  // A place that is asked for but not there yet must not get a second one made beside it
  const waiting = p.placeId ? !rec : places.state !== 'ready';

  const look = (thing: HandThing) => openCamera({ ...at, mode: 'object', hand: thing });
  const tick = (thing: HandThing) => {
    const old = ticks[thing];
    if (old?.findId && rec) return openFind(rec.place.id, old.findId); // it was checked with the camera: show what came of it
    if (old && rec) {
      if (!db.removeCheck(rec.place.id, old.checkId)) sayNotSaved();
      return;
    }
    const t = createTarget(db, { placeId: rec?.place.id ?? null, roomId: room?.id ?? null, kind, type }).ensure();
    if (!t || !db.addCheck(t.placeId, { kind: 'hand', roomId: t.roomId, thing, how: 'eye', findId: null })) return sayNotSaved();
    if (!rec) router.setParams(t);
  };

  const sub = off ? HAND.eyeSub : byEye && done === 0 ? HAND.eyeChosen : done > 0 || !noGyro() ? HAND.done(done) : HAND.noGyro;
  return (
    <PanelScreen<Panels>
      nav={nav}
      top={rec
        ? <TopBar title={rec.place.name} sub={placeLine(room?.unit || rec.place.unit, rec.rooms.length)} onBack={leave} />
        : <TopBar title={PLACES.title} sub={places.state !== 'ready' ? undefined : places.places.length > 0 ? PLACES.count(places.places.length) : PLACES.none} onBack={leave} backTo={COMMON.back} />}
      stage={(space) => (rec && room ? (
        <RoomStage stage={stage} space={space} onMarker={(id) => openFind(rec.place.id, id)} empty={rec.scans.some((s) => s.roomId === room.id) ? undefined : STATUS.notScanned} />
      ) : (
        <InSpace space={space}>
          {places.state === 'failed' ? <Notice title={PLACES.failed} actions={[{ label: COMMON.tryAgain, onPress: () => void db.open() }]} />
            : p.placeId && state === 'loading' ? <Loading />
              : p.placeId && state !== 'ready' ? <Notice title={state === 'damaged' ? PLACES.damaged : state === 'newer' ? PLACES.newer : PLACES.gone} />
                : <RippleDots width={space.width} running={inFront} />}
        </InSpace>
      ))}
      panels={{
        hand: {
          label: HAND.title,
          render: () => (
            <>
              <PanelHeader title={HAND.title} sub={sub} onClose={leave} />
              {byEye ? <EyeList ticks={ticks} disabled={waiting} onTick={tick} /> : <Grid ticks={ticks} disabled={waiting} onLook={look} />}
              <Txt t="detail" color={K.text2} style={styles.text}>{byEye ? HAND.eyeText : HAND.text}</Txt>
              {byEye && !off ? <MainButton label={HAND.useLight} tone="tile" style={styles.camera} onPress={() => router.setParams({ eye: undefined })} />
                : !byEye ? <MainButton label={HAND.useEyes} tone="tile" style={styles.camera} onPress={() => router.setParams({ eye: '1' })} /> : null}
              {off ? (
                <MainButton
                  label={HAND.useCamera} tone="tile" style={styles.camera}
                  onPress={permission.status === 'blocked' ? permission.openSettings : () => void permission.ask()}
                />
              ) : null}
            </>
          ),
        },
      }}
      onBack={leave}
    />
  );
}

type Ticks = Partial<Record<HandThing, HandTick>>;

/** What TalkBack adds to the name. A thing that has its answer says it, so that a tick never sounds like "fine". */
const saidOf = (t: HandTick | undefined) =>
  !t ? '' : t.how === 'eye' ? HAND.tickEye : t.shown === null || t.shown === 'fine' ? HAND.tickDone : t.shown === 'confirmed' ? DECIDED_WORDS.confirmed : FIND_WORDS[t.shown];

function Grid({ ticks, disabled, onLook }: { ticks: Ticks; disabled: boolean; onLook: (t: HandThing) => void }) {
  const wide = useTextScale() > 1.4; // three names side by side no longer fit
  return (
    <View style={styles.grid}>
      {HAND_THINGS.map((thing) => (
        <Press
          key={thing} label={[HAND.things[thing].name, saidOf(ticks[thing])].filter(Boolean).join(', ')} disabled={disabled} inList
          onPress={() => onLook(thing)} style={[styles.cell, { width: wide ? '50%' : '33.33%' }]}
        >
          <View>
            <Image source={PICTURE[thing]} style={styles.picture} resizeMode="cover" resizeMethod="resize" />
            <Badge tick={ticks[thing]} />
          </View>
          <Txt t="tileLabel" center style={styles.name}>{HAND.things[thing].name}</Txt>
        </Press>
      ))}
    </View>
  );
}

function EyeList({ ticks, disabled, onTick }: { ticks: Ticks; disabled: boolean; onTick: (t: HandThing) => void }) {
  return (
    <View>
      {HAND_THINGS.map((thing) => {
        const t = ticks[thing];
        const { name, look } = HAND.things[thing];
        return (
          <Press
            key={thing} label={[name, saidOf(t), look].filter(Boolean).join('. ')} role={t?.findId ? 'button' : 'checkbox'} state={t?.findId ? undefined : { checked: !!t }}
            inList small={0.98} sound={t?.findId ? 'tick' : t ? 'off' : 'on'} disabled={disabled} onPress={() => onTick(thing)} style={styles.row}
          >
            <View>
              <Image source={PICTURE[thing]} style={styles.small} resizeMode="cover" resizeMethod="resize" />
              <Badge tick={t} small />
            </View>
            <View style={styles.words}>
              <Txt t="rowTitle">{name}</Txt>
              <Txt t="rowText" color={K.text2}>{look}</Txt>
            </View>
          </Press>
        );
      })}
    </View>
  );
}

/** A tick for what was checked; the sign of the find when it isn't "No lens seen". */
function Badge({ tick, small }: { tick: HandTick | undefined; small?: boolean }) {
  if (!tick) return null;
  const size = small ? 20 : 26;
  return (
    <View style={[styles.badge, small ? { right: -4, bottom: -4 } : { right: -2, bottom: -2 }]}>
      {tick.shown === null || tick.shown === 'fine' ? (
        <View style={[styles.tick, { width: size, height: size, borderRadius: size / 2 }]}><Icon name="check" size={size * 0.62} stroke={2.8} color={K.text} /></View>
      ) : <StateBadge state={tick.shown} size={size} />}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, rowGap: 12 },
  cell: { minHeight: 101, alignItems: 'center', gap: 7, paddingHorizontal: 4 },
  picture: { width: 76, height: 76, borderRadius: 38, backgroundColor: '#0C0D0E' },
  name: { fontFamily: 'RedHatText-Medium', fontSize: 14, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, paddingHorizontal: 20, paddingVertical: 8 },
  small: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#0C0D0E' },
  words: { flex: 1, minWidth: 0 },
  badge: { position: 'absolute' },
  // Looked at, and no more than that: grey, not green
  tick: { backgroundColor: SOLID.pill, alignItems: 'center', justifyContent: 'center' },
  text: { paddingHorizontal: 24, paddingTop: 18, lineHeight: 20 },
  camera: { marginHorizontal: S.side, marginTop: 14, alignSelf: 'stretch' },
});
