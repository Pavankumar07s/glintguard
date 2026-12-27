import { useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { fx } from '../fx';
import { clamp } from '../springMath';
import { type Live, read, useFrames } from '../springs';
import { K, Z } from '../tokens';
import { Icon } from './Icon';
import { Press } from './Press';
import { Txt } from './Txt';

const N = 64;
const PAD = 4;

/** Heights when there is no recording of them: an even texture, so it doesn't pretend to show something. */
const PLAIN = Array.from({ length: N }, (_, i) => 0.5 + 0.12 * Math.sin(i * 1.9));

/**
 * The replay strip: play button, bars, a white line at `position` (0..1), orange dots at finds. Drag to move through the
 * scan.
 */
export function WaveBar({ position, playing, onPlay, onSeek, time, finds = [], levels, title = 'Replay the scan', now, value }: {
  position: Live<number>; playing: boolean; onPlay: () => void; onSeek: (position: number) => void;
  /** Length of the scan, "0:42". */
  time?: string;
  /** When finds were seen, 0..1 of the scan; orange, or in the colour of the find. */
  finds?: readonly (number | { at: number; color: string })[];
  /** Something measured over the scan, 0..1 (for example turning speed), any length. */
  levels?: ArrayLike<number>;
  title?: string;
  /** Instead of the title while something else than the whole scan is shown: "Beside the bed". */
  now?: string;
  /** What TalkBack says for the place in the scan. Left out: percent. */
  value?: string;
}) {
  const [width, setWidth] = useState(0);
  const live = useRef({ width: 0, from: 0, step: -1, onSeek });
  useEffect(() => {
    live.current.width = width;
    live.current.onSeek = onSeek;
  });
  const [pan] = useState(() => {
    const put = (x: number) => {
      const s = live.current;
      const at = clamp((x - PAD) / Math.max(1, s.width - 2 * PAD));
      const step = Math.floor(at * N);
      if (step !== s.step) {
        s.step = step;
        fx('tick');
      }
      s.onSeek(at);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        live.current.from = e.nativeEvent.locationX;
        put(live.current.from);
      },
      onPanResponderMove: (_, g) => put(live.current.from + g.dx),
      onPanResponderRelease: () => fx('up'),
      onPanResponderTerminationRequest: (_, g) => Math.abs(g.dx) < 8, // let the panel take an upward drag
    });
  });
  const percent = Math.round(clamp(read(position)) * 100);
  return (
    <View>
      <View style={styles.top}>
        <Txt t="hint" color={K.text2} style={styles.title}>{now ?? title}</Txt>
        {time ? <Txt t="hint" color={K.text2}>{time}</Txt> : null}
      </View>
      <View style={styles.bar}>
        <Press label={playing ? 'Pause' : title} onPress={onPlay} style={styles.play}>
          <Icon name={playing ? 'pause' : 'play'} size={20} stroke={2.2} />
        </Press>
        <View
          {...pan.panHandlers}
          style={styles.strip}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={title}
          accessibilityValue={{ min: 0, max: 100, now: percent, text: value ?? `${percent}%` }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => onSeek(clamp(read(position) + (e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1)))}
        >
          {width > 0 ? <Bars width={width} position={position} playing={playing} finds={finds} levels={levels} /> : null}
        </View>
      </View>
    </View>
  );
}

function Bars({ width, position, playing, finds, levels }: {
  width: number; position: Live<number>; playing: boolean; finds: readonly (number | { at: number; color: string })[]; levels?: ArrayLike<number>;
}) {
  useFrames(playing && typeof position === 'function', 30);
  const at = clamp(read(position));
  const span = width - 2 * PAD;
  const bars = useMemo(() => Array.from({ length: N }, (_, i) => {
    const level = levels && levels.length > 0 ? clamp(levels[Math.min(levels.length - 1, Math.floor((i / N) * levels.length))]) : PLAIN[i];
    const half = 3 + 8 * level;
    return `M${(PAD + ((i + 0.5) / N) * span).toFixed(1)} ${(21 - half).toFixed(1)}v${(half * 2).toFixed(1)}`;
  }), [levels, span]);
  const cut = Math.round(at * N);
  return (
    <Svg width={width} height={42} fill="none" strokeWidth={2.2} strokeLinecap="round" pointerEvents="none">
      {cut < N ? <Path d={bars.slice(cut).join('')} stroke="rgba(255,255,255,0.24)" /> : null}
      {cut > 0 ? <Path d={bars.slice(0, cut).join('')} stroke={K.green} /> : null}
      {finds.map((f, i) => <Circle key={i} cx={PAD + clamp(typeof f === 'number' ? f : f.at) * span} cy={4} r={3} fill={typeof f === 'number' ? K.orange : f.color} />)}
      <Path d={`M${PAD + at * span} 7v28`} stroke="#FFFFFF" strokeWidth={3} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  title: { flexShrink: 1 },
  top: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingHorizontal: 20 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 10, paddingRight: 20 },
  play: { width: Z.minTouch, height: Z.minTouch, alignItems: 'center', justifyContent: 'center' },
  strip: { flex: 1, height: Z.minTouch, justifyContent: 'center' },
});
