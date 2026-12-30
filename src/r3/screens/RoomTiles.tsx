import { memo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Icon, Press, StateBadge, Txt, useTextScale } from '../parts';
import type { StageSpace } from '../shell';
import { K } from '../tokens';
import { RoomPicture } from './common';
import { badgeOf, isUnseen, type RoomGroup, type RoomItem, tileRows } from './lists';

/** 014, 015, 021: the rooms of a place as small pictures, by floor or by room number. */
export function RoomTiles({ groups, space, onOpen }: { groups: RoomGroup<RoomItem>[]; space: StageSpace; onOpen: (roomId: string) => void }) {
  const scale = useTextScale();
  const height = Math.max(0, space.height - space.top - space.bottom - 14);
  const rows = tileRows(groups, { width: space.width, height }, scale);
  return (
    <ScrollView
      style={[styles.all, { top: space.top + 6, height }]} contentContainerStyle={styles.body}
      showsVerticalScrollIndicator={false} overScrollMode="never"
    >
      {rows.map((row) => (
        <View key={row.rooms[0].id} style={styles.group}>
          {row.label ? <Txt t="tileLabel" heading color={K.text2} style={styles.label}>{row.label}</Txt> : null}
          <View style={styles.row}>
            {row.rooms.map((r) => <Tile key={r.id} room={r} size={row.size} unit={groups.length > 1 ? r.unit : ''} onOpen={onOpen} />)}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

const Tile = memo(function Tile({ room, size, unit, onOpen }: { room: RoomItem; size: number; unit: string; onOpen: (roomId: string) => void }) {
  const { status } = room;
  const unseen = isUnseen(status);
  return (
    <Press label={[room.name, unit, status.words].filter(Boolean).join(', ')} inList onPress={() => onOpen(room.id)} style={styles.tile}>
      <View style={[styles.centre, { width: size, height: size }]}>
        {unseen ? (
          <View style={[styles.centre, styles.plus, { width: Math.min(90, size * 0.5), height: Math.min(90, size * 0.5) }]}>
            <Icon name="plus" size={24} color="rgba(255,255,255,0.7)" />
          </View>
        ) : room.thumbId
          ? <RoomPicture thumbId={room.thumbId} size={size} style={styles.bare} />
          : <RoomPicture thumbId={null} size={Math.min(110, size * 0.6)} />}
      </View>
      <View style={styles.name}>
        {unseen ? null : <StateBadge state={badgeOf(status.tone, status.unsure > 0)} />}
        <Txt t="pill" center style={styles.words}>{room.name}</Txt>
      </View>
    </Press>
  );
});

const styles = StyleSheet.create({
  all: { position: 'absolute', left: 0, right: 0 },
  body: { flexGrow: 1, justifyContent: 'center', paddingBottom: 6 },
  group: { paddingBottom: 8 },
  label: { paddingHorizontal: 20, paddingBottom: 4 },
  row: { flexDirection: 'row' },
  tile: { flex: 1, minWidth: 0, alignItems: 'center' },
  centre: { alignItems: 'center', justifyContent: 'center' },
  bare: { borderRadius: 0, backgroundColor: 'transparent' }, // it stands on the page
  plus: { borderRadius: 24, borderWidth: 1.5, borderStyle: 'dashed', borderColor: 'rgba(255,255,255,0.36)' },
  name: { minHeight: 30, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 6 },
  words: { flexShrink: 1 },
});
