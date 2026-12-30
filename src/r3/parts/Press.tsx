import { type ReactNode, type Ref } from 'react';
import {
  type AccessibilityRole, type AccessibilityState, Animated, type HostInstance, type Insets, Pressable, type StyleProp,
  type ViewStyle,
} from 'react-native';

import { fx } from '../fx';
import { useSpring } from '../springs';
import { type FxName } from '../tokens';

export type PressProps = {
  /** What TalkBack says. */
  label: string;
  onPress?: () => void;
  hint?: string;
  role?: AccessibilityRole;
  state?: AccessibilityState;
  /** Event fired as the finger lands. null for none. */
  sound?: FxName | null;
  /** In a list, wait for a real press: a finger that lands to scroll must not click. */
  inList?: boolean;
  /** Size while pressed. 1 for rows, which light up instead. */
  small?: number;
  disabled?: boolean;
  /** Grows the touch area without changing the look. */
  hitSlop?: Insets | number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode | ((pressed: boolean) => ReactNode);
  ref?: Ref<HostInstance>;
  /** For parts that move with the press, such as the logo in the Scan button. */
  onDown?: (down: boolean) => void;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Every button: shrinks to 96% while pressed, springs back, clicks. */
export function Press({
  label, onPress, hint, role = 'button', state, sound = 'tap', inList, small = 0.96, disabled, hitSlop, style, children, ref, onDown,
}: PressProps) {
  const scale = useSpring(1, 'w_voice');
  return (
    <AnimatedPressable
      ref={ref}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled, ...state }}
      disabled={disabled}
      hitSlop={hitSlop}
      onPressIn={() => {
        scale.to(small);
        if (sound && !inList) fx(sound);
        onDown?.(true);
      }}
      onPressOut={() => {
        scale.to(1);
        onDown?.(false);
      }}
      onPress={() => {
        if (sound && inList) fx(sound);
        onPress?.();
      }}
      style={[style, disabled && { opacity: 0.4 }, { transform: [{ scale: scale.value }] }]}
    >
      {typeof children === 'function' ? ({ pressed }: { pressed: boolean }) => children(pressed) : children}
    </AnimatedPressable>
  );
}
