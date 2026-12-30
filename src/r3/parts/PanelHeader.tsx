import { type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { K } from '../tokens';
import { Icon } from './Icon';
import { type Anchor, useAnchor } from './Menu';
import { Press } from './Press';
import { Txt, useTextScale } from './Txt';

/**
 * Top of a panel. With `onClose`: title, second line, a cross. With `onBack`: an arrow and a smaller title. With `onTitle`
 * the title opens a menu (room and place names); `right` is usually a ScanButton.
 */
export function PanelHeader({ title, sub, subColor = K.text2, onClose, onBack, onTitle, titleSpoken, right }: {
  title: string; sub?: string; subColor?: string; onClose?: () => void; onBack?: () => void;
  /** Handed the place of the title, for the Menu that grows from it. */
  onTitle?: (from: Anchor) => void;
  /** What TalkBack says for the title as a button, for example "Bedroom, room options". */
  titleSpoken?: string;
  right?: ReactNode;
}) {
  const [titleRef, measure] = useAnchor();
  // Beside a green button "Bedroom" no longer fits on one line, and Android then breaks it in the middle: the button goes under it
  const under = useTextScale() > 1.35 && !!right;
  const words = (
    <>
      <View style={styles.titleRow}>
        <Txt t={onBack ? 'panelTitleSmall' : 'panelTitle'} heading={!onTitle} style={styles.shrink}>{title}</Txt>
        {onTitle ? <View style={styles.down}><Icon name="chevron-down" size={16} stroke={2.6} color="rgba(255,255,255,0.6)" /></View> : null}
      </View>
      {sub ? <Txt t={onBack ? 'rowText' : 'subtitle'} color={subColor}>{sub}</Txt> : null}
    </>
  );
  return (
    <View style={under ? styles.stack : null}>
      <View style={[styles.header, under && styles.over, onBack ? { minHeight: 70, paddingTop: 12 } : { minHeight: right ? 88 : 84, paddingTop: right ? 14 : 16 }]}>
        {onBack ? <HeaderButton icon="back" label="Back" onPress={onBack} style={{ marginLeft: -12, marginRight: 4 }} /> : null}
        {onTitle ? (
          <Press ref={titleRef} label={titleSpoken ?? title} onPress={() => measure(onTitle)} sound="tick" hint="Opens a menu" style={[styles.words, styles.titleButton]}>
            {words}
          </Press>
        ) : (
          <View style={[styles.words, onBack ? styles.besideBack : null]}>{words}</View>
        )}
        {right && !under ? <View style={styles.right}>{right}</View> : null}
        {onClose ? <HeaderButton icon="close" label="Close" onPress={onClose} style={{ marginRight: -12, marginTop: -5 }} /> : null}
      </View>
      {under ? <View style={styles.under}>{right}</View> : null}
    </View>
  );
}

function HeaderButton({ icon, label, onPress, style }: {
  icon: 'back' | 'close'; label: string; onPress: () => void; style: { marginLeft?: number; marginRight?: number; marginTop?: number };
}) {
  return (
    <Press label={label} onPress={onPress} sound="tick" style={[styles.hit, style]}>
      <View style={styles.disc}><Icon name={icon} size={17} stroke={2.5} /></View>
    </Press>
  );
}

const styles = StyleSheet.create({
  stack: { paddingBottom: 14 },
  over: { minHeight: 0, paddingBottom: 8 },
  under: { alignItems: 'flex-start', paddingHorizontal: 20 },
  header: { flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: 20, paddingBottom: 14 },
  words: { flex: 1, minWidth: 0, paddingTop: 2 },
  // Takes the room that is left: with its own width as the basis it shrank to nothing beside `right`, one letter a line
  titleButton: { minHeight: 48, marginLeft: -8, paddingHorizontal: 8 },
  besideBack: { minHeight: 48, justifyContent: 'center', paddingTop: 0 },
  shrink: { flexShrink: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  down: { paddingTop: 3 },
  right: { marginLeft: 'auto', paddingLeft: 12, paddingTop: 6 },
  hit: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  disc: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.13)', alignItems: 'center', justifyContent: 'center' },
});
