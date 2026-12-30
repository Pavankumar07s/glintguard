import { StyleSheet, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect } from 'react-native-svg';

import { FLOOR } from '../data/copy';
import { type Aim, arcPath, onArc, tiltOf } from '../scan/tilt';
import { useFrames } from '../springs';
import { K } from '../tokens';
import { Txt } from './Txt';

const W = 148;
const H = 132;
/** The phone, seen from the side: here it turns, and from here it looks. */
const X = 34;
const Y = 28;
const R = 88;

/**
 * The floor turn: the phone from the side, tilting as it is held, and the part of the arc it has to look at. Green = every photo reaches the floor
 * under the feet. `elevation`: of the camera now, over the horizon; null = not known, then there is nothing to see. The words are also spoken, so a screen reader skips it.
 */
export function TiltGuide({ elevation, aim }: { elevation: () => number | null; aim: Aim }) {
  useFrames(true, 30);
  const now = elevation();
  if (now === null) return null;
  const { down, missing } = tiltOf(now, aim);
  const right = missing === 0;
  const color = right ? K.green : '#FFFFFF';
  const [ex, ey] = onArc(X, Y, R, down);
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={[styles.box, right && styles.right]}>
      <Svg width={W} height={H} fill="none">
        <Path d={arcPath(X, Y, R, 0, 90)} stroke="rgba(255,255,255,0.28)" strokeWidth={3} strokeLinecap="round" />
        <Path d={arcPath(X, Y, R, aim[0], aim[1])} stroke={K.green} strokeWidth={right ? 12 : 9} strokeLinecap="round" />
        <Line x1={X} y1={Y} x2={ex} y2={ey} stroke={color} strokeWidth={2} strokeDasharray={right ? undefined : [4, 5]} />
        <G transform={`rotate(${down.toFixed(1)} ${X} ${Y})`}>
          <Rect x={X - 5} y={Y - 23} width={10} height={46} rx={4} fill={color} />
        </G>
        <Circle cx={ex} cy={ey} r={right ? 5 : 7} fill={right ? K.onGreen : '#FFFFFF'} />
      </Svg>
      <Txt t="chip" center color={right ? K.green : '#FFFFFF'}>{right ? FLOOR.angle : missing > 0 ? FLOOR.down(missing) : FLOOR.up(-missing)}</Txt>
      {right ? <Txt t="hint" center color="#FFFFFF">{FLOOR.go}</Txt> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignSelf: 'center', alignItems: 'center', width: W + 32, paddingTop: 14, paddingBottom: 12, borderRadius: 28, backgroundColor: 'rgba(5,8,7,0.62)' },
  // it is held right: what they turn past matters more now
  right: { opacity: 0.8 },
});
