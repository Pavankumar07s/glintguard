import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint from '@glint';
import { settings, useSettings } from '@/lib/settings';
import { store } from '@/lib/store';
import { Icon } from '@/ui/Icon';
import { Divider, IconButton, Row, SectionHead, Switch, TextButton, TopBar, Txt } from '@/ui/controls';
import { C, T } from '@/ui/theme';

const cycle = <V,>(list: V[], v: V) => list[(list.indexOf(v) + 1) % list.length];

/** 12 Settings: only switches that change something real. */
export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const [asking, setAsking] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [replay, setReplay] = useState<string | null>(null);
  const [replayIdx, setReplayIdx] = useState(0);
  const value = (v: string) => <Text style={[T.body, { color: C.muted, marginLeft: 16 }]}>{v}</Text>;
  const sens = { low: 'Low', standard: 'Standard', high: 'High' }[st.sensitivity];

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar left={<IconButton icon="back" label="Back" onPress={() => router.back()} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 32 }}>
        <Txt v="title" style={{ marginTop: 12, marginBottom: 20 }}>Settings</Txt>

        <SectionHead title="General" />
        <Divider />
        <Row icon="privacy" title="Save scans on this phone" subtitle="Raw scans for testing. Nothing is uploaded." trailing={<Switch label="Save scans on this phone" value={st.saveScans} onChange={(v) => settings.set({ saveScans: v })} />} />
        <Divider />
        <Row icon="vibrate" title="Vibrate on capture" trailing={<Switch label="Vibrate on capture" value={st.vibration} onChange={(v) => settings.set({ vibration: v })} />} />
        <Divider />
        <Row icon="sound" title="Voice prompts" subtitle="Spoken guidance while you scan" trailing={<Switch label="Voice prompts" value={st.voice} onChange={(v) => settings.set({ voice: v })} />} />
        <Divider />

        <View style={{ height: 24 }} />
        <SectionHead title="Detection" />
        <Divider />
        <Row icon="sensitivity" title="Sensitivity" onPress={() => settings.set({ sensitivity: cycle(['standard', 'high', 'low'] as const, st.sensitivity) })} trailing={value(sens)} />
        <Divider />
        <Row icon="views" title="Views per scan" onPress={() => settings.set({ views: cycle([5, 3, 4], st.views) })} trailing={value(String(st.views))} />
        <Divider />
        <Row icon="infrared" title="Infrared camera" onPress={() => settings.set({ irCamera: st.irCamera === 'front' ? 'back' : 'front' })} trailing={value(st.irCamera === 'front' ? 'Front' : 'Rear')} />
        <Divider />

        <View style={{ height: 24 }} />
        <Divider />
        <Row icon="delete" danger title={deleted ? 'All scan data deleted' : 'Delete all scan data'} onPress={() => setAsking(true)} />
        <Divider />

        <View style={{ height: 24 }} />
        <SectionHead title="Developer" />
        <Divider />
        <Row
          title="Replay a saved scan"
          subtitle={replay ?? 'Re-analyse a scan saved on this phone'}
          onPress={async () => {
            const ids = Glint.listSavedScans();
            if (!ids.length) { setReplay('No saved scans on this phone'); return; }
            const id = ids[replayIdx % ids.length];
            setReplayIdx(replayIdx + 1);
            setReplay(`Analysing ${id}…`);
            try {
              const result = await Glint.analyzeSavedScan(id, { sensitivity: st.sensitivity });
              store.setCurrent({ scanId: result.scanId, name: `Replay ${id.slice(-6)}`, at: Date.now(), result });
              setReplay(`${id} (tap again for the next one)`);
              router.push('/result');
            } catch (e) {
              setReplay(`Failed: ${String(e).slice(0, 80)}`);
            }
          }}
          trailing={<Icon name="rescan" color={C.muted} />}
        />
        <Divider />
        {[['Camera probe', '/probe'], ['Torch sync test', '/sync'], ['Pipeline parity', '/parity']].map(([t, href]) => (
          <View key={href}>
            <Row title={t} onPress={() => router.push(href as any)} trailing={<Icon name="open" color={C.muted} />} />
            <Divider />
          </View>
        ))}
        <Txt v="mono" style={{ marginTop: 24, textAlign: 'center' }}>GlintGuard {Constants.expoConfig?.version ?? '1.0'}</Txt>
      </ScrollView>

      {asking ? (
        <View style={StyleSheet.absoluteFill}>
          <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: C.scrim }]} onPress={() => setAsking(false)} />
          <View style={styles.dialog} accessibilityRole="alert" accessibilityViewIsModal>
            <Txt v="heading">Delete all scan data?</Txt>
            <Txt v="body" style={{ color: C.muted, marginTop: 8 }}>
              Every scan, photo and report on this phone will be removed. This can’t be undone.
            </Txt>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 16 }}>
              <TextButton label="Cancel" tone="muted" onPress={() => setAsking(false)} />
              <TextButton
                label="Delete"
                tone="danger"
                onPress={() => {
                  Glint.deleteAllData();
                  store.clear();
                  setDeleted(true);
                  setAsking(false);
                }}
              />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  dialog: { position: 'absolute', left: 20, right: 20, top: '35%', backgroundColor: C.raised, borderRadius: 24, padding: 24 },
});
