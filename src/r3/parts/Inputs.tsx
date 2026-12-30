import { type ReactNode, useEffect, useState } from 'react';
import { Animated, type StyleProp, StyleSheet, TextInput, type TextInputProps, View, type ViewStyle } from 'react-native';

import { useSpring, useSpringTo } from '../springs';
import { type FxName, K, Z } from '../tokens';
import { SOLID } from './Glass';
import { Icon, type IconName } from './Icon';
import { Press } from './Press';
import { MAX_TEXT_SCALE, Txt, TXT_TYPES } from './Txt';

/** One line of text, 50 high, round. */
export function Field({ label, value, onChange, placeholder, icon, max = 40, style, ...rest }: {
  /** For TalkBack. */
  label: string;
  value: string; onChange: (text: string) => void; placeholder?: string; icon?: IconName;
  /** Longest text, in letters. */
  max?: number;
  style?: StyleProp<ViewStyle>;
} & Pick<TextInputProps, 'autoFocus' | 'onSubmitEditing' | 'returnKeyType' | 'autoCapitalize' | 'secureTextEntry' | 'keyboardType' | 'onFocus' | 'onBlur'>) {
  return (
    <View style={[styles.field, style]}>
      {icon ? <Icon name={icon} size={21} stroke={2} color="rgba(255,255,255,0.7)" /> : null}
      <TextInput
        {...rest}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={K.text2}
        selectionColor={K.green}
        cursorColor={K.green}
        maxLength={max}
        maxFontSizeMultiplier={MAX_TEXT_SCALE}
        autoCorrect={false}
        style={[TXT_TYPES.settingsRow, styles.input]}
      />
      {value ? (
        <Press label="Clear" sound="tick" onPress={() => onChange('')} style={styles.clear}>
          <Icon name="close" size={16} stroke={2.4} color="rgba(255,255,255,0.7)" />
        </Press>
      ) : null}
    </View>
  );
}

/** `on` given: a choice that stays green. Left out: a suggestion to tap. `camera`: the dark kind over the picture. */
export function Chip({ label, on, onPress, disabled, camera, sound = 'detent' }: {
  label: string; on?: boolean; onPress: () => void; disabled?: boolean; camera?: boolean; sound?: FxName | null;
}) {
  return (
    <Press
      label={label} role={on === undefined ? 'button' : 'checkbox'} state={on === undefined ? undefined : { checked: on }}
      sound={sound} onPress={onPress} disabled={disabled} hitSlop={{ top: 2, bottom: 2 }}
      style={[styles.chip, camera && styles.chipCamera, on ? styles.chipOn : null]}
    >
      <Txt t="chip" color={on ? K.mint : 'rgba(255,255,255,0.86)'}>{label}</Txt>
    </Press>
  );
}

/** Chips in rows, wrapping. */
export function Chips({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.chips, style]}>{children}</View>;
}

export type Step = { key: string; title: string; sub?: string; done: boolean };

/** Steps to tick off. The first one not done is bright and shows its second line; any can be ticked in any order. */
export function StepList({ steps, onToggle }: { steps: Step[]; onToggle: (key: string, done: boolean) => void }) {
  const current = steps.find((s) => !s.done)?.key;
  return (
    <View>
      {steps.map((s) => <StepRow key={s.key} step={s} current={s.key === current} onToggle={onToggle} />)}
    </View>
  );
}

function StepRow({ step, current, onToggle }: { step: Step; current: boolean; onToggle: (key: string, done: boolean) => void }) {
  const tick = useSpringTo(step.done ? 1 : 0, 'w_voice');
  const [subH, setSubH] = useState(0);
  const open = current && !!step.sub ? subH + 6 : 0;
  const room = useSpring(0, 'pnH', { native: false }); // height: not for the native driver
  useEffect(() => {
    if (room.target() !== open) room.to(open);
  }, [open, room]);
  const color = step.done ? K.text2 : current ? K.text : 'rgba(255,255,255,0.72)';
  return (
    <Press
      label={current && step.sub ? `${step.title}. ${step.sub}` : step.title} role="checkbox" state={{ checked: step.done }}
      sound={step.done ? 'off' : 'on'} inList small={0.98} onPress={() => onToggle(step.key, !step.done)} style={styles.step}
    >
      <View style={[styles.box, { borderColor: step.done ? K.green : current ? '#FFFFFF' : 'rgba(255,255,255,0.4)' }]}>
        <Animated.View style={[styles.boxFill, { opacity: tick.value.interpolate({ inputRange: [0, 0.4], outputRange: [0, 1], extrapolate: 'clamp' }), transform: [{ scale: tick.value }] }]}>
          <Icon name="check" size={16} stroke={3} color={K.onGreen} />
        </Animated.View>
      </View>
      <View style={styles.stepWords}>
        <Txt t="step" color={color}>{step.title}</Txt>
        {step.sub ? (
          <Animated.View style={{ height: room.value, overflow: 'hidden' }}>
            <View style={styles.sub} onLayout={(e) => setSubH(Math.ceil(e.nativeEvent.layout.height))}>
              <Txt t="detail" color={K.text2}>{step.sub}</Txt>
            </View>
          </Animated.View>
        ) : null}
      </View>
    </Press>
  );
}

const styles = StyleSheet.create({
  field: {
    minHeight: 50, borderRadius: 25, backgroundColor: 'rgba(255,255,255,0.10)', flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingLeft: 18, paddingRight: 4,
  },
  input: { flex: 1, minHeight: 48, color: K.text, paddingVertical: 8, paddingHorizontal: 0, lineHeight: undefined, includeFontPadding: false },
  clear: { width: Z.minTouch, height: Z.minTouch, alignItems: 'center', justifyContent: 'center' },
  chip: {
    minHeight: 44, borderRadius: 22, paddingHorizontal: 16.5, paddingVertical: 8, justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.07)',
    borderWidth: 1.5, borderColor: 'transparent',
  },
  chipCamera: { minHeight: 46, borderRadius: 23, paddingHorizontal: 21.5, backgroundColor: SOLID.panel, borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.22)' },
  chipOn: { backgroundColor: 'rgba(46,229,146,0.18)', borderColor: K.green },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  step: { flexDirection: 'row', gap: 14, minHeight: Z.minTouch, paddingHorizontal: 20, paddingVertical: 11 },
  stepWords: { flex: 1, minWidth: 0, paddingTop: 2 },
  box: { width: 26, height: 26, borderRadius: 13, borderWidth: 2 },
  boxFill: { position: 'absolute', left: -2, top: -2, width: 26, height: 26, borderRadius: 13, backgroundColor: K.green, alignItems: 'center', justifyContent: 'center' },
  sub: { position: 'absolute', left: 0, right: 0, top: 0, paddingTop: 1 },
});
