import { StyleSheet, View } from 'react-native';

import { Icon, type IconName, Press, Txt } from '../../parts';
import { K } from '../../tokens';

export type Choice<T extends string> = { key: T; icon: IconName; title: string; sub: string };

/** One of two or three, as in 007 and 008. The chosen one has a green edge and icon, and TalkBack says it is chosen. */
export function Choices<T extends string>({ items, value, onChange, label, low }: {
  items: readonly Choice<T>[]; value: T; onChange: (key: T) => void; label: string;
  /** 56 high instead of 64 */
  low?: boolean;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: low ? 7 : 10 }}>
      {items.map((c) => {
        const on = c.key === value;
        return (
          <Press
            key={c.key} label={`${c.title}. ${c.sub}`} role="radio" state={{ checked: on }} sound="detent" small={0.98} inList onPress={() => onChange(c.key)}
            style={[styles.row, { minHeight: low ? 56 : 64 }, on ? styles.on : styles.off]}
          >
            <View style={styles.icon}><Icon name={c.icon} size={22} color={on ? K.green : K.text} /></View>
            <View style={styles.words}>
              <Txt t="step" style={styles.title}>{c.title}</Txt>
              <Txt t="detail" color="rgba(255,255,255,0.74)" style={styles.sub}>{c.sub}</Txt>
            </View>
          </Press>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', borderRadius: 32, paddingVertical: 6, paddingRight: 20 },
  on: { backgroundColor: 'rgba(46,229,146,0.15)', boxShadow: `inset 0 0 0 2px ${K.green}` },
  off: { backgroundColor: 'rgba(255,255,255,0.07)', boxShadow: 'inset 0 0 0 0.5px rgba(255,255,255,0.14)' },
  icon: { width: 59, alignItems: 'center', paddingLeft: 6 },
  words: { flex: 1 },
  title: { lineHeight: 21 },
  sub: { lineHeight: 18 },
});
