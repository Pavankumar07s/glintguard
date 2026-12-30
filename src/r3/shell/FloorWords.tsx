import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import Glint from '@glint';

import { INSIDE } from '../data/copy';
import { Txt } from '../parts/Txt';
import { K } from '../tokens';
import { type FloorLine, floorPercent } from './roomLook';

const ASK_MS = 1000;
const percentNow = () => {
  try {
    return floorPercent(Glint.depthStatus().floorShare);
  } catch {
    return null; // an older native part
  }
};

/**
 * "Adding the floor", and how much of it is made. It asks for the number itself, once a second, so only this line is drawn again and not the picture under it.
 * TalkBack says it once and without the number, else it would never stop.
 */
export function ComingWords() {
  const [percent, setPercent] = useState(percentNow);
  useEffect(() => {
    const t = setInterval(() => setPercent(percentNow()), ASK_MS);
    return () => clearInterval(t);
  }, []);
  return (
    <View accessible accessibilityLiveRegion="polite" accessibilityLabel={INSIDE.floorComing}>
      <Txt t="hint" center color={K.textOnCamera} importantForAccessibility="no" style={styles.shadow}>{percent === null ? INSIDE.floorComing : INSIDE.floorShare(percent)}</Txt>
    </View>
  );
}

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
      {line === 'floorComing' ? <ComingWords /> : <Txt t="hint" center color={K.textOnCamera} accessibilityLiveRegion="polite" style={styles.shadow}>{INSIDE[line]}</Txt>}
    </View>
  );
}

const styles = StyleSheet.create({
  shadow: { textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 },
});
