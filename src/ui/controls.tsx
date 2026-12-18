import { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleProp, StyleSheet, Text, TextStyle, View, ViewStyle } from 'react-native';

import { Icon, IconName } from './Icon';
import { C, F, T } from './theme';

/** Press feedback from the design: scale 0.96 for 100 ms. */
const pressed = ({ pressed: p }: { pressed: boolean }) => (p ? { transform: [{ scale: 0.96 }] } : null);

export function Txt({ v = 'body', style, children, numberOfLines }: {
  v?: keyof typeof T; style?: StyleProp<TextStyle>; children: ReactNode; numberOfLines?: number;
}) {
  return <Text style={[T[v], style]} numberOfLines={numberOfLines}>{children}</Text>;
}

/** 52 dp light pill: the one primary action on a screen. */
export function PrimaryButton({ label, onPress, disabled, style, busy }: {
  label: string; onPress?: () => void; disabled?: boolean; style?: StyleProp<ViewStyle>; busy?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled || busy}
      onPress={onPress}
      style={(s) => [styles.primary, disabled && { opacity: 0.4 }, pressed(s), style]}
    >
      {busy ? <ActivityIndicator color={C.onLight} /> : <Text style={[T.action, { color: C.onLight }]}>{label}</Text>}
    </Pressable>
  );
}

/** Text action (Rescan / Not now / Delete), 48 dp tall. */
export function TextButton({ label, onPress, icon, tone = 'ink', style }: {
  label: string; onPress?: () => void; icon?: IconName; tone?: 'ink' | 'muted' | 'danger' | 'focus'; style?: StyleProp<ViewStyle>;
}) {
  const color = { ink: C.ink, muted: C.muted, danger: C.danger, focus: C.focus }[tone];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={(s) => [styles.textBtn, pressed(s), style]}>
      {icon ? <View style={{ marginRight: 8 }}><Icon name={icon} size={20} color={color} /></View> : null}
      <Text style={[T.action, { color }]}>{label}</Text>
    </Pressable>
  );
}

/** 48 dp icon target; `filled` draws the 52 dp raised circle used beside the shutter. */
export function IconButton({ icon, label, onPress, color = C.ink, filled, badge, disabled }: {
  icon: IconName; label: string; onPress?: () => void; color?: string; filled?: boolean; badge?: string; disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      style={(s) => [filled ? styles.iconFilledHit : styles.iconHit, disabled && { opacity: 0.35 }, pressed(s)]}
    >
      <View style={filled ? styles.iconFilled : null}>
        <Icon name={icon} color={color} />
        {badge ? <Text style={styles.badge}>{badge}</Text> : null}
      </View>
    </Pressable>
  );
}

/** 76 dp shutter: start (filled disc) or stop (rounded square). The only big circle. */
export function Shutter({ mode, onPress, disabled, label }: {
  mode: 'start' | 'stop'; onPress?: () => void; disabled?: boolean; label: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={(s) => [styles.shutter, disabled && { opacity: 0.4 }, pressed(s)]}
    >
      {mode === 'start' ? <View style={styles.shutterDisc} /> : <View style={styles.shutterStop} />}
    </Pressable>
  );
}

/** Design switch: 52×32 track, thumb 16→24 dp. */
export function Switch({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      onPress={() => onChange(!value)}
      hitSlop={8}
      style={[styles.track, { backgroundColor: value ? C.ink : C.inactive }]}
    >
      <View
        style={{
          position: 'absolute',
          left: value ? 24 : 8,
          width: value ? 24 : 16,
          height: value ? 24 : 16,
          borderRadius: 12,
          backgroundColor: value ? C.onLight : C.muted,
        }}
      />
    </Pressable>
  );
}

/** Underlined text tabs (mode switcher, evidence views, sheet tabs). */
export function Tabs({ items, value, onChange, centered, gap = 0 }: {
  items: { key: string; label: string }[]; value: string; onChange: (k: string) => void; centered?: boolean; gap?: number;
}) {
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', justifyContent: centered ? 'center' : 'flex-start', gap }}>
      {items.map((it) => {
        const on = it.key === value;
        return (
          <Pressable
            key={it.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(it.key)}
            style={{ minWidth: 64, minHeight: 48, paddingHorizontal: centered ? 12 : 0, paddingVertical: 8, alignItems: centered ? 'center' : 'flex-start', justifyContent: 'center' }}
          >
            <Text style={[T.action, { color: on ? C.ink : C.muted }]}>{it.label}</Text>
            <View style={{ width: 18, height: 2, marginTop: 6, backgroundColor: on ? C.focus : 'transparent' }} />
          </Pressable>
        );
      })}
    </View>
  );
}

/** Segmented option chips (3 / 4 / 5). */
export function Chips({ options, value, onChange }: { options: string[]; value: string; onChange: (v: string) => void }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 12 }}>
      {options.map((o) => {
        const on = o === value;
        return (
          <Pressable
            key={o}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o)}
            style={[styles.chip, { backgroundColor: on ? C.ink : C.inactive }]}
          >
            <Text style={[T.action, { color: on ? C.onLight : C.ink }]}>{o}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Mono label on an opaque backing (sits on moving images). */
export function Tag({ text, tone = 'ink', style }: { text: string; tone?: 'ink' | 'muted'; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.tag, style]}>
      <Text style={[T.label, { color: tone === 'ink' ? C.ink : C.muted }]}>{text}</Text>
    </View>
  );
}

/** Finding ring: 36 dp, centred on the exact pixel. Solid = look closer, hollow grey = uncertain. */
export function Ring({ x, y, number, hollow, selected, onPress }: {
  x: number; y: number; number?: number; hollow?: boolean; selected?: boolean; onPress?: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={number ? `Spot ${number}` : 'Spot'}
      hitSlop={10}
      style={{
        position: 'absolute', left: x - 18, top: y - 18, width: 36, height: 36, borderRadius: 18,
        borderWidth: hollow ? 1.5 : 2, borderColor: hollow ? C.muted : C.ink,
        shadowColor: '#000', elevation: 2,
        transform: [{ scale: selected ? 1.15 : 1 }],
      }}
    >
      {!hollow ? <View style={{ position: 'absolute', left: 14, top: 14, width: 4, height: 4, borderRadius: 2, backgroundColor: C.ink }} /> : null}
      {number ? <View style={{ position: 'absolute', left: 40, top: -6 }}><Tag text={String(number)} tone={hollow ? 'muted' : 'ink'} /></View> : null}
    </Pressable>
  );
}

/** Saved (solid) · current (blue with ring) · next (hollow). Advances only on a real capture. */
export function ProgressDots({ total, saved }: { total: number; saved: number }) {
  return (
    <View style={{ flexDirection: 'row' }}>
      {Array.from({ length: total }).map((_, i) => {
        const cur = i === saved;
        const done = i < saved;
        return (
          <View key={i} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
            <View
              style={{
                width: cur ? 16 : 9, height: cur ? 16 : 9, borderRadius: 8,
                backgroundColor: done ? C.ink : cur ? C.brand : C.base,
                borderWidth: cur ? 2 : 1, borderColor: done || cur ? C.ink : C.muted,
              }}
            />
          </View>
        );
      })}
    </View>
  );
}

export function Divider({ style }: { style?: StyleProp<ViewStyle> }) {
  return <View style={[{ height: 1, backgroundColor: C.rule }, style]} />;
}

/** Settings / list row: icon · title (+subtitle) · trailing (value, switch, chevron). */
export function Row({ icon, title, subtitle, subtitleTone = 'muted', trailing, onPress, danger }: {
  icon?: IconName; title: string; subtitle?: string; subtitleTone?: 'muted' | 'focus'; trailing?: ReactNode; onPress?: () => void; danger?: boolean;
}) {
  const body = (
    <View style={styles.row}>
      {icon ? <View style={{ marginRight: 12 }}><Icon name={icon} color={danger ? C.danger : C.muted} /></View> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[T.bodyStrong, danger && { color: C.danger }]}>{title}</Text>
        {subtitle ? <Text style={[T.caption, subtitleTone === 'focus' && { color: C.focus }]}>{subtitle}</Text> : null}
      </View>
      {trailing}
    </View>
  );
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed: p }) => [p && { opacity: 0.7 }]}>
      {body}
    </Pressable>
  ) : body;
}

export function SectionHead({ title, count }: { title: string; count?: number | string }) {
  return (
    <View style={{ flexDirection: 'row', paddingTop: 8, paddingBottom: 4 }}>
      <Text style={[T.caption, { flex: 1 }]}>{title}</Text>
      {count !== undefined ? <Text style={T.mono}>{count}</Text> : null}
    </View>
  );
}

/** 56 dp top bar: left slot · centre title · right slots. */
export function TopBar({ left, title, right }: { left?: ReactNode; title?: string; right?: ReactNode }) {
  return (
    <View style={styles.topbar}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>{left}</View>
      <View style={{ flex: 1, paddingHorizontal: 4 }}>
        {title ? <Text style={T.bodyStrong} numberOfLines={1}>{title}</Text> : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  primary: { height: 52, borderRadius: 26, backgroundColor: C.ink, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' },
  textBtn: { minHeight: 48, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center' },
  iconHit: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  iconFilledHit: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center' },
  iconFilled: { width: 52, height: 52, borderRadius: 26, backgroundColor: C.inactive, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', right: -7, top: -5, fontFamily: F.monoMedium, fontSize: 10, color: C.ink },
  shutter: { width: 76, height: 76, borderRadius: 38, borderWidth: 2, borderColor: C.ink, backgroundColor: C.base, alignItems: 'center', justifyContent: 'center' },
  shutterDisc: { width: 62, height: 62, borderRadius: 31, backgroundColor: C.ink },
  shutterStop: { width: 24, height: 24, borderRadius: 5, backgroundColor: C.ink },
  track: { width: 52, height: 32, borderRadius: 16, justifyContent: 'center', marginLeft: 16 },
  chip: { minWidth: 64, height: 40, paddingHorizontal: 16, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  tag: { backgroundColor: C.base, borderRadius: 4, paddingHorizontal: 8, paddingVertical: 4, alignSelf: 'flex-start' },
  row: { minHeight: 56, paddingVertical: 10, flexDirection: 'row', alignItems: 'center' },
  topbar: { height: 56, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center' },
});

const MODE_ROUTES = { infrared: '/infrared', object: '/scan', room: '/room', wifi: '/wifi' } as const;
export type Mode = keyof typeof MODE_ROUTES;

/** Infrared · Object · Room · Wi-Fi switcher shared by the camera screens. */
export function ModeTabs({ value }: { value: Mode }) {
  // late import keeps controls.tsx free of router side effects at module load
  const { router } = require('expo-router') as typeof import('expo-router');
  return (
    <Tabs
      centered
      value={value}
      onChange={(k) => k !== value && router.replace(MODE_ROUTES[k as Mode])}
      items={[{ key: 'infrared', label: 'Infrared' }, { key: 'object', label: 'Object' }, { key: 'room', label: 'Room' }, { key: 'wifi', label: 'Wi-Fi' }]}
    />
  );
}
