import { Pressable, StyleSheet, View } from 'react-native';

import { SHELL, COMMON } from '../data/copy';
import { fx } from '../fx';
import { EDGE, Glass, SOLID } from '../parts/Glass';
import { Icon, type IconName } from '../parts/Icon';
import { Logo } from '../parts/Logo';
import { Press } from '../parts/Press';
import { Txt } from '../parts/Txt';
import { K, S, Z } from '../tokens';

export type TopBarProps = {
  /** The place, or "Places". On a room it is also where back leads. Left out where the page has its own large title. */
  title?: string;
  /** Second line: room number and rooms, or a note. */
  sub?: string;
  subColor?: string;
  /** Left out: no back button. */
  onBack?: () => void;
  /** Where back leads, when that is not the title. */
  backTo?: string;
  /** Left out: no button. */
  onPhotos?: () => void;
  onSettings?: () => void;
  /** The logo, where back would be. For now a long press opens Developer. */
  onLogoHold?: () => void;
};

/** The bar at the top of places and rooms. Put it at the safe area + 12; PanelScreen does. */
export function TopBar({ title, sub, subColor = K.text2, onBack, backTo, onPhotos, onSettings, onLogoHold }: TopBarProps) {
  const words = title === undefined ? null : (
    <View style={styles.words}>
      <Txt t="barTitle" heading={!onBack}>{title}</Txt>
      {sub ? <Txt t="hint" color={subColor}>{sub}</Txt> : null}
    </View>
  );
  const pill = [
    ...(onPhotos ? [{ icon: 'photos', label: COMMON.photos, onPress: onPhotos } as const] : []),
    ...(onSettings ? [{ icon: 'options', label: COMMON.settings, onPress: onSettings } as const] : []),
  ];
  return (
    <View style={styles.bar} pointerEvents="box-none">
      {onBack ? (
        <Press
          label={[SHELL.backTo(backTo ?? title ?? ''), sub].filter(Boolean).join('. ')} sound="tick" onPress={onBack}
          style={styles.left}
        >
          <View style={styles.disc}><Icon name="back" stroke={2.1} /></View>
          {words}
        </Press>
      ) : (
        <View style={styles.left} pointerEvents="box-none">
          {onLogoHold ? <LogoHold onHold={onLogoHold} /> : null}
          {words}
        </View>
      )}
      {pill.length > 0 ? (
        <View style={styles.pill}>
          <Glass look="button" radius={Z.roundButton / 2} style={styles.pillGlass} />
          {pill.map((b) => <PillButton key={b.label} {...b} />)}
        </View>
      ) : null}
    </View>
  );
}

function PillButton({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Press label={label} sound="tick" onPress={onPress} style={styles.pillButton}>
      <Icon name={icon} />
    </Press>
  );
}

function LogoHold({ onHold }: { onHold: () => void }) {
  const open = () => {
    fx('detent');
    onHold();
  };
  return (
    <Pressable
      onLongPress={open} delayLongPress={700} accessibilityRole="image" accessibilityLabel="GlintGuard"
      accessibilityActions={[{ name: 'longpress', label: 'Open Developer' }]}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'longpress') open(); }}
      style={styles.logo}
    >
      <Logo size={30} />
    </Pressable>
  );
}

// Everything looks 46 high and can be touched on 48: the bar reaches 1 dp further up and down than it seems.
const styles = StyleSheet.create({
  bar: { marginVertical: -1, flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, paddingHorizontal: S.side },
  left: { flexShrink: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 11, minHeight: Z.minTouch },
  disc: { marginTop: 1, width: Z.roundButton, height: Z.roundButton, borderRadius: Z.roundButton / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: SOLID.button, boxShadow: EDGE.button },
  logo: { width: Z.minTouch, height: Z.minTouch, alignItems: 'center', justifyContent: 'center' },
  words: { flexShrink: 1, minHeight: Z.minTouch, justifyContent: 'center' },
  pill: { flexDirection: 'row', height: Z.minTouch, paddingHorizontal: 1 },
  pillGlass: { position: 'absolute', left: 0, right: 0, top: 1, bottom: 1 },
  pillButton: { width: Z.minTouch, height: Z.minTouch, alignItems: 'center', justifyContent: 'center' },
});
