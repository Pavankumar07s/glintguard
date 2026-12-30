import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { COMMON, GAP, HAND, HISTORY, RESULT, ROOM, SCAN, STATUS } from '../data/copy';
import { findWords, historyWhen, type RoomView, shownAs } from '../data';
import { type Gap } from '../data/gaps';
import { findView } from '../data/records';
import type { Find, PlaceRecord } from '../data/types';
import { foundNothing } from '../data/verdict';
import { fx } from '../fx';
import { type Action, ActionTiles, type Anchor, FactStrip, Group, PanelHeader, PanelLow, Row, ScanButton, STATES, Thumb, ValueRow } from '../parts';
import { openFind } from '../panels/find';
import { K } from '../tokens';
import { PhotoThumb, TONE } from './common';
import { dayWords } from './HistoryPanels';
import { faintRows, type FaintView, type Result, spotTurned, spotWords } from './lists';
import { ReplayBar, type ReplayControl } from './Replay';

/** 016, 052 to 054: the room's name, how it stands, and what was found. No distances: we can't measure them. */
export function RoomPanel({ rec, view, now, replay, gaps, onGap, onHistory, onMenu, onScan, onHand }: {
  rec: PlaceRecord; view: RoomView; now: number;
  /** null: this scan can't be replayed, so there is no bar */
  replay: ReplayControl | null;
  gaps: readonly Gap[]; onGap: (gap: Gap) => void; onHistory: () => void;
  /** left out: nothing can be changed */
  onMenu?: (from: Anchor) => void;
  /** left out: an earlier stay, which is over */
  onScan?: () => void;
  /** "Check by hand", which comes next when a scan found nothing. Left out: the same */
  onHand?: () => void;
}) {
  const { room, status, finds, faint, openScan, scans } = view;
  const [showFaint, setShowFaint] = useState<FaintView>('none');
  const { shown, more, less } = faintRows(faint, showFaint);
  // What needs a look first, then what was not seen, then what looks fine (052)
  const open = finds.filter((f) => shownAs(f) !== 'fine');
  const rows: (Find | Gap)[] = [...open, ...gaps, ...finds.filter((f) => shownAs(f) === 'fine'), ...shown];
  const before = scans[1];
  const nothing = foundNothing(status.tone);
  return (
    <>
      <PanelLow>
        <PanelHeader
          title={room.name} sub={status.words} subColor={TONE[status.tone]} onTitle={onMenu} titleSpoken={`${ROOM.options(room.name)}. ${status.words}`}
          right={onScan ? <ScanButton label={openScan ? SCAN.carryOn : COMMON.scan} onPress={onScan} /> : undefined}
        />
      </PanelLow>
      {replay ? <ReplayBar control={replay} /> : null}
      {nothing ? <NothingRow onHand={onHand} /> : null}
      {rows.map((f, i) => {
        if ('spot' in f) {
          return <Row key={f.id} first={i === 0 && !nothing} title={f.name} sub={GAP.notSeen} subColor={K.mint} thumb={<Thumb add="green" />} onPress={() => onGap(f)} />;
        }
        const v = findView(rec, f.id);
        const photo = v?.torchOn ?? v?.photos[0] ?? null;
        return (
          <Row
            key={f.id} first={i === 0 && !nothing} title={f.label} sub={findWords(f)} subColor={STATES[shownAs(f)].textColor}
            thumb={<PhotoThumb pictureId={photo?.pictureId ?? null} />} onPress={() => openFind(rec.place.id, f.id)}
          />
        );
      })}
      {more ? (
        <Row first={rows.length === 0 && !nothing} title={more.title} sub={more.sub} thumb={<Thumb icon="eye-sensitivity" />} onPress={() => setShowFaint(more.to)} />
      ) : null}
      {less ? <Row title={ROOM.faintLess} thumb={<Thumb icon="close" />} onPress={() => setShowFaint('none')} /> : null}
      {before ? (
        <Row
          first={rows.length === 0 && faint.length === 0 && !nothing} title={ROOM.earlier} sub={HISTORY.more(scans.length - 1, dayWords(historyWhen(before.startedAt, before.zone, now)))}
          thumb={<Thumb icon="clock" />} onPress={onHistory}
        />
      ) : null}
    </>
  );
}

/** Beside "Nothing found" in a room or a place: what that does not mean, and what to do next. */
export function NothingRow({ onHand }: { onHand?: () => void }) {
  return <Row first title={HAND.title} sub={STATUS.nothingNote} thumb={<Thumb icon="search" />} onPress={onHand} />;
}

/** "2 spots". Places the scan itself asked for don't count as missing: only those of a fixed list do. */
function stoodAt({ spots }: Result): string {
  const done = spots.filter((v) => v.state === 'done').length;
  return STATUS.spots(done, spots.length === 1 || spots.some((v) => v.asked) ? done : spots.length);
}

/** 050 and 051: what the scan that just ended gives, and where it is kept. `low`: the tiles come first, for a panel that opens low. */
export function ResultPanel({ view, result, next, low = false, onClose, onRoom, onPlace, onSpots, onSee, onHand, onCarryOn, onNext, onDone }: {
  view: RoomView; result: Result;
  /** there is another room to scan */
  next: boolean;
  low?: boolean;
  onClose: () => void; onRoom: (from: Anchor) => void; onPlace: (from: Anchor) => void; onSpots: () => void;
  onSee: () => void; onHand: () => void; onCarryOn: () => void; onNext: () => void; onDone: () => void;
}) {
  const goOn = result.unfinished;
  const items: Action[] = [
    ...(result.first ? [{ key: 'see', label: RESULT.see, icon: 'eye-sensitivity' as const, onPress: onSee }] : []),
    ...(foundNothing(result.tone) ? [{ key: 'hand', label: HAND.title, icon: 'search' as const, onPress: onHand }] : []),
    ...(goOn ? [{ key: 'on', label: view.openScan ? SCAN.carryOn : ROOM.scanAgain, icon: 'scan' as const, onPress: onCarryOn }] : []),
    ...(next && !goOn ? [{ key: 'next', label: result.first ? RESULT.next : RESULT.scanNext, icon: 'scan' as const, onPress: onNext }] : []),
    { key: 'done', label: RESULT.done, icon: 'check' as const, sound: null, onPress: () => { fx('done'); onDone(); } },
  ];
  const title = <PanelHeader title={result.title} sub={result.sub} subColor={TONE[result.tone]} onClose={onClose} />;
  const tiles = <ActionTiles items={items} />;
  return (
    <>
      {low ? (
        <PanelLow padBottom={14}>
          {title}
          <View style={styles.body}>{tiles}</View>
        </PanelLow>
      ) : title}
      <View style={styles.body}>
        <FactStrip facts={result.facts} />
        <Group>
          <ValueRow title={RESULT.room} value={view.room.name} opens="menu" onPress={onRoom} />
          <ValueRow title={RESULT.savedIn} value={view.place.name} opens="menu" onPress={onPlace} />
          {result.spots.length > 0 ? (
            <ValueRow title={RESULT.stoodAt} value={stoodAt(result)} opens="page" onPress={onSpots} />
          ) : null}
        </Group>
        {low ? null : tiles}
      </View>
    </>
  );
}

/** Where they stood, and how far round they turned there. */
export function SpotsPanel({ result, onBack }: { result: Result; onBack: () => void }) {
  return (
    <>
      <PanelHeader title={RESULT.stoodAt} sub={stoodAt(result)} onBack={onBack} />
      {result.spots.map((v, i) => (
        <Row
          key={v.key} first={i === 0} title={v.name} sub={spotWords(v)} subColor={v.weak ? K.amberText : K.text2} value={spotTurned(v)}
          thumb={<Thumb icon={v.state === 'done' ? 'check' : 'close'} />}
          spoken={[v.name, spotWords(v), ...(v.turned > 0 ? [`${RESULT.turnedPast}: ${spotTurned(v)}`] : [])].join('. ')}
        />
      ))}
    </>
  );
}


const styles = StyleSheet.create({ body: { paddingHorizontal: 16, gap: 20, paddingTop: 2 } });
