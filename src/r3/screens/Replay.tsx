import { useEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';

import { REPLAY, SPOT_BY_KEY } from '../data/copy';
import { createPlayer, frameOf, lengthText, nextStop, type Player, playMs, type Replay, replayOf, stepAt } from '../data/replay';
import type { PlaceRecord } from '../data/types';
import { fx } from '../fx';
import { STATES, WaveBar } from '../parts';
import { RoomStage, type RoomStageProps, replayStage, useInFront } from '../shell';
import { useFrames, useReducedMotion } from '../springs';

export type ReplayControl = { replay: Replay; player: Player };

const clock = () => performance.now();
const after = (ms: number, run: () => void) => {
  const t = setTimeout(run, ms);
  return () => clearTimeout(t);
};

/**
 * "Replay the scan" of one room, for its stage and its bar. Null = its scan can't be replayed: it is from before the order of
 * directions was kept. `shown` false (another panel, another page): back to the whole scan, and nothing runs.
 */
export function useReplay(rec: PlaceRecord | null, roomId: string, shown: boolean): ReplayControl | null {
  const inFront = useInFront();
  const replay = useMemo(() => (rec ? replayOf(rec, roomId) : null), [rec, roomId]);
  const control = useMemo(() => (replay
    ? { replay, player: createPlayer({ ms: playMs(replay), now: clock, after, ended: () => fx('done') }) } : null), [replay]);
  const on = shown && inFront;
  useEffect(() => {
    if (!on) control?.player.reset();
    return () => control?.player.reset();
  }, [control, on]);
  return control;
}

const NONE = { subscribe: () => () => {}, playing: () => false, position: () => 1 };

/** The room, at the moment of the replay. */
export function ReplayStage({ control, ...props }: RoomStageProps & { control: ReplayControl | null }) {
  const p = control?.player ?? NONE;
  const playing = useSyncExternalStore(p.subscribe, p.playing);
  const still = useSyncExternalStore(p.subscribe, () => (p.playing() ? -1 : p.position()));
  useFrames(playing, 20);
  const position = playing ? p.position() : still;
  const step = control && position < 1 ? stepAt(control.replay, position) : null;
  // One step can last many frames: the room is only drawn again for the next one
  const at = useMemo(() => (control && step !== null ? replayStage(props.stage, control.replay.scanId, frameOf(control.replay, step)) : null), [control, props.stage, step]);
  return <RoomStage {...props} stage={at?.stage ?? props.stage} replay={at} />;
}

/** The strip under the room's name (052). With "Remove animations" the button shows spot after spot, without playing. */
export function ReplayBar({ control: { replay, player } }: { control: ReplayControl }) {
  const calm = useReducedMotion();
  const playing = useSyncExternalStore(player.subscribe, player.playing);
  const still = useSyncExternalStore(player.subscribe, () => (player.playing() ? -1 : player.position()));
  const [, tick] = useReducer((n: number) => n + 1, 0); // the clock, a few times a second
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(tick, 200);
    return () => clearInterval(t);
  }, [playing]);
  const position = playing ? player.position() : still;
  const whole = position >= 1;
  const spot = SPOT_BY_KEY[replay.steps[stepAt(replay, position)].spot].name;
  const finds = useMemo(() => replay.finds.filter((f) => f.state !== 'fine').map((f) => ({ at: f.at, color: STATES[f.state].color })), [replay]);
  const length = lengthText(replay.ms);
  const time = whole ? length : lengthText(position * replay.ms);
  return (
    <View style={styles.bar}>
      <WaveBar
        title={REPLAY.title} now={whole ? undefined : spot} time={time} value={REPLAY.at(spot, time)}
        position={playing ? player.position : position} playing={playing} finds={finds} levels={replay.levels}
        onPlay={() => (calm ? player.seek(nextStop(replay, player.position())) : player.toggle())} onSeek={player.seek}
      />
    </View>
  );
}

const styles = StyleSheet.create({ bar: { paddingBottom: 8 } });
