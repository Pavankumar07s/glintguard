import { router } from 'expo-router';
import { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { Spot } from '@glint';
import { useSettings } from '@/lib/settings';
import { store, useStore } from '@/lib/store';
import { useStageSize } from '@/ui/CameraStage';
import { IconButton, PrimaryButton, Ring, Tag, TextButton, TopBar, Txt } from '@/ui/controls';
import { C, T } from '@/ui/theme';

/** 07 Result: the captured view with finding rings, and a sheet that says what to do next. */
export default function Result() {
  const insets = useSafeAreaInsets();
  const { current, selectedSpot } = useStore();
  const st = useSettings();
  const { w, h } = useStageSize();
  const [plain, setPlain] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState<{ on: boolean; pts: [number, number][]; saved?: string }>({ on: false, pts: [] });

  if (!current) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <TopBar left={<IconButton icon="close" label="Close" onPress={() => router.back()} />} />
        <Txt v="body" style={{ padding: 20, color: C.muted }}>No scan yet.</Txt>
      </View>
    );
  }
  const r = current.result;
  const scale = w / r.width; // image is drawn width-fit (3:4 frame → w × h)
  const look = r.spots.filter((s) => s.band === 'look_closer' && !s.dropped);
  const unsure = r.spots.filter((s) => s.band === 'uncertain' && !s.dropped);
  const shown: Spot[] = [...look, ...unsure];
  const sel = shown[Math.min(selectedSpot, Math.max(0, shown.length - 1))];
  const numbered = shown.length > 1;

  const heading =
    look.length === 1 ? '1 spot to check' : look.length > 1 ? `${look.length} spots to check` : 'No spots flagged in this scan';
  const detail = sel
    ? `${numbered ? `Spot ${shown.indexOf(sel) + 1} · ` : ''}${current.name} · in ${sel.features.viewsSeen} of ${sel.features.viewsTotal} views`
    : '';

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={<IconButton icon="close" label="Close result" onPress={() => router.back()} />}
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginRight: 12 }}>
            <Pressable onPress={() => setPlain(!plain)} accessibilityRole="button" accessibilityLabel="Compare with a plain torch check">
              <Tag text={plain ? `PLAIN TORCH: ${r.baseline.length}` : 'PLAIN TORCH'} tone={plain ? 'ink' : 'muted'} style={plain ? { borderWidth: 1, borderColor: C.danger } : undefined} />
            </Pressable>
            <Text style={T.label}>{r.views} VIEWS</Text>
          </View>
        }
      />

      <Pressable
        disabled={!label.on}
        onPress={(e) => {
          const { locationX, locationY } = e.nativeEvent;
          setLabel((l) => ({ ...l, pts: [...l.pts, [Math.round(locationX / scale), Math.round(locationY / scale)]] }));
        }}
        style={{ width: w, height: h }}
      >
        <Image source={{ uri: r.overview }} style={{ width: w, height: h }} accessibilityLabel={`Captured view of ${current.name}`} />
        {plain
          ? r.baseline.map((b, i) => (
              <View key={`b${i}`} pointerEvents="none" style={[styles.baseDot, { left: b.x * scale - 14, top: b.y * scale - 14 }]} />
            ))
          : !label.on
            ? shown.map((s, i) => (
                <Ring
                  key={s.id}
                  x={s.x * scale}
                  y={s.y * scale}
                  hollow={s.band !== 'look_closer'}
                  number={numbered ? i + 1 : undefined}
                  selected={s === sel}
                  onPress={() => store.selectSpot(i)}
                />
              ))
            : null}
        {label.pts.map(([x, y], i) => (
          <View key={`l${i}`} pointerEvents="none" style={[styles.labelPt, { left: x * scale - 16, top: y * scale - 16 }]} />
        ))}
      </Pressable>

      <View style={[styles.sheet, { paddingBottom: insets.bottom + 24 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
          {renaming ? (
            <TextInput
              autoFocus
              defaultValue={current.name}
              onSubmitEditing={(e) => { store.rename(current.scanId, e.nativeEvent.text.trim() || current.name); setRenaming(false); }}
              onBlur={() => setRenaming(false)}
              style={[T.label, styles.renameInput]}
              placeholderTextColor={C.muted}
              returnKeyType="done"
            />
          ) : (
            <Pressable onPress={() => setRenaming(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Rename ${current.name}`}>
              <Text style={T.label}>{current.name.toUpperCase()} · RENAME</Text>
            </Pressable>
          )}
        </View>

        {plain ? (
          <>
            <Txt v="heading">A plain torch shows {r.baseline.length} bright spots</Txt>
            <Txt v="caption" style={{ marginTop: 6 }}>
              That is what checking with a torch alone looks like. GlintGuard keeps only the spots that behave like a lens across {r.alignedViews} views.
            </Txt>
          </>
        ) : look.length > 0 || unsure.length > 0 ? (
          <>
            <Txt v="heading">{heading}</Txt>
            <Txt v="mono" style={{ marginTop: 4 }}>{detail}</Txt>
            {look.length === 0 ? (
              <Txt v="caption" style={{ marginTop: 6 }}>
                {unsure.length === 1 ? 'One reflection is uncertain.' : `${unsure.length} reflections are uncertain.`} Rescan from a new angle to be sure.
              </Txt>
            ) : null}
            {!r.enoughViews ? (
              <Txt v="caption" style={{ marginTop: 6, color: C.danger }}>Only {r.alignedViews} views lined up. Results are less certain.</Txt>
            ) : null}
            <View style={styles.actions}>
              <TextButton label="Rescan" icon="rescan" onPress={() => router.back()} style={{ marginLeft: -12 }} />
              {sel ? <PrimaryButton label="Inspect spot" onPress={() => router.push('/spot')} style={{ flex: 1, marginLeft: 8 }} /> : null}
            </View>
          </>
        ) : (
          <>
            <Txt v="heading">No spots flagged in this scan</Txt>
            <Txt v="caption" style={{ marginTop: 6 }}>Other objects in the room can still hide a camera.</Txt>
            <PrimaryButton label="Scan another object" onPress={() => router.back()} style={{ marginTop: 20 }} />
          </>
        )}

        {st.saveScans ? (
          <View style={styles.devRow}>
            {label.on ? (
              <>
                <TextButton label={`Save ${label.pts.length ? `${label.pts.length} lens point(s)` : 'no lens'}`} tone="focus" onPress={() => {
                  Glint.writeLabel(r.scanId, JSON.stringify({ host: current.name, lenses: label.pts, at: Date.now() }));
                  setLabel({ on: false, pts: [], saved: label.pts.length ? `${label.pts.length} lens point(s)` : 'no lens' });
                }} />
                <TextButton label="Clear" tone="muted" onPress={() => setLabel({ ...label, pts: [] })} />
              </>
            ) : (
              <TextButton label={label.saved ? `Test label saved: ${label.saved}` : 'Label for testing'} tone="muted" onPress={() => setLabel({ on: true, pts: [] })} />
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: C.raised, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 20 },
  actions: { flexDirection: 'row', alignItems: 'center', marginTop: 20 },
  baseDot: { position: 'absolute', width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderColor: C.danger, borderStyle: 'dashed' },
  labelPt: { position: 'absolute', width: 32, height: 32, borderRadius: 16, borderWidth: 3, borderColor: '#22C55E' },
  renameInput: { flex: 1, color: C.ink, borderBottomWidth: 1, borderColor: C.rule, paddingVertical: 2 },
  devRow: { flexDirection: 'row', marginTop: 8, marginLeft: -12, flexWrap: 'wrap' },
});
