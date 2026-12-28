import { Animated, StyleSheet, View } from 'react-native';

import { INSIDE } from '../data/copy';
import { Glass } from '../parts/Glass';
import { Icon } from '../parts/Icon';
import { Press } from '../parts/Press';
import { useSpringTo } from '../springs';
import { K, Z } from '../tokens';
import type { RoomMode } from './roomLook';

const ITEMS = [
  { key: 'inside', icon: 'view-inside', label: INSIDE.fromInside },
  { key: 'above', icon: 'view-above', label: INSIDE.fromAbove },
] as const;

/** The LayerSwitch lying down: stand in the room, or see it from above. A tap on the chosen half goes back to the first look. */
export function ViewSwitch({ value, onChange, onHome }: { value: RoomMode; onChange: (mode: RoomMode) => void; onHome: () => void }) {
  const s = useSpringTo(value === 'inside' ? 0 : Z.minTouch, 'mo');
  return (
    <View accessibilityRole="radiogroup" aria-label={INSIDE.view} style={styles.box}>
      <Glass look="button" radius={Z.roundButton / 2} style={styles.glass} />
      <Animated.View style={[styles.disc, { transform: [{ translateX: s.value }] }]} />
      {ITEMS.map((x) => (
        <Press
          key={x.key} label={x.label} role="radio" state={{ checked: x.key === value }} sound={x.key === value ? 'detent' : 'fly'}
          onPress={() => (x.key === value ? onHome() : onChange(x.key))} style={styles.item}
        >
          <Icon name={x.icon} size={20} color={x.key === value ? '#0B120F' : K.text} />
        </Press>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { width: 2 * Z.minTouch, height: Z.minTouch, flexDirection: 'row' },
  glass: { position: 'absolute', left: 0, right: 0, top: 1, bottom: 1 },
  disc: { position: 'absolute', left: 4, top: 4, width: 40, height: 40, borderRadius: 20, backgroundColor: '#FFFFFF' },
  item: { width: Z.minTouch, height: Z.minTouch, alignItems: 'center', justifyContent: 'center' },
});
