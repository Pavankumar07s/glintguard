import { router } from 'expo-router';
import { Dimensions, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';

import type { RoomSpot } from '@glint';
import { roomTemplate } from '@/lib/explain';
import { store, useStore } from '@/lib/store';
import { AiCard } from '@/ui/AiCard';
import { Icon } from '@/ui/Icon';
import { Divider, IconButton, PrimaryButton, SectionHead, TextButton, TopBar, Txt } from '@/ui/controls';
import { C, F, T } from '@/ui/theme';

/** Plain-language direction of a spot relative to where the sweep started. */
export function describeDirection(s: { relBearing: number; elevation: number }) {
  const b = Math.round(s.relBearing);
  const side = Math.abs(b) <= 8 ? 'Straight ahead' : Math.abs(b) >= 172 ? 'Behind you' : `${Math.abs(b)}° ${b > 0 ? 'right' : 'left'}`;
  const e = Math.round(s.elevation);
  const tilt = Math.abs(e) <= 8 ? 'at eye level' : e > 0 ? `${e}° up` : `${-e}° down`;
  return `${side} · ${tilt}`;
}

/** Room map: where in the room each flagged reflection is, seen from where you stood. */
export default function RoomResult() {
  const insets = useSafeAreaInsets();
  const { room } = useStore();
  const W = Dimensions.get('window').width;
  if (!room) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <TopBar left={<IconButton icon="close" label="Close" onPress={() => router.back()} />} />
        <Txt v="body" style={{ padding: 20, color: C.muted }}>No room scan yet.</Txt>
      </View>
    );
  }
  const look = room.spots.filter((s) => s.band === 'look_closer');
  const unsure = room.spots.filter((s) => s.band === 'uncertain');
  const shown = [...look, ...unsure];
  const heading = look.length === 1 ? '1 spot to check in this room' : look.length > 1 ? `${look.length} spots to check in this room` : 'No spots flagged in this room';

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={<IconButton icon="close" label="Close room map" onPress={() => router.back()} />}
        right={<Text style={[T.label, { marginRight: 12 }]}>{room.coveredDeg}° · {room.views} VIEWS</Text>}
      />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <View style={{ alignItems: 'center', marginTop: 8 }}>
          <Radar size={Math.min(W - 40, 340)} spots={shown} coverage={room.coverage} startBearing={room.startBearing} />
        </View>
        <View style={{ paddingHorizontal: 20, marginTop: 16 }}>
          <Txt v="heading">{heading}</Txt>
          <Txt v="caption" style={{ marginTop: 6 }}>
            {room.coveredDeg < 300
              ? `Only ${room.coveredDeg}° of the room was covered. Spots outside the shaded area weren’t checked. `
              : 'Seen from where you stood. Up is the direction you started facing. '}
            Turning in place can’t tell every shiny surface from a lens, so use Find it and scan each spot up close.
          </Txt>
          <AiCard title="SUMMARY" scope={`room|${room.at}`} make={() => roomTemplate(room)} />

          {shown.length ? (
            <>
              <View style={{ height: 16 }} />
              <SectionHead title={look.length ? 'To check' : 'Uncertain'} count={shown.length} />
              <Divider />
              {shown.map((s, i) => (
                <View key={s.id}>
                  <Pressable
                    onPress={() => { store.selectRoomSpot(i); router.push({ pathname: '/spot', params: { source: 'room' } }); }}
                    style={styles.row}
                    accessibilityRole="button"
                  >
                    {s.cropLit ? <Image source={{ uri: s.cropLit }} style={styles.crop} /> : <View style={styles.crop} />}
                    <View style={{ flex: 1, marginLeft: 12 }}>
                      <Text style={T.bodyStrong}>Spot {i + 1} · {s.band === 'look_closer' ? 'Look closer' : 'Uncertain'}</Text>
                      <Text style={[T.mono, { color: s.band === 'look_closer' ? C.focus : C.muted }]}>{describeDirection(s)}</Text>
                      <Text style={T.caption} numberOfLines={1}>{s.reasons[0]}</Text>
                    </View>
                    <Icon name="open" color={C.muted} />
                  </Pressable>
                  {<TextButton
                    label="Find it"
                    icon="focus"
                    tone="focus"
                    onPress={() => { store.selectRoomSpot(i); router.push('/find'); }}
                    style={{ marginLeft: 64, marginTop: -8 }}
                  />}
                  <Divider />
                </View>
              ))}
            </>
          ) : (
            <Txt v="caption" style={{ marginTop: 12 }}>Glass, mirrors and screens can still hide a lens that faces away. Scan suspicious objects up close too.</Txt>
          )}

          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 24 }}>
            <TextButton label="Scan again" icon="rescan" onPress={() => router.back()} style={{ marginLeft: -12 }} />
            <PrimaryButton label="Room report" onPress={() => router.push('/report')} style={{ flex: 1, marginLeft: 8 }} />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

/** Top-down map: you in the middle, start direction up, covered sectors shaded, spots at their bearing. */
function Radar({ size, spots, coverage, startBearing }: { size: number; spots: RoomSpot[]; coverage: boolean[]; startBearing: number }) {
  const c = size / 2, R = c - 22;
  const pt = (rel: number, rad: number) => {
    const a = ((rel - 90) * Math.PI) / 180;
    return [c + rad * Math.cos(a), c + rad * Math.sin(a)];
  };
  // coverage bins are relative to the start direction (10° each)
  const sectors = coverage.map((on, i) => {
    if (!on) return null;
    const r0 = i * 10, r1 = r0 + 10;
    const [x0, y0] = pt(r0, R), [x1, y1] = pt(r1, R);
    return <Path key={i} d={`M ${c} ${c} L ${x0} ${y0} A ${R} ${R} 0 0 1 ${x1} ${y1} Z`} fill="rgba(69,107,238,0.14)" />;
  });
  return (
    <Svg width={size} height={size} accessibilityLabel={`Room map with ${spots.length} spots`}>
      {sectors}
      {[1, 0.66, 0.33].map((k) => <Circle key={k} cx={c} cy={c} r={R * k} stroke={C.rule} strokeWidth={1} fill="none" />)}
      {Array.from({ length: 12 }).map((_, i) => {
        const [x0, y0] = pt(i * 30, R - 6), [x1, y1] = pt(i * 30, R);
        return <Line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke={C.muted} strokeWidth={1} />;
      })}
      <SvgText x={c} y={14} fill={C.muted} fontSize={11} fontFamily={F.monoMedium} textAnchor="middle">START</SvgText>
      <SvgText x={size - 6} y={c + 4} fill={C.muted} fontSize={11} fontFamily={F.monoMedium} textAnchor="end">90°</SvgText>
      <SvgText x={6} y={c + 4} fill={C.muted} fontSize={11} fontFamily={F.monoMedium}>270°</SvgText>
      <SvgText x={c} y={size - 4} fill={C.muted} fontSize={11} fontFamily={F.monoMedium} textAnchor="middle">180°</SvgText>
      {/* you */}
      <Circle cx={c} cy={c} r={6} fill={C.ink} />
      <Path d={`M ${c} ${c - 16} L ${c - 5} ${c - 7} L ${c + 5} ${c - 7} Z`} fill={C.brand} />
      {spots.map((s, i) => {
        // spots higher up sit nearer the centre (ceiling), lower ones nearer the edge (floor)
        const rad = R * (0.62 - (Math.max(-60, Math.min(60, s.elevation)) / 60) * 0.28); // 0.34R (up) .. 0.90R (down)
        const [x, y] = pt(s.relBearing, rad);
        const look = s.band === 'look_closer';
        return (
          <G key={s.id}>
            <Line x1={c} y1={c} x2={x} y2={y} stroke={look ? C.focus : C.rule} strokeWidth={1} strokeDasharray="3 4" />
            <Circle cx={x} cy={y} r={13} stroke={look ? C.ink : C.muted} strokeWidth={look ? 2 : 1.5} fill={C.base} />
            {look ? <Circle cx={x} cy={y} r={2.5} fill={C.ink} /> : null}
            <SvgText x={x + 17} y={y + 4} fill={look ? C.ink : C.muted} fontSize={12} fontFamily={F.monoMedium}>{i + 1}</SvgText>
          </G>
        );
      })}
    </Svg>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  row: { minHeight: 72, paddingVertical: 10, flexDirection: 'row', alignItems: 'center' },
  crop: { width: 52, height: 52, borderRadius: 8, backgroundColor: C.raised },
});
