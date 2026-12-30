import { Animated, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { useSpringTo } from '../springs';
import { K, Z } from '../tokens';
import { Icon, type IconName } from './Icon';
import { Press } from './Press';

export type FindState = 'likely' | 'confirmed' | 'unsure' | 'fine' | 'unseen' | 'unfinished' | 'nothing';

/** Colour is never the only sign: every state also has its own icon and words. */
export const STATES: Record<FindState, { words: string; color: string; ink: string; textColor: string; sign: IconName }> = {
  likely: { words: 'Likely a camera', color: K.orange, ink: K.onOrange, textColor: K.orangeText, sign: 'sign-likely' },
  confirmed: { words: 'Confirmed camera', color: K.orange, ink: K.onOrange, textColor: K.orangeText, sign: 'sign-likely' },
  unsure: { words: 'Not sure', color: K.amber, ink: K.onAmber, textColor: K.amberText, sign: 'sign-unsure' },
  // Grey, not green: that nothing shone back says nothing about what it is
  fine: { words: 'No lens seen', color: K.text2, ink: K.onGreen, textColor: K.text2, sign: 'sign-fine' },
  unseen: { words: 'Not seen yet', color: 'rgba(20,24,22,0.7)', ink: K.green, textColor: K.mint, sign: 'sign-unseen' },
  unfinished: { words: 'Unfinished scan', color: K.amber, ink: K.onAmber, textColor: K.amberText, sign: 'sign-unfinished' },
  /** a room or a place: scanned, and nothing was found. An empty ring, no tick */
  nothing: { words: 'Nothing found', color: 'rgba(255,255,255,0.16)', ink: K.text, textColor: K.text2, sign: 'sign-nothing' },
};

/** 32 dp for finds, 27 for the rest, a 13 dp dot where no lens was seen: the sizes in the screen pictures. */
const DISC: Record<FindState, number> = { likely: 32, confirmed: 32, unsure: 27, fine: 13, unseen: 27, unfinished: 27, nothing: 27 };

/** A marker on the room picture. (x, y) is its middle in its parent; leave them out to place it with a parent. */
export function Marker({ state, name, said, onPress, selected, drawn = true, x, y }: {
  /** `said`: spoken in place of the words of the state, for what the person decided */
  state: FindState; name: string; said?: string; onPress: () => void; selected?: boolean;
  /** false: the room picture draws the sign itself, and this is only what is touched and spoken */
  drawn?: boolean; x?: number; y?: number;
}) {
  const grow = useSpringTo(selected ? 1.3 : 1, 'mnu');
  const area = state === 'likely' || state === 'confirmed' ? 53 : Z.minTouch;
  return (
    <Press
      label={`${name}, ${said ?? STATES[state].words}`}
      onPress={onPress}
      sound="detent"
      small={0.88}
      state={{ selected: !!selected }}
      style={[styles.area, { width: area, height: area }, x !== undefined && y !== undefined && { position: 'absolute', left: x - area / 2, top: y - area / 2 }]}
    >
      {drawn ? (
        <Animated.View style={{ transform: [{ scale: grow.value }] }}>
          <MarkerDisc state={state} />
        </Animated.View>
      ) : null}
    </Press>
  );
}

function MarkerDisc({ state }: { state: FindState }) {
  const s = STATES[state];
  const d = DISC[state];
  if (state === 'unseen') {
    return (
      <View style={[styles.area, { width: d, height: d }]}>
        <Svg width={d} height={d} style={StyleSheet.absoluteFill}>
          <Circle cx={d / 2} cy={d / 2} r={d / 2 - 1} fill={s.color} stroke={K.green} strokeWidth={1.5} strokeDasharray={[4, 3]} />
        </Svg>
        <Icon name={s.sign} size={18} color={s.ink} />
      </View>
    );
  }
  return (
    <View style={[styles.area, styles.disc, { width: d, height: d, borderRadius: d / 2, backgroundColor: s.color }]}>
      {state === 'fine' ? null : <Icon name={s.sign} size={(d * 2) / 3} color={s.ink} />}
    </View>
  );
}

/** The small round sign beside words in lists and cards. */
export function StateBadge({ state, size = 18 }: { state: FindState; size?: number }) {
  const s = STATES[state];
  return (
    <View style={[styles.area, { width: size, height: size, borderRadius: size / 2, backgroundColor: state === 'unseen' ? 'rgba(255,255,255,0.16)' : s.color }]}>
      <Icon name={s.sign} size={size * 0.72} stroke={2.6} color={state === 'unseen' ? K.text : s.ink} />
    </View>
  );
}

const styles = StyleSheet.create({
  area: { alignItems: 'center', justifyContent: 'center' },
  disc: { borderWidth: 2.5, borderColor: '#FFFFFF', boxShadow: '0 3px 10px rgba(0,0,0,0.35)' },
});
