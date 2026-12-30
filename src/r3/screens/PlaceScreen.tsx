import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';

import { PLACE, PLACES } from '../data/copy';
import { db, shortWhen, usePlace, usePlaces } from '../data';
import type { PlaceRecord, RoomKind } from '../data/types';
import { foundNothing, placeStatus, scansOf } from '../data/verdict';
import type { PanelMenu } from '../panels/find';
import { settingsPanels, type SettingsPanels } from '../panels/settings';
import { type Anchor, Menu, type MenuItem, PanelHeader, Row, ScanButton, Thumb } from '../parts';
import { PanelScreen, TopBar, usePanels } from '../shell';
import { InSpace, offerUndo, PlaceProblem, RoomThumb, sayNotSaved, TONE, useNow, useSaveError } from './common';
import { links, openCamera, up } from './links';
import { groupRooms, type ListedPlace, nextRoom, placeDates, type RoomItem, roomsOf, scanOf, unitName } from './lists';
import { AddRoomPanel, NamePanel, saved } from './NamePanel';
import { NothingRow } from './RoomPanels';
import { RoomTiles } from './RoomTiles';

type Params = { placeId: string; from?: string };
type Panels = { place: undefined; addRoom: undefined; rename: undefined; unit: undefined } & SettingsPanels;

/** /r3/place/[placeId]: 014, 015, 018 to 022. `?from=` = opened as an earlier stay of that place: read only. */
export function PlaceScreen() {
  const p = useLocalSearchParams<Params>();
  return <PlacePage key={p.placeId} {...p} />;
}

function PlacePage({ placeId, from }: Params) {
  const { state, rec } = usePlace(placeId);
  const { places } = usePlaces();
  const now = useNow();
  useSaveError();
  const [menu, setMenu] = useState<Anchor | null>(null);
  const [choice, setChoice] = useState<PanelMenu | null>(null); // a menu of Settings
  const [leaving, setLeaving] = useState(false);
  const nav = usePanels<Panels>(rec ? 'place' : null);
  const readOnly = from !== undefined;

  // The same ones as long as the place is, so that a change of another place doesn't draw every picture again
  const rooms = useMemo(() => (rec ? roomsOf(rec) : []), [rec]);
  const groups = useMemo(() => (rec ? groupRooms(rooms, rec.place.unit) : []), [rec, rooms]);
  const openRoom = useCallback((roomId: string) => router.navigate(links.room(placeId, roomId, { from })), [placeId, from]);
  const listed = places.find((x) => x.id === placeId);
  const earlier = rec?.place.previousStayId ? places.find((x) => x.id === rec.place.previousStayId) : undefined;
  const floors = rec?.place.type === 'house' || rooms.some((r) => r.floor !== '');
  const goUp = () => (from ? up.toStay(from) : up.toPlaces());

  const keep = (ok: unknown) => {
    if (ok) saved();
    else sayNotSaved();
    nav.closeAll();
  };
  const remove = () => {
    if (!rec) return;
    setLeaving(true);
    if (offerUndo(rec.place.name, db.deletePlace(placeId))) goUp();
    else setLeaving(false);
  };
  const openPhotos = () => router.navigate(links.photos(placeId));
  const openSettings = () => nav.open('settings');
  const items: MenuItem[] = [
    ...(readOnly ? [] : [
      { key: 'add', label: PLACE.addRoomRow, onPress: () => nav.open('addRoom') },
      ...(rec?.place.type === 'hotel' ? [{ key: 'changed', label: PLACE.changed, sub: PLACE.changedSub, onPress: () => nav.open('unit') }] : []),
      { key: 'rename', label: PLACE.rename, onPress: () => nav.open('rename') },
    ]),
    // Nothing was checked yet: then there is nothing to report
    ...(rooms.some((r) => r.status.spotsDone > 0) || rec?.checks?.length ? [{ key: 'report', label: PLACE.report, onPress: () => router.navigate(links.report({ kind: 'checked', placeId })) }] : []),
    { key: 'delete', label: PLACE.remove, danger: true, onPress: remove },
  ];

  return (
    <PanelScreen<Panels>
      nav={nav}
      top={readOnly && rec
        ? <TopBar title={rec.place.name} sub={[rec.place.unit, listed ? placeDates(listed, now) : ''].filter(Boolean).join(', ')} onBack={goUp} onPhotos={openPhotos} onSettings={openSettings} />
        : <TopBar title={PLACES.title} sub={places.length > 0 ? PLACES.count(places.length) : PLACES.none} onBack={goUp} onPhotos={rec ? openPhotos : undefined} onSettings={openSettings} />}
      stage={(space) => (rec ? (
        <RoomTiles groups={groups} space={space} onOpen={openRoom} />
      ) : (
        <InSpace space={space}>
          {leaving ? null : (
            <PlaceProblem state={state === 'ready' ? 'loading' : state} onRetry={() => void db.load(placeId)} onPlaces={up.toPlaces} />
          )}
        </InSpace>
      ))}
      panels={{
        place: {
          label: rec?.place.name ?? '', heights: 'room',
          render: () => (rec ? (
            <PlacePanel
              rec={rec} rooms={rooms} units={groups.length > 1} earlier={earlier} now={now} from={from} onMenu={setMenu}
              onAdd={readOnly ? undefined : () => nav.open('addRoom')}
            />
          ) : null),
        },
        addRoom: {
          label: PLACE.addRoomRow,
          render: () => (rec ? (
            <AddRoomPanel
              taken={rooms.filter((r) => (r.unit || rec.place.unit) === rec.place.unit).map((r) => r.name)} floors={floors} onBack={() => void nav.back()}
              onSave={(r: { name: string; kind: RoomKind; floor: string }) => keep(db.addRoom(placeId, { ...r, unit: rooms.some((x) => x.unit) ? rec.place.unit : '' }))}
            />
          ) : null),
        },
        rename: {
          label: PLACE.renamePlace,
          render: () => (rec ? (
            <NamePanel
              title={PLACE.renamePlace} value={rec.place.name} ideas={PLACE.ideas} unit={rec.place.type === 'hotel' ? rec.place.unit : undefined}
              onBack={() => void nav.back()}
              onSave={(name, unit) => keep(db.updatePlace(placeId, { name, unit: rec.place.type === 'hotel' ? unit : undefined }))}
            />
          ) : null),
        },
        ...settingsPanels({ nav, onMenu: setChoice }),
        unit: {
          label: PLACE.newUnit,
          render: () => (
            <NamePanel
              title={PLACE.newUnit} value="" hint={PLACE.newUnitHint} onBack={() => void nav.back()}
              onSave={(name) => { if (unitName(name)) keep(db.changeUnit(placeId, unitName(name))); else nav.back(); }}
            />
          ),
        },
      }}
      menu={
        <>
          <Menu anchor={menu} items={menu ? items : []} onClose={() => setMenu(null)} label={PLACE.more(rec?.place.name ?? '')} />
          <Menu anchor={choice?.anchor ?? null} items={choice?.items ?? []} onClose={() => setChoice(null)} label={choice?.label} />
        </>
      }
      onBack={goUp}
    />
  );
}

function PlacePanel({ rec, rooms, units, earlier, now, from, onMenu, onAdd }: {
  rec: PlaceRecord; rooms: RoomItem[]; units: boolean; earlier: ListedPlace | undefined; now: number; from: string | undefined;
  onMenu: (from: Anchor) => void;
  /** left out: an earlier stay */
  onAdd?: () => void;
}) {
  const { place } = rec;
  const status = placeStatus(rooms.map((r) => r.status));
  const next = nextRoom(rooms);
  const nothing = rooms.some((r) => foundNothing(r.status.tone));
  const openEarlier = (p: ListedPlace) => {
    const only = p.rooms.length === 1 && !p.problem ? p.rooms[0] : null;
    // On top of this page, so that back leads here again
    router.push(only ? links.room(p.id, only.id, { from: place.id }) : links.place(p.id, place.id));
  };
  return (
    <>
      <PanelHeader
        title={place.name} sub={status.words} subColor={TONE[status.tone]} onTitle={onMenu} titleSpoken={`${PLACE.more(place.name)}. ${status.words}`}
        right={!onAdd ? undefined : next
          ? <ScanButton label={PLACE.scanNext} spoken={`${PLACE.scanNext}, ${next.name}`} logo={false} onPress={() => openCamera(scanOf(rec, next.id))} />
          : <ScanButton label={PLACE.addRoom} logo={false} onPress={onAdd} />}
      />
      {nothing ? <NothingRow onHand={onAdd ? () => router.navigate(links.hand({ placeId: place.id })) : undefined} /> : null}
      {rooms.map((r, i) => {
        const last = scansOf(rec, r.id)[0];
        const when = last ? shortWhen(last.endedAt ?? last.startedAt, last.zone, now) : undefined;
        return (
          <Row
            key={r.id} first={i === 0 && !nothing} title={r.name} sub={r.status.words} subColor={TONE[r.status.tone]} value={when}
            thumb={<RoomThumb thumbId={r.thumbId} add={!last && r.status.tone === 'grey'} />}
            spoken={[r.name, units ? r.unit || place.unit || r.floor : '', r.status.words, when].filter(Boolean).join(', ')}
            onPress={() => router.navigate(links.room(place.id, r.id, { from }))}
          />
        );
      })}
      {onAdd ? <Row title={PLACE.addRoomRow} sub={PLACE.addRoomSub} thumb={<Thumb add="grey" />} first={rooms.length === 0} onPress={onAdd} /> : null}
      {earlier ? (
        <Row
          title={PLACE.earlier} sub={[placeDates(earlier, now), earlier.unit].filter(Boolean).join(', ')}
          thumb={<RoomThumb thumbId={earlier.rooms.find((r) => r.thumbId)?.thumbId} />} onPress={() => openEarlier(earlier)}
        />
      ) : null}
    </>
  );
}
