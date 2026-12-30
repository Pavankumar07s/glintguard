import { type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Hairline, Txt } from '../../parts';
import { K, S } from '../../tokens';

/** Running text in a panel. */
export function Para({ children, tone }: { children: string; tone?: 'warn' }) {
  return <Txt t="settingsRow" color={tone === 'warn' ? K.amberText : 'rgba(255,255,255,0.88)'} style={styles.para}>{children}</Txt>;
}

/** The small print under the groups of a panel. */
export function Foot({ children }: { children: string }) {
  return <Txt t="note" color={K.text2} style={styles.foot}>{children}</Txt>;
}

/** Everything under the header of a panel: 16 from its sides, 12 apart. */
export function Body({ children }: { children: ReactNode }) {
  return <View style={styles.body}>{children}</View>;
}

/** A title and a text, with a line between one and the next (092). */
export function Points({ list }: { list: readonly { title: string; text: string }[] }) {
  return (
    <View style={styles.points}>
      {list.map((x, i) => (
        <View key={x.title}>
          {i > 0 ? <Hairline /> : null}
          <View accessible style={styles.point}>
            <Txt t="rowTitle">{x.title}</Txt>
            <Txt t="detail" color={K.text2}>{x.text}</Txt>
          </View>
        </View>
      ))}
    </View>
  );
}

/** Work that is really done, 0 to 1. Null = it runs, and nobody knows how far. */
export function WorkBar({ part, label }: { part: number | null; label: string }) {
  return (
    <View
      style={styles.bar} accessible accessibilityRole="progressbar" accessibilityLabel={label}
      accessibilityValue={part === null ? undefined : { min: 0, max: 100, now: Math.floor(part * 100) }}
    >
      <View style={[styles.done, { width: `${(part ?? 0) * 100}%` }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  para: { lineHeight: 22, fontFamily: 'RedHatText-Regular' },
  foot: { paddingHorizontal: 16 },
  body: { paddingHorizontal: S.side, gap: 12 },
  points: { paddingHorizontal: 24 },
  point: { gap: 2, paddingTop: 14, paddingBottom: 14 },
  bar: { height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.14)', overflow: 'hidden' },
  done: { height: 6, borderRadius: 3, backgroundColor: K.green },
});
