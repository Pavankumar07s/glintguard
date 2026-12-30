import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import Glint from '@glint';

import { GAP, HAND, NEW_PLACE, PLACE, PLACES, ROOM, ROOM_NAMES, SHELL, STATUS } from '../data/copy';
import { db, placeTime, usePlace, usePlaces, useRoom } from '../data';
import { canFinish, type Gap, gapsOf, isGapId } from '../data/gaps';
import type { RoomKind } from '../data/types';
import { type Anchor, Menu, type MenuItem, message } from '../parts';
import { type FindPanels, findPanels, openFind, type PanelMenu, useFindOpener } from '../panels/find';
import { settingsPanels, type SettingsPanels } from '../panels/settings';
import { type Bare, floorLine, type Layer, NO_WORK, PanelScreen, type RoomWork, sameWork, sharpOn, TopBar, useBack, usePanels, useStage } from '../shell';
import { fx } from '../fx';
import { InSpace, offerUndo, PlaceProblem, sayNotSaved, useNow, useSaveError } from './common';
import { gapComparable, GapPanel, HistoryPanel } from './HistoryPanels';
import { links, openCamera, up } from './links';
import { kindOfName, nextRoom, placeDates, placeLine, resultOf, roomsOf, scanOf } from './lists';
import { RenameRoomPanel, saved, USUAL_ROOMS } from './NamePanel';
import { ReplayStage, useReplay } from './Replay';
import { ResultPanel, RoomPanel, SpotsPanel } from './RoomPanels';

type Params = { placeId: string; roomId: string; from?: string; result?: string; find?: string };
type Panels = { room: undefined; result: undefined; spots: undefined; rename: undefined; history: undefined; gap: { gapId: string } } & FindPanels & SettingsPanels;
/** What the phone still does for room pictures: distances that come later, and real floors */
const workNow = (): RoomWork => {
  try {
    const { later, floor, pending } = Glint.depthStatus() as Partial<RoomWork>;
    return { later: later ?? null, floor: floor ?? null, pending: pending ?? [] };
  } catch {
    return NO_WORK; // an older native part
  }
};
const sharpNow = () => sharpOn({ get: (key) => Glint.getPref(key) });
/** With these open a tap on the picture may hide everything else. The others ask for something, or say what to do now. */
const MAY_HIDE = new Set(['room', 'result', 'find', 'gap']);

type OpenMenu = { anchor: Anchor; kind: 'room' | 'name' | 'place' };

/** /r3/room/[placeId]/[roomId]: 016, 017, 019, 022 and 050 to 055. `?result=1` after a scan, `?find=` opens a find. */
export function RoomScreen() {
  const p = useLocalSearchParams<Params>();
  // Another room is another page, also when the router reuses this one
  return <RoomPage key={`${p.placeId}/${p.roomId}`} {...p} />;
}

function RoomPage({ placeId, roomId, from, result: showResult, find }: Params) {
  const navigation = useNavigation();
  const { state, view } = useRoom(placeId, roomId);
  const { rec } = usePlace(placeId);
  const { stage } = useStage(placeId, roomId);
  const { places } = usePlaces();
  const now = useNow();
  useSaveError();
  const [layer, setLayer] = useState<Layer>('room');
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [choice, setChoice] = useState<PanelMenu | null>(null); // a menu of the find panels or of Settings
  const [bare, setBare] = useState<Bare>(null); // only the picture is shown
  // Off (Settings, Developer) = the room from above, and its panels as they were before sharp pictures
  const [sharp, setSharp] = useState(sharpNow);
  useFocusEffect(useCallback(() => setSharp(sharpNow()), []));
  const [leaving, setLeaving] = useState(false); // deleted or moved away: this page is on its way out

  const ready = view !== null && rec !== null;
  const nav = usePanels<Panels>(ready ? 'room' : null);
  const readOnly = from !== undefined;
  const has = (findId: string) => !!rec?.finds.some((f) => f.id === findId && f.roomId === roomId);
  useFindOpener(placeId, has, (findId) => nav.open('find', { findId }));

  // What the address asks for is opened once; then it is taken out, so coming back here doesn't open it again
  const { open } = nav;
  const asked = useRef('');
  const [fresh, setFresh] = useState(false); // this page was opened by a scan that just ended
  if (showResult === '1' && !fresh) setFresh(true);
  if ((showResult === '1' || find) && bare) setBare(null); // a panel that opens must be seen
  useEffect(() => {
    const ask = [showResult === '1' ? 'result' : '', find ?? ''].join('/');
    if (!ready || ask === asked.current) return;
    asked.current = ask;
    if (ask === '/') return;
    if (showResult === '1') open('result');
    if (find) open('find', { findId: find });
    navigation.setParams({ result: undefined, find: undefined } as never);
  }, [ready, showResult, find, open, navigation]);

  const gaps = useMemo(() => (rec ? gapsOf(rec, roomId) : []), [rec, roomId]);
  const replay = useReplay(rec, roomId, nav.current?.id === 'room');

  useBack('look', bare !== null, () => setBare(null));

  const rooms = rec ? roomsOf(rec) : [];
  const stay = places.find((x) => x.id === placeId);
  const goUp = () => (from && rooms.length < 2 ? up.toStay(from) : up.toPlace(placeId, from));
  const params = nav.current?.params as { findId?: string; gapId?: string } | undefined;

  const byHand = () => router.navigate(links.hand({ placeId, roomId }));
  const scan = (id = roomId, fresh = false) => { if (rec) openCamera(scanOf(rec, id, fresh)); };
  const next = nextRoom(rooms, roomId);
  /** "Scan it now": that spot of the newest scan, or a new scan when that one is too old to add to. */
  const scanGap = (g: Gap) => (canFinish(g, now) ? openCamera({ placeId, roomId, spot: g.spot }) : scan(roomId, true));
  const openGap = (gapId: string) => nav.open('gap', { gapId });
  const gap = gaps.find((g) => g.id === params?.gapId);
  const { closeAll } = nav;
  const gapGone = params?.gapId !== undefined && !gap;
  useEffect(() => { if (gapGone) closeAll(); }, [closeAll, gapGone]);
  // Too warm to be measured: is it still coming? With distances `flat` goes away by itself, without them the event says so
  const pictureId = view?.room.pictureId ?? null;
  const waits = view?.scans[0]?.flat === 'hot';
  const [work, setWork] = useState(NO_WORK);
  useEffect(() => {
    if (pictureId === null) return;
    const read = () => setWork((was) => {
      const next = workNow();
      return sameWork(was, next) ? was : next;
    });
    read();
    const sub = Glint.addListener('onRoomShape', read);
    return () => sub.remove();
  }, [pictureId, waits]);

  /** Spots belong to a kind of room, so a half-finished scan keeps the kind it was started with. */
  const rename = (name: string, floor?: string, kind: RoomKind | null = kindOfName(name)) => {
    if (db.updateRoom(placeId, roomId, { name, floor, kind: view?.openScan ? undefined : (kind ?? undefined) })) saved();
    else sayNotSaved();
  };

  const remove = () => {
    if (!view) return;
    const last = rooms.length < 2;
    setLeaving(true);
    if (!offerUndo(view.room.name, db.deleteRoom(placeId, roomId))) setLeaving(false);
    else if (!last) up.toPlace(placeId, from);
    else if (from) up.toStay(from);
    else up.toPlaces();
  };

  const moveTo = async (to: string | null) => {
    if (!rec || to === placeId || leaving) return;
    const keepResult = nav.current?.id === 'result';
    setLeaving(true);
    const made = to === null ? db.createPlace({ type: rec.place.type, name: '', rooms: [] })?.placeId ?? null : null;
    const target = to ?? made;
    const ok = target !== null && (await db.moveRoom(placeId, roomId, target));
    if (!ok) {
      if (made) void db.deletePlace(made)?.finish();
      setLeaving(false);
      sayNotSaved();
      return;
    }
    fx('fly');
    message.show({ text: PLACE.movedTo(db.getPlace(target).rec?.place.name ?? NEW_PLACE.name), icon: 'ok' });
    // Not when they went somewhere else in the meantime
    if (navigation.isFocused()) router.replace(links.room(target, roomId, { result: keepResult ? '1' : undefined }));
  };

  const items = (kind: OpenMenu['kind']): MenuItem[] => {
    if (!view) return [];
    if (kind === 'name') {
      const names = USUAL_ROOMS.map((k) => ROOM_NAMES[k]);
      const all = names.includes(view.room.name) ? names : [view.room.name, ...names];
      return [
        ...all.map((n) => ({ key: n, label: n, checked: n === view.room.name, onPress: () => { if (n !== view.room.name) rename(n); } })),
        { key: 'type', label: PLACE.typeName, onPress: () => nav.open('rename') },
      ];
    }
    if (kind === 'place') {
      const all = places.filter((x) => !x.problem).sort((a, b) => placeTime(b) - placeTime(a));
      return [
        ...all.map((x) => ({
          key: x.id, label: x.name, sub: [x.unit, placeDates(x, now)].filter(Boolean).join(', ') || undefined, checked: x.id === placeId,
          onPress: () => void moveTo(x.id),
        })),
        { key: 'new', label: PLACES.add, sub: PLACE.nameLater, onPress: () => void moveTo(null) },
      ];
    }
    const others = rooms.length > 1 && rooms.length < 5 ? rooms : [];
    return [
      ...others.map((r) => ({
        key: r.id, label: r.name, sub: r.status.words, checked: r.id === roomId,
        onPress: () => { if (r.id !== roomId) router.replace(links.room(placeId, r.id, { from })); },
      })),
      ...(rooms.length > 1 ? [{ key: 'all', label: PLACE.allRooms, onPress: () => up.toPlace(placeId, from) }] : []),
      ...(readOnly ? [] : [
        ...(view.openScan ? [{ key: 'again', label: ROOM.scanAgain, onPress: () => scan(roomId, true) }] : []),
        { key: 'hand', label: HAND.title, onPress: byHand },
        { key: 'rename', label: PLACE.rename, onPress: () => nav.open('rename') },
        // the next menu takes the place of this one
        { key: 'move', label: PLACE.move, onPress: () => { if (menu) setMenu({ anchor: menu.anchor, kind: 'place' }); } },
      ]),
      { key: 'delete', label: PLACE.removeRoom, danger: true, onPress: remove },
    ];
  };

  const unit = view ? view.room.unit || view.place.unit : '';
  const sub = !rec ? undefined
    : layer === 'checked' && stage.coverage ? SHELL.checkedNote
      : readOnly && stay ? [unit, placeDates(stay, now)].filter(Boolean).join(', ') : placeLine(unit, rooms.length);
  const result = view ? resultOf(view, work) : null;
  const chosen = params?.findId;
  const hasPhoto = chosen !== undefined && !!rec?.photos.some((x) => x.findId === chosen);

  return (
    <PanelScreen<Panels>
      nav={nav}
      top={<TopBar title={rec?.place.name ?? PLACES.title} sub={sub} onBack={rec ? goUp : up.toPlaces} onPhotos={rec ? () => router.navigate(links.photos(placeId)) : undefined} onSettings={() => nav.open('settings')} />}
      bare={bare !== null}
      stage={(space, panel) => (ready ? (
        <ReplayStage
          inside={sharp ? {
            roomId, fresh, bare, onBare: setBare, mayHide: MAY_HIDE.has(nav.current?.id ?? ''), onLower: panel.tall ? () => panel.to(0) : undefined,
            onPhoto: hasPhoto && nav.current?.id === 'find' ? () => panel.to(1) : undefined, canScan: !readOnly,
            // The result says it too, so not twice on one screen
            floor: nav.current?.id === 'result' && bare === null ? null : floorLine(pictureId, work),
          } : undefined}
          control={replay} stage={stage} space={space} selectedId={params?.findId ?? params?.gapId ?? null}
          onMarker={(id) => (isGapId(id) ? openGap(id) : openFind(placeId, id))} layer={layer} onLayer={setLayer}
          empty={view.scans.length > 0 ? undefined : view.status.tone === 'grey' ? STATUS.notScanned : STATUS.noRoomScan}
        />
      ) : (
        <InSpace space={space}>
          {leaving ? null : (
            <PlaceProblem
              state={state === 'ready' ? 'loading' : state} gone={rec ? PLACES.roomGone : PLACES.gone}
              onRetry={() => void db.load(placeId)} onPlaces={up.toPlaces}
            />
          )}
        </InSpace>
      ))}
      panels={{
        room: {
          label: 'This room', heights: 'room', opens: sharp ? 0 : 1,
          render: () => (ready ? (
            <RoomPanel
              rec={rec} view={view} now={now} replay={replay} gaps={gaps} onGap={(g) => openGap(g.id)} onHistory={() => nav.open('history')}
              onMenu={(anchor) => setMenu({ anchor, kind: 'room' })} onScan={readOnly ? undefined : () => scan()}
              onHand={readOnly ? undefined : byHand}
            />
          ) : null),
        },
        history: {
          label: view ? ROOM.overTime(view.room.name) : ROOM.earlier,
          render: () => (ready ? (
            <HistoryPanel
              rec={rec} room={view.room} now={now} onSee={(id) => openFind(placeId, id)} onScan={readOnly ? undefined : () => scan(roomId, true)}
              onBack={() => void nav.back()}
            />
          ) : null),
        },
        gap: {
          label: gap?.name ?? GAP.notSeen,
          render: ({ gapId }) => {
            const g = gaps.find((x) => x.id === gapId);
            return g && rec ? (
              <GapPanel gap={g} now={now} comparable={gapComparable(rec, g)} onScan={readOnly ? undefined : () => { nav.closeAll(); scanGap(g); }} onClose={() => void nav.back()} />
            ) : null;
          },
        },
        result: {
          label: result?.title ?? '', heights: sharp ? 'tiles' : 'fit',
          render: () => (view && result ? (
            <ResultPanel
              view={view} result={result} next={next !== null} low={sharp} onClose={() => void nav.back()}
              onRoom={(anchor) => setMenu({ anchor, kind: 'name' })} onPlace={(anchor) => setMenu({ anchor, kind: 'place' })}
              onSpots={() => nav.open('spots')} onHand={byHand} onSee={() => { if (result.first) openFind(placeId, result.first.id); }}
              onCarryOn={() => scan()} onNext={() => { if (next) scan(next.id); }} onDone={() => (rooms.length > 1 ? up.toPlace(placeId, from) : nav.closeAll())}
            />
          ) : null),
        },
        spots: { label: 'Spots', render: () => (result ? <SpotsPanel result={result} onBack={() => void nav.back()} /> : null) },
        rename: {
          label: PLACE.renameRoom,
          render: () => (view ? (
            <RenameRoomPanel
              name={view.room.name} floor={view.room.floor} floors={view.place.type === 'house' || view.room.floor !== ''}
              onBack={() => void nav.back()} onSave={(name, floor, kind) => { rename(name, floor, kind); nav.back(); }}
            />
          ) : null),
        },
        ...settingsPanels({ nav, onMenu: setChoice, here: readOnly ? undefined : { placeId, roomId } }),
        ...findPanels({ placeId, nav, readOnly, onMenu: setChoice, low: sharp }),
      }}
      menu={
        <>
          <Menu anchor={menu?.anchor ?? null} items={menu ? items(menu.kind) : []} onClose={() => setMenu(null)} label={menu?.kind === 'place' ? PLACE.move : ROOM.options(view?.room.name ?? '')} />
          <Menu anchor={choice?.anchor ?? null} items={choice?.items ?? []} onClose={() => setChoice(null)} label={choice?.label} />
        </>
      }
      onBack={rec ? goUp : up.toPlaces}
    />
  );
}
