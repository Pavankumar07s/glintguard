import { StyleSheet, Text, View } from 'react-native';

import type { LightLevel } from '@/lib/roomLight';
import { C, T } from './theme';

interface LightWarningProps {
  level: LightLevel;
}

const DOT_SIZE = 6;

/**
 * Notice chip over the camera when the room lights are on (see src/lib/roomLight.ts). Same chip as the camera
 * notices in docs/design/Infrared.dc.html: centred at the top, solid base, 8 dp corners, 13/18 Geist.
 */
export function LightWarning({ level }: LightWarningProps) {
  if (level !== 'bright') return null;
  return (
    <View style={styles.wrap} pointerEvents="none">
      <View style={styles.chip} accessibilityRole="alert" accessibilityLiveRegion="polite">
        <View style={styles.dot} />
        <Text style={styles.text}>Room lights on. Turn them off for better results.</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', top: 16, left: 20, right: 20, alignItems: 'center' },
  chip: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: C.base, borderRadius: 8,
    paddingHorizontal: 12, paddingVertical: 8,
  },
  dot: { width: DOT_SIZE, height: DOT_SIZE, borderRadius: DOT_SIZE / 2, backgroundColor: C.danger, marginRight: 8 },
  text: { ...T.caption, color: C.ink, flexShrink: 1 },
});
