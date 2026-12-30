import { type ComponentProps, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Image, type ImageSourcePropType, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';

import { useSpring } from '../springs';
import { type FxName, K, R, S, Z } from '../tokens';
import { EDGE, SOLID } from './Glass';
import { Icon, type IconName } from './Icon';
import { Logo } from './Logo';
import { type Anchor, useAnchor } from './Menu';
import { Press } from './Press';
import { Txt, useTextScale } from './Txt';

const INK_ON_WHITE = '#0B120F';

/** The one main action. Put it in a container with 16 dp sides inside a panel, 20 on a page. */
export function MainButton({ label, onPress, disabled, busy, tone = 'green', sound, style }: {
  label: string; onPress: () => void; disabled?: boolean; busy?: boolean; tone?: 'green' | 'tile'; sound?: FxName | null;
  style?: StyleProp<ViewStyle>;
}) {
  const ink = tone === 'green' ? K.onGreen : K.text;
  return (
    <Press
      label={label}
      onPress={onPress}
      disabled={disabled || busy}
      state={{ busy: !!busy }}
      sound={sound}
      style={[styles.main, { backgroundColor: tone === 'green' ? K.green : K.tile }, style]}
    >
      {busy ? <ActivityIndicator color={ink} /> : <Txt t="mainButton" color={ink} center>{label}</Txt>}
    </Press>
  );
}

export type Action = {
  key: string;
  label: string;
  icon: IconName;
  /** A number beside the icon, for example "3.4 m". Leave it out when it isn't measured. */
  value?: string;
  /** What TalkBack says, when the label alone isn't enough. */
  spoken?: string;
  disabled?: boolean;
  /** Orange words, for what can't be taken back. */
  danger?: boolean;
  sound?: FxName | null;
  onPress?: () => void;
  /** Instead of onPress: handed the place of the tile, for a Menu that grows from it. */
  onMenu?: (from: Anchor) => void;
};

/** Two or three actions in a row. The first is green and wider; `equal` keeps them the same width. */
export function ActionTiles({ items, equal, noLead, style }: {
  items: Action[]; equal?: boolean; noLead?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const scale = useTextScale();
  const stacked = items.length > 2 && scale > 1.5; // three words side by side no longer fit
  return (
    <View style={[styles.tiles, stacked && { flexDirection: 'column' }, style]}>
      {items.map((a, i) => <Tile key={a.key} action={a} lead={i === 0 && !noLead} equal={equal} stacked={stacked} />)}
    </View>
  );
}

function Tile({ action: a, lead, equal, stacked }: { action: Action; lead: boolean; equal?: boolean; stacked: boolean }) {
  const [ref, measure] = useAnchor();
  const { onMenu } = a;
  const ink = lead ? K.onGreen : a.danger ? K.orangeText : K.text;
  return (
    <Press
      ref={ref}
      label={a.spoken ?? (a.value ? `${a.label}, ${a.value}` : a.label)}
      hint={onMenu ? 'Opens a menu' : undefined}
      onPress={onMenu ? () => measure(onMenu) : a.onPress}
      disabled={a.disabled}
      sound={a.sound}
      style={[
        styles.tile,
        { backgroundColor: lead ? K.green : K.tile, minHeight: Z.tile },
        !stacked && { flexGrow: lead && !equal ? 1.23 : 1, flexShrink: 1, flexBasis: 0 },
      ]}
    >
      <View style={styles.tileTop}>
        <Icon name={a.icon} color={ink} stroke={1.9} fill={a.icon === 'navigate'} />
        {a.value ? <Txt t="barTitle" color={ink}>{a.value}</Txt> : null}
      </View>
      <Txt t="tileLabel" color={ink} center>{a.label}</Txt>
    </Press>
  );
}

/** The green pill beside a title: Scan with the logo, which turns as you press, or only words ("Add room"). */
export function ScanButton({ label = 'Scan', spoken, onPress, logo = true, disabled }: {
  label?: string; spoken?: string; onPress: () => void; logo?: boolean; disabled?: boolean;
}) {
  const turn = useSpring(0, 'mnu');
  return (
    <Press
      label={spoken ?? label}
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      onDown={(down) => turn.to(down ? 90 : 0)}
      style={[styles.scan, !logo && { paddingLeft: 18 }]}
    >
      {logo ? <Logo size={21} color={K.onGreen} turn={turn.value} /> : null}
      <Txt t="scanButton" color={K.onGreen}>{label}</Txt>
    </Press>
  );
}

/** 44 to 48 dp to look at, never less than 48 to touch. White when on. */
export function RoundButton({ icon, label, onPress, size = Z.cameraButton, on, toggles, plain, image, disabled, sound, iconSize, turn, children }: {
  icon?: IconName; label: string; onPress: () => void; size?: number;
  /** White, with dark ink. */
  on?: boolean;
  /** Tell TalkBack it is a switch. */
  toggles?: boolean;
  /** A lighter disc for panels and pages, instead of glass over the camera. */
  plain?: boolean;
  /** The last photo, in a white ring. */
  image?: ImageSourcePropType;
  disabled?: boolean; sound?: FxName | null; iconSize?: number;
  /** A rotation for the icon alone, while the phone is held sideways. */
  turn?: ComponentProps<typeof Animated.View>['style'];
  children?: ReactNode;
}) {
  const area = Math.max(size, Z.minTouch);
  const disc = { width: size, height: size, borderRadius: size / 2 };
  const inside = children ?? (icon ? <Icon name={icon} size={iconSize ?? 22} color={on ? INK_ON_WHITE : K.text} stroke={icon === 'back' ? 2.1 : undefined} /> : null);
  return (
    <Press
      label={label}
      onPress={onPress}
      disabled={disabled}
      sound={sound}
      role={toggles ? 'togglebutton' : 'button'}
      state={toggles ? { checked: !!on } : undefined}
      style={{ width: area, height: area, margin: (size - area) / 2, alignItems: 'center', justifyContent: 'center' }}
    >
      {image ? (
        <View style={[disc, styles.photo]}>
          <Image source={image} style={{ width: size - 3, height: size - 3, borderRadius: size / 2 }} resizeMode="cover" />
        </View>
      ) : (
        <View
          style={[
            disc, styles.centre,
            plain && !on ? { backgroundColor: 'rgba(255,255,255,0.12)' } : { backgroundColor: on ? '#FFFFFF' : SOLID.button, boxShadow: EDGE.button },
          ]}
        >
          {turn ? <Animated.View style={turn}>{inside}</Animated.View> : inside}
        </View>
      )}
    </Press>
  );
}

const styles = StyleSheet.create({
  centre: { alignItems: 'center', justifyContent: 'center' },
  main: {
    minHeight: Z.mainButton, borderRadius: R.button, alignItems: 'center', justifyContent: 'center', alignSelf: 'stretch',
    paddingHorizontal: 20, paddingVertical: 12,
  },
  tiles: { flexDirection: 'row', gap: S.tileGap },
  tile: { borderRadius: R.tile, alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 6, paddingVertical: 8 },
  tileTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 22 },
  scan: {
    minHeight: Z.roundButton, borderRadius: 100, backgroundColor: K.green, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'center', gap: 8, paddingLeft: 13, paddingRight: 18, paddingVertical: 6,
  },
  photo: {
    alignItems: 'center', justifyContent: 'center', backgroundColor: '#0C0D0E', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.85)',
  },
});
