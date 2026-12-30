import { router } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import { Animated, BackHandler, Keyboard, SectionList, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { COMMON, PLACES, STATUS } from '../data/copy';
import { db, usePlaces } from '../data';
import { foundNothing } from '../data/verdict';
import type { PanelMenu } from '../panels/find';
import { settingsPanels, type SettingsPanels } from '../panels/settings';
import { EDGE, Field, Icon, Menu, Press, StateBadge, Txt } from '../parts';
import { PanelScreen, type StageSpace, TopBar, usePane, usePanels } from '../shell';
import { K, R, S } from '../tokens';
import { InSpace, Loading, Notice, RoomPicture, sayNotSaved, TONE, useKeyboardLift, useNow, useSaveError } from './common';
import { HomeScreen } from './HomeScreen';
import { links, openCamera } from './links';
import { lastRoom, type ListedPlace, placeBadge, placeDates, placeLine, placePage } from './lists';
import { type NewPlace, NewPlacePanel, PLACE_ICON } from './NewPlacePanel';
import { UpdateLine } from './UpdateLine';

type Panels = { newPlace: undefined } & SettingsPanels;
const BAR = 54;

/** /r3/places: 011, 012 and 013. In a wide window the places are on the left already (WideFrame), so this is what is beside them. */
export function PlacesScreen() {
  return usePane() === 'detail' ? <HomeScreen beside={() => BackHandler.exitApp()} /> : <PlacesList />;
}

/** Back leaves the app from here. As the left half of a wide window it leaves back to the page on the right. */
export function PlacesList() {
  const beside = usePane() === 'list';
  const nav = usePanels<Panels>(null);
  const { state, places } = usePlaces();
  const now = useNow();
  useSaveError();
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState<PanelMenu | null>(null); // a menu of Settings
  /** the place where something was done last: its photos are the ones the button shows */
  const last = lastRoom(places)?.placeId;

  const start = (p: NewPlace) => {
    const made = db.createPlace(p);
    if (!made) return sayNotSaved();
    nav.closeAll();
    setQuery(''); // or the new place stays hidden behind the search
    openCamera({ placeId: made.placeId, roomId: made.roomIds[0] });
  };

  return (
    <PanelScreen<Panels>
      nav={nav}
      top={(
        <TopBar
          onLogoHold={() => router.navigate('/settings?at=developer')} onPhotos={last ? () => router.navigate(links.photos(last)) : undefined}
          onSettings={() => { Keyboard.dismiss(); nav.open('settings'); }}
        />
      )}
      stage={(space) => (
        state === 'ready' ? (
          <List space={space} places={places} query={query} onQuery={setQuery} now={now} onNew={() => nav.open('newPlace')} onUpdate={() => nav.open('updates')} covered={nav.current !== null} />
        ) : (
          <InSpace space={space}>
            {state === 'failed' ? <Notice title={PLACES.failed} actions={[{ label: COMMON.tryAgain, onPress: () => void db.open() }]} /> : <Loading />}
          </InSpace>
        )
      )}
      panels={{
        newPlace: { label: PLACES.add, dim: true, render: () => <NewPlacePanel onStart={start} onClose={() => void nav.back()} /> },
        ...settingsPanels({ nav, onMenu: setChoice, dim: true }),
      }}
      menu={<Menu anchor={choice?.anchor ?? null} items={choice?.items ?? []} onClose={() => setChoice(null)} label={choice?.label} />}
      onBack={beside && !query ? undefined : () => {
        if (query) setQuery('');
        else BackHandler.exitApp(); // the first page is not always the one under this, so don't go back to it
      }}
    />
  );
}

function List({ space, places, query, onQuery, now, onNew, onUpdate, covered }: {
  space: StageSpace; places: ListedPlace[]; query: string; onQuery: (q: string) => void; now: number; onNew: () => void; onUpdate: () => void;
  /** a panel is over it: TalkBack should not wander in here */
  covered: boolean;
}) {
  const insets = useSafeAreaInsets();
  const beside = usePane() === 'list';
  const page = useMemo(() => placePage(places, query, now), [places, query, now]);
  const bottom = Math.max(28, insets.bottom + 8);
  const { lift, open } = useKeyboardLift(bottom, !covered);
  const openPlace = useCallback((id: string) => {
    Keyboard.dismiss();
    // Beside the list a place takes the place of the page that is there, or every tap would add one to go back through
    if (beside) router.dismissTo(links.place(id));
    else router.navigate(links.place(id));
  }, [beside]);
  return (
    <View style={StyleSheet.absoluteFill} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
      <SectionList
        sections={page.sections} keyExtractor={(p) => p.id} stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" overScrollMode="never"
        contentContainerStyle={{ paddingTop: space.top + 4, paddingBottom: bottom + BAR + 28 + (open ? space.height * 0.4 : 0) }}
        ListHeaderComponent={(
          <>
            <Txt t="pageTitle" heading style={styles.title}>{PLACES.title}</Txt>
            <UpdateLine onOpen={onUpdate} />
            {page.current ? <CurrentCard place={page.current} width={space.width - 2 * S.side} onPress={openPlace} /> : null}
            {page.empty ? (
              <View style={styles.empty}>
                <Notice
                  title={page.empty === 'none' ? PLACES.emptyTitle : PLACES.noMatch} text={page.empty === 'none' ? PLACES.emptyText : PLACES.noMatchText}
                />
              </View>
            ) : null}
          </>
        )}
        ListFooterComponent={places.some((p) => !p.problem && p.rooms.some((r) => foundNothing(r.status.tone)))
          ? <Txt t="note" color={K.text2} style={styles.note}>{STATUS.nothingNote}</Txt> : undefined}
        renderSectionHeader={({ section }) => (section.title
          ? <Txt t="section" heading style={styles.month}>{section.title}</Txt>
          : <View style={styles.noMonth} />)}
        renderItem={({ item, index, section }) => (
          <PlaceRow place={item} when={placeDates(item, now)} first={index === 0} last={index === section.data.length - 1} onPress={openPlace} />
        )}
      />
      <Fade height={space.top + 10} />
      <Animated.View pointerEvents="box-none" style={[styles.bottom, { height: bottom + BAR + 40, transform: [{ translateY: lift.value }] }]}>
        <Fade height={bottom + BAR + 40} up />
        <View style={[styles.bar, { bottom }]}>
          <Field
            label={PLACES.search} placeholder={PLACES.search} icon="search" value={query} onChange={onQuery} returnKeyType="search"
            onSubmitEditing={() => Keyboard.dismiss()} style={styles.search}
          />
          <Press label={PLACES.add} style={styles.add} onPress={() => { Keyboard.dismiss(); onNew(); }}>
            <Icon name="plus" size={24} stroke={2.4} color={K.onGreen} />
          </Press>
        </View>
      </Animated.View>
    </View>
  );
}

/** The page's own colour, thinner towards the list, so what scrolls under a bar stays readable. */
function Fade({ height, up }: { height: number; up?: boolean }) {
  const id = up ? 'fadeUp' : 'fadeDown';
  return (
    <View pointerEvents="none" style={[styles.fade, up ? { bottom: 0 } : { top: 0 }, { height }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1="0" x2="0" y1={up ? '1' : '0'} y2={up ? '0' : '1'}>
            <Stop offset="0" stopColor={K.night} stopOpacity={1} />
            <Stop offset="0.6" stopColor={K.night} stopOpacity={0.9} />
            <Stop offset="1" stopColor={K.night} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** What is said about a place under its name. */
const wordsOf = (p: ListedPlace) => ({
  name: p.name || PLACES.unnamed,
  line: p.rooms.length > 0 || p.unit ? placeLine(p.unit, p.rooms.length) : '',
  status: p.problem === 'damaged' ? PLACES.damaged : p.problem === 'newer' ? PLACES.newer : p.status.words,
  color: p.problem ? K.amberText : TONE[p.status.tone],
});

/** The stay of the last 48 hours. As the rows, it is drawn again only when something about its place changed: the store tells every page of every change. */
const CurrentCard = memo(function CurrentCard({ place, width, onPress }: { place: ListedPlace; width: number; onPress: (id: string) => void }) {
  const w = wordsOf(place);
  const thumbs = place.rooms.filter((r) => r.thumbId).slice(0, 2);
  const size = Math.min(210, Math.round(width / Math.max(1, thumbs.length)) - 4);
  return (
    <Press label={[w.name, w.line, w.status].filter(Boolean).join(', ')} inList small={0.98} onPress={() => onPress(place.id)} style={styles.card}>
      {thumbs.length > 0 ? (
        <View style={styles.pictures}>{thumbs.map((r) => <RoomPicture key={r.id} thumbId={r.thumbId} size={size} style={styles.bare} />)}</View>
      ) : <View style={styles.iconOnly}><RoomPicture thumbId={null} icon={PLACE_ICON[place.type]} size={64} /></View>}
      <View style={styles.cardWords}>
        <Txt t="cardTitle">{w.name}</Txt>
        <View style={styles.cardLine}>
          <Txt t="subtitle" color={K.text2} style={styles.shrink}>{w.line}</Txt>
          <View style={styles.status}>
            <StateBadge state={placeBadge(place)} size={22} />
            <Txt t="pill" color={w.color} style={styles.shrink}>{w.status}</Txt>
          </View>
        </View>
      </View>
    </Press>
  );
});

const PlaceRow = memo(function PlaceRow({ place, when, first, last, onPress }: { place: ListedPlace; when: string; first: boolean; last: boolean; onPress: (id: string) => void }) {
  const w = wordsOf(place);
  const thumbs = place.rooms.filter((r) => r.thumbId).slice(0, 3);
  return (
    <Press
      label={[w.name, w.line, w.status, when].filter(Boolean).join(', ')} inList small={1} onPress={() => onPress(place.id)}
      style={[styles.row, first && styles.first, last && styles.last]}
    >
      {(pressed) => (
        <View style={[styles.rowIn, pressed && styles.lit]}>
          {first ? null : <View style={styles.line} />}
          <View style={styles.stack}>
            {thumbs.length > 0
              ? thumbs.map((r, i) => <RoomPicture key={r.id} thumbId={r.thumbId} size={thumbs.length === 1 ? 64 : 48} style={[styles.stacked, { marginLeft: i > 0 ? -22 : 0, zIndex: 3 - i }]} />)
              : <RoomPicture thumbId={null} icon={PLACE_ICON[place.type]} size={48} />}
          </View>
          <View style={styles.rowWords}>
            <View style={styles.rowTop}>
              <Txt t="step" style={styles.shrink}>{w.name}</Txt>
              {when ? <Txt t="hint" color={K.text2} style={styles.when}>{when}</Txt> : null}
            </View>
            {w.line ? <Txt t="rowText" color={K.text2}>{w.line}</Txt> : null}
            <Txt t="rowText" color={w.color}>{w.status}</Txt>
          </View>
        </View>
      )}
    </Press>
  );
});

const styles = StyleSheet.create({
  title: { paddingHorizontal: 20, paddingBottom: 20 },
  month: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 10 },
  noMonth: { height: 10 },
  note: { paddingHorizontal: 32, paddingTop: 4 },
  empty: { alignItems: 'center', paddingTop: 90 },
  card: { marginHorizontal: S.side, marginBottom: 24, borderRadius: R.card, overflow: 'hidden', backgroundColor: K.night, boxShadow: EDGE.panel },
  pictures: { flexDirection: 'row', justifyContent: 'center', paddingTop: 12 }, // clear of the line round the card
  iconOnly: { paddingTop: 24, paddingHorizontal: 20 },
  bare: { borderRadius: 0, backgroundColor: 'transparent' }, // it stands on the card
  cardWords: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 18 },
  cardLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 6 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  row: { marginHorizontal: S.side, backgroundColor: 'rgba(255,255,255,0.055)', overflow: 'hidden' },
  first: { borderTopLeftRadius: R.list, borderTopRightRadius: R.list },
  last: { borderBottomLeftRadius: R.list, borderBottomRightRadius: R.list, marginBottom: 16 },
  rowIn: { minHeight: 84, flexDirection: 'row', alignItems: 'center', paddingLeft: 10, paddingRight: 16, paddingVertical: 12 },
  lit: { backgroundColor: 'rgba(255,255,255,0.08)' },
  line: { position: 'absolute', left: 116, right: 0, top: 0, height: StyleSheet.hairlineWidth, backgroundColor: K.hairline },
  stack: { width: 106, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  stacked: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' },
  rowWords: { flex: 1, minWidth: 0 },
  rowTop: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 10 },
  when: { paddingTop: 3 },
  fade: { position: 'absolute', left: 0, right: 0 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  bar: { position: 'absolute', left: S.side, right: S.side, flexDirection: 'row', alignItems: 'center', gap: 10 },
  search: { flex: 1, minHeight: BAR, borderRadius: BAR / 2, backgroundColor: '#18211DF7', boxShadow: EDGE.pill },
  add: { width: BAR, height: BAR, borderRadius: BAR / 2, backgroundColor: K.green, alignItems: 'center', justifyContent: 'center' },
});
