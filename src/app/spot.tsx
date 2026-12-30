import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Image, PanResponder, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint from '@glint';
import { spotTemplate } from '@/lib/explain';
import type { SpotLike } from '@/lib/explain/types';
import { store, useStore } from '@/lib/store';
import { useSettings } from '@/lib/settings';
import { AiCard } from '@/ui/AiCard';
import { Icon } from '@/ui/Icon';
import { IconButton, PrimaryButton, Tabs, Tag, TextButton, TopBar, Txt } from '@/ui/controls';
import { C, T } from '@/ui/theme';

/** 08 Evidence: the same spot with the torch on and off, side by side, and why it was flagged. */
export default function SpotScreen() {
  const insets = useSafeAreaInsets();
  const { current, selectedSpot, room, roomSpot } = useStore();
  const twoLightOn = useSettings().twoLight;
  const { source } = useLocalSearchParams<{ source?: string }>();
  const fromRoom = source === 'room';
  const [view, setView] = useState('compare');
  const [split, setSplit] = useState(0.5);
  const [saved, setSaved] = useState<string | null>(null);
  const boxW = useRef(393);
  const [W, setW] = useState(393);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => setSplit(clamp(e.nativeEvent.locationX / boxW.current)),
      onPanResponderMove: (e) => setSplit(clamp(e.nativeEvent.locationX / boxW.current)),
    }),
  ).current;

  // object scan spot, or a spot from the room map (same shape where it matters)
  const r = fromRoom
    ? (room ? { scanId: `room_${room.at}`, spots: room.spots.map((x) => ({ ...x, dropped: null as string | null })) } : null)
    : current ? current.result : null;
  if (!r) return null;
  const title = fromRoom ? 'Room' : current?.name ?? '';
  const shown = r.spots.filter((s) => !s.dropped && s.band !== 'ordinary');
  const spot = shown[Math.min(fromRoom ? roomSpot : selectedSpot, shown.length - 1)];
  if (!spot || !spot.cropLit || !spot.cropUnlit) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <TopBar left={<IconButton icon="back" label="Back to result" onPress={() => router.back()} />} />
        <Txt v="body" style={{ padding: 20, color: C.muted }}>No close-up for this spot.</Txt>
      </View>
    );
  }
  const f = spot.features;
  const n = shown.indexOf(spot) + 1;
  const look = spot.band === 'look_closer';

  const save = () => {
    const base = `${r.scanId}_spot${n}`;
    Glint.saveEvidence(`${base}_torch_on.jpg`, spot.cropLit!);
    const p = Glint.saveEvidence(`${base}_torch_off.jpg`, spot.cropUnlit!);
    setSaved(p.replace(/\/[^/]+$/, ''));
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar left={<IconButton icon="back" label="Back to result" onPress={() => router.back()} />} title={`Spot ${n} · ${title}`} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <View
          style={styles.compare}
          onLayout={(e) => { boxW.current = e.nativeEvent.layout.width; setW(e.nativeEvent.layout.width); }}
          {...(view === 'compare' ? pan.panHandlers : {})}
          accessibilityLabel="Comparison, torch on to the left"
          accessibilityRole="adjustable"
        >
          <Image source={{ uri: spot.cropUnlit }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: view === 'compare' ? W * split : view === 'on' ? '100%' : 0, overflow: 'hidden' }}>
            <Image source={{ uri: spot.cropLit }} style={{ width: W, height: '100%' }} resizeMode="cover" />
          </View>
          <View pointerEvents="none" style={styles.ring}><View style={styles.ringDot} /></View>
          {view === 'compare' ? (
            <>
              <View pointerEvents="none" style={[styles.line, { left: W * split - 0.5 }]} />
              <View pointerEvents="none" style={[styles.handle, { left: W * split - 16 }]}>
                <Icon name="drag" size={18} />
              </View>
              <Tag text="TORCH ON" style={{ position: 'absolute', left: 20, top: 12 }} />
              <Tag text="TORCH OFF" style={{ position: 'absolute', right: 20, top: 12 }} />
            </>
          ) : (
            <Tag text={view === 'on' ? 'TORCH ON' : 'TORCH OFF'} style={{ position: 'absolute', left: 20, top: 12 }} />
          )}
        </View>

        <View style={{ paddingHorizontal: 20 }}>
          <Tabs value={view} onChange={setView} gap={20} items={[{ key: 'compare', label: 'Compare' }, { key: 'on', label: 'Torch on' }, { key: 'off', label: 'Torch off' }]} />
          <Txt v="heading" style={{ marginTop: 16 }}>{look ? 'Lights up only with the torch' : 'An uncertain reflection'}</Txt>
          <Txt v="body" style={{ color: C.muted, marginTop: 8 }}>
            {look
              ? 'A lens returns the torch from the same point in every view. Glass, metal and screens can do this too.'
              : 'It brightens with the torch, but not consistently enough to call. Rescan from a new angle, or look at it closely.'}
          </Txt>

          <View style={styles.facts}>
            <Fact k="TORCH GAIN" v={`+${Math.round(f.torchGain)}`} />
            <Fact k="SEEN" v={`${f.viewsSeen} / ${f.viewsTotal} VIEWS`} />
            <Fact k="MOVED" v={`${f.driftPx.toFixed(1)} PX`} />
            <Fact k="SIZE" v={`${Math.round(f.areaPx)} PX`} />
            <Fact k="WITHOUT TORCH" v={`${Math.round(f.unlitLevel)} / 255`} />
            <Fact k="SCORE" v={spot.score.toFixed(2)} />
          </View>
          <AiCard
            scope={fromRoom ? `rspot|${room?.at}|${spot.id}` : `obj|${r.scanId}|${spot.id}`}
            make={() => spotTemplate(spot as SpotLike, { source: fromRoom ? 'room' : 'object', objectName: fromRoom ? undefined : current?.name, index: n })}
            style={{ marginTop: 4, marginBottom: 12 }}
          />
          <Txt v="caption">A reflection alone can’t confirm a camera. Don’t take the object apart.</Txt>

          <View style={styles.actions}>
            <TextButton label="Rescan" icon="rescan" onPress={() => router.dismissTo('/scan')} style={{ marginLeft: -12 }} />
            <PrimaryButton label={saved ? 'Comparison saved' : 'Save comparison'} onPress={save} disabled={!!saved} style={{ flex: 1, marginLeft: 8 }} />
          </View>
          {saved ? <Txt v="caption" style={{ marginTop: 8 }}>Saved on this phone only: {saved}</Txt> : null}
          {twoLightOn ? (
            <TextButton
              label="Check with two lights"
              icon="phone"
              tone="focus"
              onPress={() => {
                store.setTwoLightRef({ crop: spot.cropLit, title: `Spot ${n} · ${title}` });
                router.push({ pathname: '/twolight', params: { from: 'spot' } });
              }}
              style={{ marginLeft: -12, marginTop: 8 }}
            />
          ) : null}
          <TextButton label="What to do if it looks like a camera" icon="privacy" tone="focus" onPress={() => router.push('/guide')} style={{ marginLeft: -12, marginTop: 8 }} />
        </View>
      </ScrollView>
    </View>
  );
}

const clamp = (v: number) => Math.min(0.92, Math.max(0.08, v));

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <View style={{ width: '50%', paddingVertical: 6 }}>
      <Text style={T.label}>{k}</Text>
      <Text style={[T.mono, { color: C.ink }]}>{v}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  compare: { width: '100%', aspectRatio: 393 / 424, backgroundColor: C.raised, overflow: 'hidden' },
  ring: { position: 'absolute', left: '50%', top: '50%', marginLeft: -18, marginTop: -18, width: 36, height: 36, borderRadius: 18, borderWidth: 2, borderColor: C.ink },
  ringDot: { position: 'absolute', left: 14, top: 14, width: 4, height: 4, borderRadius: 2, backgroundColor: C.ink },
  line: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: C.ink },
  handle: { position: 'absolute', bottom: 70, width: 32, height: 32, borderRadius: 16, backgroundColor: C.base, borderWidth: 1, borderColor: C.ink, alignItems: 'center', justifyContent: 'center' },
  facts: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 16, marginBottom: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: C.rule, paddingVertical: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', marginTop: 20 },
});
