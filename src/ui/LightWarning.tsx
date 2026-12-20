import { StyleSheet, View } from 'react-native';

import type { LightLevel } from '@/lib/roomLight';
import { Tag, Txt } from './controls';
import { C } from './theme';

interface LightWarningProps {
  level: LightLevel;
}

/** Banner over the camera when the room lights are on (see src/lib/roomLight.ts). */
export function LightWarning({ level }: LightWarningProps) {
  if (level !== 'bright') return null;
  return (
    <View style={styles.banner} pointerEvents="none" accessibilityRole="alert" accessibilityLiveRegion="polite">
      <Tag text="LIGHTS ON" />
      <View style={styles.text}>
        <Txt v="bodyStrong">Turn the room lights off</Txt>
        <Txt v="caption">Room light hides lens reflections. Scan in a dark room for better results.</Txt>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: 'absolute', top: 12, left: 12, right: 12, flexDirection: 'row', alignItems: 'center',
    padding: 12, borderRadius: 8, borderLeftWidth: 3, borderLeftColor: C.danger, backgroundColor: C.scrim,
  },
  text: { flex: 1, marginLeft: 12 },
});
