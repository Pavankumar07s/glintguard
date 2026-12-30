import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { INSIDE } from '../data/copy';
import { Txt } from '../parts/Txt';
import { K } from '../tokens';
import type { FloorLine } from './roomLook';

/** Long enough to read. */
const READ_MS = 12_000;

/** What becomes of the floor, while the picture has the whole screen. That it won't come goes away again: the room's page keeps saying it. */
export function FloorWords({ line }: { line: NonNullable<FloorLine> }) {
  const ends = line === 'floorUnfit' || line === 'floorFailed';
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (!ends) return;
    const t = setTimeout(() => setRead(true), READ_MS);
    return () => clearTimeout(t);
  }, [ends]);
  if (ends && read) return null;
  return (
    <View pointerEvents="none">
      <Txt t="hint" center color={K.textOnCamera} accessibilityLiveRegion="polite" style={styles.shadow}>{INSIDE[line]}</Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  shadow: { textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 },
});
