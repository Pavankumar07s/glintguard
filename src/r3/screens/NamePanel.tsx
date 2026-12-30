import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { COMMON, NEW_PLACE, PLACE, ROOM_NAMES } from '../data/copy';
import type { RoomKind } from '../data/types';
import { NAME_MAX } from '../data';
import { fx } from '../fx';
import { Chip, Chips, Field, MainButton, PanelHeader, Txt } from '../parts';
import { K } from '../tokens';
import { freeName, kindOfName, unitName } from './lists';

/** The names a room usually has. */
export const USUAL_ROOMS: readonly RoomKind[] = ['bedroom', 'bathroom', 'living', 'kitchen'];

/** 019. One name, with suggestions. An empty name keeps the old one. */
export function NamePanel({ title, value, ideas = [], hint = NEW_PLACE.name, unit, onSave, onBack }: {
  title: string; value: string; ideas?: readonly string[]; hint?: string;
  /** a second field for the room number */
  unit?: string;
  onSave: (name: string, unit: string) => void; onBack: () => void;
}) {
  const [name, setName] = useState(value);
  const [number, setNumber] = useState(unit ?? '');
  const save = () => onSave(name, unitName(number));
  return (
    <>
      <PanelHeader title={title} onBack={onBack} />
      <View style={styles.body}>
        <Field label={hint} placeholder={hint} value={name} onChange={setName} max={NAME_MAX} autoCapitalize="sentences" returnKeyType="done" onSubmitEditing={save} />
        {ideas.length > 0 ? (
          <Chips>{ideas.map((x) => <Chip key={x} label={x} on={name === x} onPress={() => setName(x)} />)}</Chips>
        ) : null}
        {unit === undefined ? null : (
          <Field label={NEW_PLACE.unit} placeholder={NEW_PLACE.unit} value={number} onChange={setNumber} max={NAME_MAX} returnKeyType="done" onSubmitEditing={save} />
        )}
        <MainButton label={COMMON.save} onPress={save} style={styles.save} />
      </View>
    </>
  );
}

/** Rename a room; in a house also its floor. */
export function RenameRoomPanel({ name, floor, floors, onSave, onBack }: {
  name: string; floor: string;
  /** offer floors: a house, or a room that has one */
  floors: boolean;
  onSave: (name: string, floor: string, kind: RoomKind | null) => void; onBack: () => void;
}) {
  const [text, setText] = useState(name);
  const [level, setLevel] = useState(floor);
  const save = () => onSave(text, level, kindOfName(text));
  return (
    <>
      <PanelHeader title={PLACE.renameRoom} onBack={onBack} />
      <View style={styles.body}>
        <Field label={PLACE.renameField} placeholder={PLACE.renameField} value={text} onChange={setText} max={NAME_MAX} autoCapitalize="sentences" returnKeyType="done" onSubmitEditing={save} />
        <Chips>
          {USUAL_ROOMS.map((k) => <Chip key={k} label={ROOM_NAMES[k]} on={text === ROOM_NAMES[k]} onPress={() => setText(ROOM_NAMES[k])} />)}
        </Chips>
        {floors ? <Floors value={level} onChange={setLevel} /> : null}
        <MainButton label={COMMON.save} onPress={save} style={styles.save} />
      </View>
    </>
  );
}

const ALL_KINDS: readonly RoomKind[] = [...USUAL_ROOMS, 'changing', 'other'];

/** "Add a room": what kind it is decides which spots to stand at; the name can be left as it is. */
export function AddRoomPanel({ taken, floors, onSave, onBack }: {
  /** names of the rooms that are there */
  taken: readonly string[]; floors: boolean;
  onSave: (r: { name: string; kind: RoomKind; floor: string }) => void; onBack: () => void;
}) {
  const [kind, setKind] = useState<RoomKind>(() => ALL_KINDS.find((k) => !taken.some((t) => kindOfName(t) === k)) ?? 'other');
  const [text, setText] = useState('');
  const [level, setLevel] = useState('');
  const usual = freeName(kind, taken);
  const save = () => onSave({ name: text.trim() || usual, kind, floor: level });
  return (
    <>
      <PanelHeader title={PLACE.addRoomRow} onBack={onBack} />
      <View style={styles.body}>
        <Txt t="rowText" color={K.text2} style={styles.label}>{PLACE.kindOfRoom}</Txt>
        <Chips>
          {ALL_KINDS.map((k) => <Chip key={k} label={ROOM_NAMES[k]} on={k === kind} onPress={() => setKind(k)} />)}
        </Chips>
        <Field label={PLACE.renameField} placeholder={usual} value={text} onChange={setText} max={NAME_MAX} autoCapitalize="sentences" returnKeyType="done" onSubmitEditing={save} />
        {floors ? <Floors value={level} onChange={setLevel} /> : null}
        <MainButton label={PLACE.addRoom} onPress={save} style={styles.save} />
      </View>
    </>
  );
}

/** Tapping the chosen one again takes it away. */
function Floors({ value, onChange }: { value: string; onChange: (floor: string) => void }) {
  const all = PLACE.floors.includes(value) || !value ? PLACE.floors : [value, ...PLACE.floors];
  return (
    <>
      <Txt t="rowText" color={K.text2} style={styles.label}>{PLACE.floor}</Txt>
      <Chips>{all.map((x) => <Chip key={x} label={x} on={x === value} onPress={() => onChange(x === value ? '' : x)} />)}</Chips>
    </>
  );
}

/** After a change that was kept. */
export const saved = () => fx('done');

const styles = StyleSheet.create({
  body: { paddingHorizontal: 16, gap: 12 },
  label: { paddingHorizontal: 8, marginBottom: -6 },
  save: { marginTop: 12 },
});
