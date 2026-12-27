import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { COMMON, RESULT, ROOM, SCAN, STATUS } from '../data/copy';
import { findWords, type RoomView, shownAs } from '../data';
import { findView } from '../data/records';
import type { PlaceRecord } from '../data/types';
import { fx } from '../fx';
import { type Action, ActionTiles, type Anchor, FactStrip, Group, PanelHeader, Row, ScanButton, STATES, Thumb, ValueRow } from '../parts';
import { openFind } from '../panels/find';
import { K } from '../tokens';
import { PhotoThumb, TONE } from './common';
import { type Result, spotTurned, spotWords } from './lists';

/** 016, 052 to 054: the room's name, how it stands, and what was found. No distances: we can't measure them. */
export function RoomPanel({ rec, view, onMenu, onScan }: {
  rec: PlaceRecord; view: RoomView;
  /** left out: nothing can be changed */
  onMenu?: (from: Anchor) => void;
  /** left out: an earlier stay, which is over */
  onScan?: () => void;
}) {
  const { room, status, finds, faint, openScan } = view;
  const [all, setAll] = useState(false);
  const shown = all ? [...finds, ...faint] : finds;
  return (
    <>
      <PanelHeader
        title={room.name} sub={status.words} subColor={TONE[status.tone]} onTitle={onMenu} titleSpoken={`${ROOM.options(room.name)}. ${status.words}`}
        right={onScan ? <ScanButton label={openScan ? SCAN.carryOn : COMMON.scan} onPress={onScan} /> : undefined}
      />
      {shown.map((f, i) => {
        const v = findView(rec, f.id);
        const photo = v?.torchOn ?? v?.photos[0] ?? null;
        return (
          <Row
            key={f.id} first={i === 0} title={f.label} sub={findWords(f)} subColor={STATES[shownAs(f)].textColor}
            thumb={<PhotoThumb pictureId={photo?.pictureId ?? null} />} onPress={() => openFind(rec.place.id, f.id)}
          />
        );
      })}
      {faint.length > 0 ? (
        <Row
          first={shown.length === 0} title={all ? ROOM.faintLess : ROOM.faint(faint.length)} sub={all ? undefined : ROOM.faintWhy}
          thumb={<Thumb icon={all ? 'close' : 'eye-sensitivity'} />} onPress={() => setAll(!all)}
        />
      ) : null}
    </>
  );
}

/** 050 and 051: what the scan that just ended gives, and where it is kept. */
export function ResultPanel({ view, result, next, onClose, onRoom, onPlace, onSpots, onSee, onCarryOn, onNext, onDone }: {
  view: RoomView; result: Result;
  /** there is another room to scan */
  next: boolean;
  onClose: () => void; onRoom: (from: Anchor) => void; onPlace: (from: Anchor) => void; onSpots: () => void;
  onSee: () => void; onCarryOn: () => void; onNext: () => void; onDone: () => void;
}) {
  const done = result.spots.filter((v) => v.state === 'done').length;
  const goOn = result.unfinished;
  const items: Action[] = [
    ...(result.first ? [{ key: 'see', label: RESULT.see, icon: 'eye-sensitivity' as const, onPress: onSee }] : []),
    ...(goOn ? [{ key: 'on', label: view.openScan ? SCAN.carryOn : ROOM.scanAgain, icon: 'scan' as const, onPress: onCarryOn }] : []),
    ...(next && !goOn ? [{ key: 'next', label: result.first ? RESULT.next : RESULT.scanNext, icon: 'scan' as const, onPress: onNext }] : []),
    { key: 'done', label: RESULT.done, icon: 'check' as const, sound: null, onPress: () => { fx('done'); onDone(); } },
  ];
  return (
    <>
      <PanelHeader title={result.title} sub={result.sub} subColor={TONE[result.tone]} onClose={onClose} />
      <View style={styles.body}>
        <FactStrip facts={result.facts} />
        <Group>
          <ValueRow title={RESULT.room} value={view.room.name} opens="menu" onPress={onRoom} />
          <ValueRow title={RESULT.savedIn} value={view.place.name} opens="menu" onPress={onPlace} />
          {result.spots.length > 0 ? (
            <ValueRow title={RESULT.stoodAt} value={STATUS.spots(done, result.spots.length)} opens="page" onPress={onSpots} />
          ) : null}
        </Group>
        <ActionTiles items={items} />
      </View>
    </>
  );
}

/** Where they stood, and how far round they turned there. */
export function SpotsPanel({ result, onBack }: { result: Result; onBack: () => void }) {
  const done = result.spots.filter((v) => v.state === 'done').length;
  return (
    <>
      <PanelHeader title={RESULT.stoodAt} sub={STATUS.spots(done, result.spots.length)} onBack={onBack} />
      {result.spots.map((v, i) => (
        <Row
          key={v.key} first={i === 0} title={v.name} sub={spotWords(v)} subColor={v.weak ? K.amberText : v.state === 'done' ? K.mint : K.text2} value={spotTurned(v)}
          thumb={<Thumb icon={v.state === 'done' ? 'check' : 'close'} />}
          spoken={[v.name, spotWords(v), ...(v.turned > 0 ? [`${RESULT.turnedPast}: ${spotTurned(v)}`] : [])].join('. ')}
        />
      ))}
    </>
  );
}


const styles = StyleSheet.create({ body: { paddingHorizontal: 16, gap: 20, paddingTop: 2 } });
