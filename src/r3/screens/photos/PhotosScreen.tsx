import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, FlatList, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint from '@glint';

import { COMMON, PLACES, REPORT } from '../../data/copy';
import { PHOTOS } from '../../data/copySettings';
import { db, usePlace } from '../../data';
import type { PlaceRecord } from '../../data/types';
import { fx } from '../../fx';
import { ActionTiles, type Anchor, Glass, MessageHost, Panel, PanelHeader, Press, RoundButton, StateBadge, Txt, useAnchor } from '../../parts';
import { sayFailed } from '../../panels/settings';
import { useBack } from '../../shell';
import { K, S } from '../../tokens';
import { Notice, offerUndo, PlaceProblem, useSaveError } from '../common';
import { links, up } from '../links';
import { filterPhotos, GRID_GAP, type GridRow, gridRows, nextTo, type PhotoFilter, type PhotoItem, photoItems, photoWords } from './list';
import { SmallPhoto, Viewer } from './Viewer';

const FILTERS: readonly PhotoFilter[] = ['all', 'look', 'fine'];
const FILTER_BAR = 48;

const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/** /r3/photos/[placeId]: 096 and 097. The photos of one place. */
export function PhotosScreen() {
  const { placeId } = useLocalSearchParams<{ placeId: string }>();
  const { state, rec } = usePlace(placeId);
  useBack('photos', true, leave);
  if (rec) return <Photos key={placeId} rec={rec} />;
  return (
    <View style={[styles.root, styles.middle]}>
      <PlaceProblem state={state === 'ready' ? 'missing' : state} gone={PLACES.gone} onRetry={() => void db.load(placeId)} onPlaces={up.toPlaces} />
    </View>
  );
}

let sharing = false;
/** Android's share sheet with this one photo. Nothing leaves the phone before the user chooses an app there. */
async function share(item: PhotoItem) {
  if (sharing) return;
  sharing = true;
  try {
    // The name of the file goes with it, so it says nothing about the place
    await Glint.sharePhoto(item.photo.pictureId, 'GlintGuard photo', PHOTOS.share);
  } catch {
    sayFailed(PHOTOS.shareFailed, () => void share(item));
  } finally {
    sharing = false;
  }
}

function Photos({ rec }: { rec: PlaceRecord }) {
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const [width, setWidth] = useState(win.width);
  useSaveError();
  const [filter, setFilter] = useState<PhotoFilter>('all');
  /** `open` false: on its way back into the grid */
  const [view, setView] = useState<{ id: string; open: boolean; from: Anchor | null } | null>(null);
  const all = useMemo(() => photoItems(rec), [rec]);
  const items = useMemo(() => filterPhotos(all, filter), [all, filter]);
  const rows = useMemo(() => gridRows(items.length, width), [items.length, width]);
  const bottom = Math.max(28, insets.bottom + 8);
  const viewing = view !== null && items.some((x) => x.photo.id === view.id) ? view : null;

  // "Who should get it?", as before a report: once for each visit, before the first photo goes
  const [asked, setAsked] = useState(false);
  const [asking, setAsking] = useState<PhotoItem | null>(null);
  const notNow = () => setAsking(null);
  useBack('photo', asking !== null, notNow); // over the photo, which is one too: the newest closes first
  useEffect(() => {
    if (asking) AccessibilityInfo.announceForAccessibility(REPORT.who.title);
  }, [asking]);
  const send = () => {
    if (!asking) return;
    setAsked(true);
    setAsking(null);
    void share(asking);
  };

  const remove = (item: PhotoItem) => {
    const ids = items.map((x) => x.photo.id);
    if (!offerUndo(PHOTOS.name, db.deletePhoto(rec.place.id, item.photo.id))) return;
    const next = nextTo(ids, item.photo.id);
    setView((v) => (v && next ? { id: next, open: v.open, from: null } : null));
  };
  const openIn = (item: PhotoItem) => {
    const { findId, roomId } = item.photo;
    // Down to the room when it is under this page, else in its place
    router.dismissTo(links.room(rec.place.id, roomId, findId ? { find: findId } : {}));
  };

  return (
    <View style={styles.root} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <View style={StyleSheet.absoluteFill} importantForAccessibility={asking ? 'no-hide-descendants' : 'auto'}>
        <View style={StyleSheet.absoluteFill} importantForAccessibility={viewing?.open ? 'no-hide-descendants' : 'auto'}>
          <FlatList
            data={rows} keyExtractor={(r) => `${r.kind}${r.from}`} showsVerticalScrollIndicator={false} overScrollMode="never"
            initialNumToRender={4} windowSize={5} contentContainerStyle={{ paddingBottom: bottom + FILTER_BAR + 24, flexGrow: 1 }}
            ItemSeparatorComponent={Between}
            ListHeaderComponent={(
              <View style={[styles.head, { paddingTop: insets.top + 64 }]}>
                <Txt t="pageTitle" heading>{PHOTOS.title}</Txt>
                <Txt t="subtitle" color={K.text2} style={styles.place}>{rec.place.name}</Txt>
              </View>
            )}
            ListEmptyComponent={(
              <View style={styles.empty}>
                {all.length === 0 ? <Notice title={PHOTOS.none} text={PHOTOS.noneText} /> : <Notice title={filter === 'look' ? PHOTOS.noneLook : PHOTOS.noneFine} />}
              </View>
            )}
            renderItem={({ item: row }) => <Tiles row={row} items={items} width={width} onOpen={(id, from) => { fx('open'); setView({ id, open: true, from }); }} />}
          />
          <View style={[styles.back, { top: insets.top + 12 }]}>
            <RoundButton icon="back" label={COMMON.back} sound="tick" onPress={leave} size={44} />
          </View>
          {all.length > 0 ? <Filter value={filter} onChange={setFilter} bottom={bottom} /> : null}
        </View>
        {viewing ? (
          <Viewer
            items={items} id={viewing.id} open={viewing.open} from={viewing.from}
            onId={(id) => setView((v) => (v ? { ...v, id, from: null } : v))} onClose={() => setView((v) => (v ? { ...v, open: false } : v))} onGone={() => setView(null)}
            onShare={(x) => (asked ? void share(x) : setAsking(x))} onDelete={remove} onOpen={openIn}
          />
        ) : null}
      </View>
      <Panel open={asking !== null} id="who" label={REPORT.who.title} dim onClose={asking ? notNow : undefined}>
        <PanelHeader title={REPORT.who.title} onClose={notNow} />
        <Txt t="detail" color={K.text2} style={styles.who}>{REPORT.who.text}</Txt>
        <ActionTiles
          style={styles.tiles}
          items={[{ key: 'share', label: PHOTOS.share, icon: 'share', onPress: send }, { key: 'not', label: REPORT.who.notNow, icon: 'close', onPress: notNow }]}
        />
      </Panel>
      <MessageHost />
    </View>
  );
}

const Between = () => <View style={{ height: GRID_GAP }} />;

function Tiles({ row, items, width, onOpen }: { row: GridRow; items: readonly PhotoItem[]; width: number; onOpen: (id: string, from: Anchor) => void }) {
  const tiles = items.slice(row.from, row.from + row.count);
  const each = (width - GRID_GAP * (row.across - 1)) / row.across;
  if (row.kind === 'lead') {
    const [first, ...rest] = tiles;
    return (
      <View style={styles.row}>
        <Tile item={first} width={2 * each + GRID_GAP} height={row.height} onOpen={onOpen} />
        <View style={styles.column}>
          {rest.map((x) => <Tile key={x.photo.id} item={x} width={each} height={(row.height - GRID_GAP) / 2} onOpen={onOpen} />)}
        </View>
      </View>
    );
  }
  return <View style={styles.row}>{tiles.map((x) => <Tile key={x.photo.id} item={x} width={each} height={row.height} onOpen={onOpen} />)}</View>;
}

function Tile({ item, width, height, onOpen }: { item: PhotoItem; width: number; height: number; onOpen: (id: string, from: Anchor) => void }) {
  const [ref, measure] = useAnchor();
  return (
    <Press ref={ref} label={`${item.name}. ${photoWords(item)}`} inList small={0.97} sound={null} onPress={() => measure((from) => onOpen(item.photo.id, from))}>
      <SmallPhoto pictureId={item.photo.pictureId} style={{ width, height }} />
      {item.state && item.state !== 'fine' ? <View style={styles.badge}><StateBadge state={item.state} size={24} /></View> : null}
    </Press>
  );
}

function Filter({ value, onChange, bottom }: { value: PhotoFilter; onChange: (f: PhotoFilter) => void; bottom: number }) {
  return (
    <View pointerEvents="box-none" style={[styles.filterPlace, { bottom }]}>
      <Glass look="card" radius={FILTER_BAR / 2} style={styles.filter} accessibilityRole="radiogroup" accessibilityLabel={PHOTOS.filter}>
        {FILTERS.map((f) => {
          const on = f === value;
          return (
            <Press key={f} label={PHOTOS.filters[f]} role="radio" state={{ checked: on }} sound="detent" onPress={() => onChange(f)} style={styles.choice}>
              <View style={[styles.choiceIn, on && styles.choiceOn]}><Txt t="pill" center color={on ? '#0B120F' : K.text}>{PHOTOS.filters[f]}</Txt></View>
            </Press>
          );
        })}
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.night },
  middle: { alignItems: 'center', justifyContent: 'center' },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 16, paddingHorizontal: 20, paddingBottom: 10 },
  place: { flexShrink: 1 },
  who: { paddingHorizontal: 24, lineHeight: 20 },
  tiles: { paddingHorizontal: S.side, paddingTop: 16 },
  back: { position: 'absolute', left: 16 },
  row: { flexDirection: 'row', gap: GRID_GAP },
  column: { gap: GRID_GAP },
  badge: { position: 'absolute', left: 10, bottom: 10 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: 60 },
  filterPlace: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  filter: { flexDirection: 'row', paddingHorizontal: 3 },
  choice: { minHeight: FILTER_BAR, minWidth: 88, flexShrink: 1, justifyContent: 'center', paddingVertical: 3 },
  choiceIn: { flex: 1, minHeight: FILTER_BAR - 6, borderRadius: FILTER_BAR / 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  choiceOn: { backgroundColor: '#FFFFFF' },
});
