import { Animated, StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { voicePath } from '../liquid';
import { clamp } from '../springMath';
import { fadeOf, type Live, read, type Spring, useFrames, usePresence, useReducedMotion, useSpringTo } from '../springs';
import { K, Z } from '../tokens';
import { Press } from './Press';

export type VoiceState = 'quiet' | 'listen' | 'think' | 'talk';

const BOX = 176; // the drops fly past the ring

/** The green liquid voice shape. Decoration: the words beside it say the same. */
export function VoiceShape({ voice = 'quiet', level, size = 34 }: {
  voice?: VoiceState;
  /** Sound level 0..1, read every frame. Without one it moves gently. */
  level?: Live<number>;
  size?: number;
}) {
  const still = useReducedMotion();
  const t = useFrames(!still, 30);
  const listen = useSpringTo(voice === 'listen' ? 1 : 0, 'sl');
  const talk = useSpringTo(voice === 'talk' ? 1 : 0, 'st_');
  const think = useSpringTo(voice === 'think' ? 1 : 0, 'sk');
  const loud = level !== undefined ? read(level) : voice === 'quiet' ? 0 : 0.35 + 0.25 * Math.sin(t * 7);
  const d = voicePath(still ? 0.7 : t + 0.7, {
    listen: clamp(listen.now().x), talk: clamp(talk.now().x), think: clamp(think.now().x), level: clamp(loud),
  }, size);
  const half = (BOX * size) / 68;
  return (
    <Svg width={half * 2} height={half * 2} viewBox={`${-half} ${-half} ${half * 2} ${half * 2}`}>
      <Path d={d} fill={K.green} />
    </Svg>
  );
}

const SIGN = { paused: 'M13 9.5l12 8.5-12 8.5z', stop: 'M12.5 12.5h11v11h-11z' };

/**
 * `ready`: a white disc. `scan`: the liquid voice shape in the ring. `paused` and `stop`: a sign in the ring.
 * `progress` (0..1, only from real work) closes a green ring round it.
 */
export function Shutter({ mode, label, onPress, voice, level, progress, disabled }: {
  mode: 'ready' | 'scan' | 'paused' | 'stop'; label: string; onPress: () => void; voice?: VoiceState; level?: Live<number>;
  progress?: number; disabled?: boolean;
}) {
  const ready = useSpringTo(mode === 'ready' ? 1 : 0, 'pv');
  const [liquid, hasLiquid] = usePresence(mode === 'scan', 'pv');
  const grow = (s: Spring) => s.value.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });
  return (
    <Press label={label} onPress={onPress} disabled={disabled} sound={mode === 'ready' ? 'shutter' : 'tap'} small={0.92} style={styles.area}>
      {hasLiquid ? (
        <Animated.View pointerEvents="none" style={[styles.liquid, { opacity: fadeOf(liquid), transform: [{ scale: grow(liquid) }] }]}>
          <VoiceShape voice={voice} level={level} />
        </Animated.View>
      ) : null}
      <Animated.View style={[styles.disc, { opacity: fadeOf(ready), transform: [{ scale: grow(ready) }] }]} />
      <Svg width={Z.shutter} height={Z.shutter} viewBox="0 0 72 72" style={StyleSheet.absoluteFill}>
        <Circle cx={36} cy={36} r={34.5} fill="none" stroke="#FFFFFF" strokeWidth={3} />
        {mode === 'paused' || mode === 'stop' ? (
          <Path transform="translate(18 18)" d={SIGN[mode]} fill="#FFFFFF" stroke="#FFFFFF" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
        ) : null}
      </Svg>
      {progress !== undefined ? (
        <View pointerEvents="none" style={styles.progress}>
          <ProgressRing value={progress} />
        </View>
      ) : null}
    </Press>
  );
}

/** 92 across, green on a faint track. */
export function ProgressRing({ value, size = 92 }: { value: number; size?: number }) {
  const round = 2 * Math.PI * 42;
  return (
    <Svg width={size} height={size} viewBox="0 0 92 92" fill="none" strokeWidth={4}>
      <Circle cx={46} cy={46} r={42} stroke="rgba(255,255,255,0.18)" />
      <Circle
        cx={46} cy={46} r={42} stroke={K.green} strokeLinecap="round" transform="rotate(-90 46 46)"
        strokeDasharray={[round, round]} strokeDashoffset={round * (1 - clamp(value))}
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  area: { width: Z.shutter, height: Z.shutter, alignItems: 'center', justifyContent: 'center' },
  liquid: { position: 'absolute', left: (Z.shutter - BOX) / 2, top: (Z.shutter - BOX) / 2, width: BOX, height: BOX },
  disc: { width: 59, height: 59, borderRadius: 30, backgroundColor: '#FFFFFF' },
  progress: { position: 'absolute', left: (Z.shutter - 92) / 2, top: (Z.shutter - 92) / 2 },
});
