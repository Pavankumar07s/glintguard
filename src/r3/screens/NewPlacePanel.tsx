import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { NEW_PLACE, PLACES } from '../data/copy';
import type { PlaceType, RoomKind } from '../data/types';
import { NAME_MAX } from '../data';
import { Chip, Chips, Field, Icon, type IconName, MainButton, PanelHeader, Press, Txt, useTextScale } from '../parts';
import { K, R } from '../tokens';
import { firstTicks, unitName } from './lists';

const TYPES: { type: PlaceType; icon: IconName }[] = [
  { type: 'hotel', icon: 'hotel' }, { type: 'house', icon: 'house' }, { type: 'shop', icon: 'shop' }, { type: 'other', icon: 'pin' },
];
export const PLACE_ICON = Object.fromEntries(TYPES.map((t) => [t.type, t.icon])) as Record<PlaceType, IconName>;

export type NewPlace = { type: PlaceType; name: string; unit: string; rooms: { name: string; kind: RoomKind }[] };

/** 013. The kind of place decides which rooms can be ticked. Start opens the camera for the first one. */
export function NewPlacePanel({ onStart, onClose }: { onStart: (p: NewPlace) => void; onClose: () => void }) {
  const [type, setType] = useState<PlaceType>('hotel');
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const [ticks, setTicks] = useState(() => firstTicks('hotel'));
  const large = useTextScale() > 1.25; // four words side by side no longer fit
  const choices: readonly { name: string; kind: RoomKind }[] = NEW_PLACE.choices[type];
  const rooms = choices.filter((_, i) => ticks[i]);
  return (
    <>
      <PanelHeader title={PLACES.add} sub={NEW_PLACE.title} onClose={onClose} />
      <View style={styles.body}>
        <View accessibilityRole="radiogroup" aria-label={NEW_PLACE.kind} style={styles.types}>
          {TYPES.map((t) => {
            const on = t.type === type;
            const ink = on ? '#0B120F' : K.text;
            return (
              <Press
                key={t.type} label={NEW_PLACE.kinds[t.type]} role="radio" state={{ checked: on }} sound="detent"
                style={[styles.type, { flexBasis: large ? '40%' : 0, backgroundColor: on ? '#FFFFFF' : K.tile }]}
                onPress={() => {
                  if (on) return;
                  setType(t.type);
                  setTicks(firstTicks(t.type));
                }}
              >
                <Icon name={t.icon} color={ink} />
                <Txt t="tileLabel" color={ink} center>{NEW_PLACE.kinds[t.type]}</Txt>
              </Press>
            );
          })}
        </View>
        <Field
          label={NEW_PLACE.name} placeholder={NEW_PLACE.nameHint[type]} value={name} onChange={setName} max={NAME_MAX} autoCapitalize="words" returnKeyType="done"
        />
        {type === 'hotel' ? (
          <Field label={NEW_PLACE.unit} placeholder={NEW_PLACE.unit} value={unit} onChange={setUnit} max={NAME_MAX} returnKeyType="done" />
        ) : null}
        <Txt t="rowText" color={K.text2} style={styles.label}>{NEW_PLACE.rooms}</Txt>
        <Chips>
          {choices.map((c, i) => (
            <Chip key={c.name} label={c.name} on={!!ticks[i]} onPress={() => setTicks(ticks.map((x, k) => (k === i ? !x : x)))} />
          ))}
        </Chips>
        <MainButton
          label={NEW_PLACE.start} disabled={rooms.length === 0} style={styles.start}
          onPress={() => onStart({ type, name, unit: type === 'hotel' ? unitName(unit) : '', rooms })}
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 16, gap: 14 },
  types: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  type: { flexGrow: 1, minWidth: 0, minHeight: 68, borderRadius: R.tile, alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 2, paddingVertical: 8 },
  label: { paddingHorizontal: 8, marginBottom: -6 },
  start: { marginTop: -2 },
});
