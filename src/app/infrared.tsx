import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlintCameraView } from '@glint';
import { settings, useSettings } from '@/lib/settings';
import { useCameraPermission } from '@/lib/useCameraPermission';
import { CameraStage } from '@/ui/CameraStage';
import { IconButton, Tabs, Tag, TopBar, Txt } from '@/ui/controls';
import { C } from '@/ui/theme';

/**
 * 09 Infrared: many night-vision cameras light the room with infrared LEDs. Phone cameras
 * (front ones especially, which often lack an IR-cut filter) see them as a faint purple glow.
 */
export default function Infrared() {
  const granted = useCameraPermission();
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const [focused, setFocused] = useState(true);
  const [zoom, setZoom] = useState(1);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  const front = st.irCamera === 'front';

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={
          <>
            <IconButton icon="help" label="How scanning works" onPress={() => router.push('/intro')} />
            <IconButton icon="grid" label={st.grid ? 'Hide grid' : 'Show grid'} color={st.grid ? C.focus : C.ink} onPress={() => settings.set({ grid: !st.grid })} />
          </>
        }
        right={<Tag text={front ? 'FRONT CAMERA' : 'REAR CAMERA'} style={{ marginRight: 12 }} />}
      />
      <CameraStage grid={st.grid} zoom={zoom} onZoom={setZoom}>
        {granted ? (
          <GlintCameraView style={StyleSheet.absoluteFill} active={focused} facing={front ? 'front' : 'back'} zoom={zoom} />
        ) : null}
      </CameraStage>
      <View style={styles.rail}>
        <Txt v="bodyStrong" style={{ textAlign: 'center', paddingHorizontal: 20 }}>Turn the lights off. Look for a small purple glow.</Txt>
        <Tabs
          centered
          value="infrared"
          onChange={(k) => k !== 'infrared' && router.replace(k === 'object' ? '/scan' : '/wifi')}
          items={[{ key: 'infrared', label: 'Infrared' }, { key: 'object', label: 'Object' }, { key: 'wifi', label: 'Wi-Fi' }]}
        />
      </View>
      <View style={[styles.controls, { marginBottom: insets.bottom + 16 }]}>
        <IconButton icon="room" label="Room report" filled onPress={() => router.push('/report')} />
        <Txt v="caption" style={{ flex: 1, textAlign: 'center', paddingHorizontal: 8 }}>Pan slowly across the room.</Txt>
        <IconButton icon="switch" label={front ? 'Use rear camera' : 'Use front camera'} filled onPress={() => settings.set({ irCamera: front ? 'back' : 'front' })} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  rail: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 8, minHeight: 96 },
  controls: { height: 76, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 28 },
});
