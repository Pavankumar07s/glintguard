import { Animated, StyleSheet, View } from 'react-native';

import { SHELL } from '../data/copy';
import { Glass } from '../parts/Glass';
import { Icon } from '../parts/Icon';
import { Press } from '../parts/Press';
import { useSpringTo } from '../springs';
import { K, Z } from '../tokens';

/** `room`: the picture. `checked`: green where the phone was turned past, amber where it wasn't. */
export type Layer = 'room' | 'checked';

const ITEMS = [
  { key: 'room', icon: 'layer-room', label: SHELL.theRoom },
  { key: 'checked', icon: 'layer-glint', label: SHELL.checked },
] as const;

/** Two ways to see the room. RoomStage shows it by itself when it has both; use it alone only for your own stage. */
export function LayerSwitch({ value, onChange }: { value: Layer; onChange: (layer: Layer) => void }) {
  const s = useSpringTo(value === 'room' ? 0 : Z.minTouch, 'mo');
  return (
    <View accessibilityRole="radiogroup" aria-label={SHELL.showRoomIn} style={styles.box}>
      <Glass look="button" radius={Z.roundButton / 2} style={styles.glass} />
      <Animated.View style={[styles.disc, { transform: [{ translateY: s.value }] }]} />
      {ITEMS.map((x) => (
        <Press
          key={x.key} label={x.label} role="radio" state={{ checked: x.key === value }} sound="detent"
          onPress={() => { if (x.key !== value) onChange(x.key); }} style={styles.item}
        >
          <Icon name={x.icon} size={20} color={x.key === value ? '#0B120F' : K.text} />
        </Press>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { width: Z.minTouch, height: 2 * Z.minTouch },
  glass: { position: 'absolute', left: 1, right: 1, top: 0, bottom: 0 },
  disc: { position: 'absolute', left: 4, top: 4, width: 40, height: 40, borderRadius: 20, backgroundColor: '#FFFFFF' },
  item: { width: Z.minTouch, height: Z.minTouch, alignItems: 'center', justifyContent: 'center' },
});
