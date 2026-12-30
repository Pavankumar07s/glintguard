import { Children, Fragment, type ReactNode } from 'react';
import { Image, type ImageSourcePropType, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';

import { K, R, S, Z } from '../tokens';
import { Icon, type IconName } from './Icon';
import { type Anchor, useAnchor } from './Menu';
import { Press } from './Press';
import { Txt, useTextScale } from './Txt';

const LIT = 'rgba(255,255,255,0.08)';

/** The thin line between rows. `left` lines it up with the words. */
export function Hairline({ left = 0, right = 0 }: { left?: number; right?: number }) {
  return <View style={{ height: StyleSheet.hairlineWidth, marginLeft: left, marginRight: right, backgroundColor: K.hairline }} />;
}

/** Rows on one lighter card, with lines between them. Inside a panel it sits 16 from the sides. */
export function Group({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const rows = Children.toArray(children);
  return (
    <View style={[styles.group, style]}>
      {rows.map((row, i) => (
        <Fragment key={i}>
          {i > 0 ? <Hairline left={S.groupPad} /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  );
}

/**
 * A line in a group: name on the left, value on the right. `opens` says what a tap does: 'menu' grows a menu from the
 * row (it is handed the place), 'page' goes somewhere.
 */
export function ValueRow({ title, value, valueColor = K.text2, opens, danger, onPress, disabled }: {
  title: string; value?: string; valueColor?: string; opens?: 'menu' | 'page'; danger?: boolean;
  onPress?: (from: Anchor) => void; disabled?: boolean;
}) {
  const [ref, measure] = useAnchor();
  const under = useTextScale() > 1.5 && !!value; // two halves of a line would break words in the middle
  const inside = (pressed: boolean) => (
    <View style={[styles.valueRow, under && styles.valueUnder, pressed && { backgroundColor: LIT }]}>
      <Txt t="settingsRow" color={danger ? K.orangeText : K.text} style={styles.shrink}>{title}</Txt>
      <View style={[styles.value, under && styles.valueWide]}>
        {value ? <Txt t="settingsRow" color={valueColor} style={[styles.valueText, under && styles.valueLeft]}>{value}</Txt> : null}
        {opens === 'menu' ? <Icon name="up-down" size={16} color={K.text2} /> : null}
        {opens === 'page' ? <Icon name="chevron" size={18} stroke={2.4} color="#7C8B84" /> : null}
      </View>
    </View>
  );
  if (!onPress) return <View accessible accessibilityLabel={value ? `${title}, ${value}` : title}>{inside(false)}</View>;
  return (
    <Press
      ref={ref} label={value ? `${title}, ${value}` : title} hint={opens === 'menu' ? 'Opens a menu' : undefined}
      onPress={() => measure(onPress)} sound="tick" inList small={1} disabled={disabled}
    >
      {inside}
    </Press>
  );
}

/** The 42 dp square at the start of a row. */
export function Thumb({ image, icon, add, children }: {
  image?: ImageSourcePropType; icon?: IconName;
  /** Dashed, with a plus: green for "Not seen yet", grey for "Add a room". */
  add?: 'green' | 'grey';
  children?: ReactNode;
}) {
  if (image) return <Image source={image} style={styles.thumb} resizeMode="cover" />;
  if (add) {
    const color = add === 'green' ? K.green : 'rgba(255,255,255,0.7)';
    return (
      <View style={[styles.thumb, styles.centre, { backgroundColor: 'transparent', borderWidth: 1.5, borderStyle: 'dashed', borderColor: add === 'green' ? K.green : 'rgba(255,255,255,0.36)' }]}>
        <Icon name="plus" size={18} stroke={2.2} color={color} />
      </View>
    );
  }
  return <View style={[styles.thumb, styles.centre, { backgroundColor: K.tile }]}>{children ?? (icon ? <Icon name={icon} /> : null)}</View>;
}

/** A find, a room, a scan: picture, name, second line, a value on the right. */
export function Row({ title, sub, subColor = K.text2, value, thumb, onPress, first, spoken }: {
  title: string; sub?: string; subColor?: string; value?: string;
  /** Usually a Thumb. */
  thumb?: ReactNode;
  onPress?: () => void;
  /** No line above. */
  first?: boolean;
  spoken?: string;
}) {
  const label = spoken ?? [title, sub, value].filter(Boolean).join(', ');
  const under = useTextScale() > 1.5; // the value takes a line of its own, or the name is left with one word a line
  const inside = (pressed: boolean) => (
    <View style={[styles.row, { minHeight: thumb ? Z.row : Z.settingsRow }, pressed && { backgroundColor: LIT }]}>
      {first ? null : <View style={[styles.rowLine, { left: thumb ? 75 : 20 }]} />}
      {thumb}
      <View style={styles.rowWords}>
        <Txt t="rowTitle">{title}</Txt>
        {sub ? <Txt t="rowText" color={subColor}>{sub}</Txt> : null}
        {value && under ? <Txt t="rowText" color={K.text2}>{value}</Txt> : null}
      </View>
      {value && !under ? <Txt t="subtitle" color={K.text2}>{value}</Txt> : null}
    </View>
  );
  if (!onPress) return <View accessible accessibilityLabel={label}>{inside(false)}</View>;
  return <Press label={label} onPress={onPress} sound="tick" inList small={1}>{inside}</Press>;
}

/** Round switch: white when on. 62 across in Settings, 52 in the camera options. Lay several in a row; each takes a share. */
export function SwitchDisc({ icon, label, offLabel, on, onChange, size = 62, disabled }: {
  icon: IconName; label: string;
  /** Words under it when off, for example "No grid". */
  offLabel?: string;
  on: boolean; onChange: (on: boolean) => void; size?: 62 | 52; disabled?: boolean;
}) {
  const large = useTextScale() > 1.6;
  return (
    <Press
      label={label} role="switch" state={{ checked: on }} sound={on ? 'off' : 'on'} onPress={() => onChange(!on)} disabled={disabled}
      // Four words side by side no longer fit: two and two, where the row may wrap (Settings)
      style={[styles.switch, { gap: size === 62 ? 8 : 6 }, large && size === 62 && styles.switchLarge]}
    >
      <View style={[styles.centre, { width: size, height: size, borderRadius: size / 2, backgroundColor: on ? '#FFFFFF' : 'rgba(255,255,255,0.11)' }]}>
        <Icon name={icon} size={25} stroke={1.75} color={on ? '#0B120F' : K.text} />
      </View>
      <Txt t="hint" center color={on ? K.text : 'rgba(255,255,255,0.68)'} style={styles.switchWords} maxFontSizeMultiplier={size === 62 ? undefined : 1.35}>{on ? label : (offLabel ?? label)}</Txt>
    </Press>
  );
}

/** Up to three measured facts side by side. Leave out what wasn't measured. */
export function FactStrip({ facts }: { facts: { label: string; value: string }[] }) {
  const scale = useTextScale();
  if (facts.length === 0) return null;
  const stacked = scale > 1.5 && facts.length > 1; // 115 dp a column no longer holds the words
  return (
    <View style={[styles.facts, stacked && { flexDirection: 'column', gap: 10 }]}>
      {facts.map((f, i) => (
        <View
          key={f.label}
          accessible
          accessibilityLabel={`${f.label}: ${f.value}`}
          style={[styles.fact, !stacked && { flex: 1 }, i > 0 && !stacked && styles.factLine]}
        >
          <Txt t="hint" color={K.text2}>{f.label}</Txt>
          <Txt t="number">{f.value}</Txt>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  centre: { alignItems: 'center', justifyContent: 'center' },
  shrink: { flexShrink: 1 },
  group: { backgroundColor: K.group, borderRadius: R.group, overflow: 'hidden' },
  valueRow: {
    minHeight: Z.settingsRow, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10,
    paddingHorizontal: S.groupPad, paddingVertical: 10,
  },
  value: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  valueText: { flexShrink: 1, textAlign: 'right' },
  valueUnder: { flexDirection: 'column', alignItems: 'stretch', gap: 2 },
  valueWide: { justifyContent: 'space-between' },
  valueLeft: { textAlign: 'left' },
  thumb: { width: Z.thumb, height: Z.thumb, borderRadius: R.thumb, backgroundColor: '#0C0D0E' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 20, paddingVertical: 8 },
  rowLine: { position: 'absolute', right: 20, top: 0, height: StyleSheet.hairlineWidth, backgroundColor: K.hairline },
  rowWords: { flex: 1, minWidth: 0 },
  switch: { flex: 1, alignItems: 'center', minHeight: Z.minTouch },
  switchLarge: { flexGrow: 1, flexShrink: 0, flexBasis: '45%' },
  switchWords: { lineHeight: 16 },
  facts: { flexDirection: 'row' },
  fact: { paddingHorizontal: 14 },
  factLine: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: 'rgba(255,255,255,0.18)' },
});
