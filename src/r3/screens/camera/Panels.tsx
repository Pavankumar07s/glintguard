import { Image, StyleSheet, View } from 'react-native';

import type { DeviceStateInfo } from '@glint';

import { BEFORE, CAMERA, CLOSE_UP, COMMON, FIND, HAND, LEAVE } from '../../data/copy';
import { type Machine, spotsDone } from '../../data/scanMachine';
import type { Find } from '../../data/types';
import { ActionTiles, CompareSlider, Hairline, MainButton, PanelHeader, StateBadge, Txt, ValueRow } from '../../parts';
import { thingIn } from '../../photoMath';
import { answerWords, type CloseUpAnswer } from '../../scan/closeUp';
import { K, S } from '../../tokens';

/** 24. What could stop the scan halfway; or why it can't run at all. */
export function BeforePanel({ machine, device, onOne, onAll, onHand, onClose }: {
  machine: Machine; device: DeviceStateInfo; onOne: () => void; onAll: () => void; onHand: () => void; onClose: () => void;
}) {
  const has = (i: Machine['issues'][number]) => machine.issues.includes(i);
  const never = has('torch') || has('gyro');
  const could = machine.issues.length;
  const rows = [
    ...(has('battery') ? [{ title: BEFORE.battery(device.battery), text: BEFORE.batteryText }] : []),
    ...(has('space') ? [{ title: BEFORE.space(`${Math.max(0, Math.floor(device.freeBytes / 1e6))} MB`), text: BEFORE.spaceText }] : []),
    ...(has('gyro') ? [{ title: CAMERA.modes.room, text: BEFORE.gyroNone }] : []),
    { title: BEFORE.torch, text: device.torch ? BEFORE.torchReady : BEFORE.torchNone },
  ];
  return (
    <View>
      <PanelHeader title={BEFORE.title} sub={never ? undefined : BEFORE.sub(could)} onClose={onClose} />
      <View style={styles.text}>
        {rows.map((r, i) => (
          <View key={r.title}>
            {i > 0 ? <Hairline /> : null}
            <View accessible style={styles.before}>
              <Txt t="rowTitle" style={styles.beforeTitle}>{r.title}</Txt>
              <Txt t="detail" color={K.text2}>{r.text}</Txt>
            </View>
          </View>
        ))}
      </View>
      <View style={styles.actions}>
        {!never ? (
          <ActionTiles items={[
            { key: 'one', label: BEFORE.one, icon: 'scan', onPress: onOne },
            { key: 'all', label: BEFORE.all, icon: 'check', onPress: onAll },
          ]} />
        ) : has('gyro') && !has('torch') ? (
          // One thing at a time needs no sense of direction
          <MainButton label={HAND.title} onPress={onHand} />
        ) : <MainButton label={COMMON.close} tone="tile" onPress={onClose} />}
      </View>
    </View>
  );
}

/** 43. Discard has no undo, so it is last and red. `asBefore`: only one spot of an earlier scan is being finished, and that scan stays. */
export function LeavePanel({ machine: scan, onKeep, onLater, onDiscard, asBefore }: {
  machine: Machine; onKeep: () => void; onLater: () => void; onDiscard: () => void; asBefore?: boolean;
}) {
  // The last turn may still be analysed: what it will bring is known already
  const machine = scan.soon?.machine ?? scan;
  return (
    <View>
      <PanelHeader title={LEAVE.title} sub={LEAVE.text(spotsDone(machine), machine.visits.filter((v) => v.state === 'todo').length)} onClose={onKeep} />
      <View style={styles.actions}>
        <ActionTiles equal items={[
          { key: 'keep', label: LEAVE.keep, icon: 'scan', onPress: onKeep },
          { key: 'later', label: LEAVE.later, icon: 'save', onPress: onLater },
          asBefore
            ? { key: 'before', label: LEAVE.asBefore, icon: 'back', sound: 'off', onPress: onDiscard }
            : { key: 'discard', label: LEAVE.discard, icon: 'trash', danger: true, sound: 'off', onPress: onDiscard },
        ]} />
      </View>
    </View>
  );
}

/** The answer of a close-up: its words, the two real photos, and what to do next. */
export function AnswerPanel({ answer, find, onAgain, onDone, onLabel }: {
  answer: CloseUpAnswer; find: Find | null; onAgain: () => void; onDone: () => void;
  /** only while test scans are saved (Settings, Developer) */
  onLabel?: () => void;
}) {
  const { title, text, state } = answerWords(answer, find);
  const photo = (kind: string) => answer.glint?.photos.find((p) => p.kind === kind)?.uri;
  const [on, off] = [photo('torchOn'), photo('torchOff')];
  return (
    <View>
      <PanelHeader title={title} sub={find?.label} subColor={K.text2} onClose={onDone} />
      <View style={styles.body}>
        {on && off ? (
          <CompareSlider on={{ uri: on }} off={{ uri: off }} name={find?.label} thing={thingIn(answer.glint?.cropAt)} />
        ) : answer.analysis.overview ? (
          <Image source={{ uri: answer.analysis.overview }} style={styles.wide} resizeMode="cover" accessible accessibilityLabel={CLOSE_UP.photo} />
        ) : null}
        {text ? (
          <View style={styles.verdict}>
            {state ? <StateBadge state={state} size={20} /> : null}
            <Txt t="detail" color={K.text2} style={styles.verdictText}>{text}</Txt>
          </View>
        ) : null}
        {!answer.saved ? <Txt t="detail" color={K.amberText} style={styles.verdict}>{COMMON.notSaved}</Txt> : null}
      </View>
      <View style={styles.actions}>
        <ActionTiles noLead={answer.glint !== null} items={[
          { key: 'again', label: FIND.again, icon: 'again', onPress: onAgain },
          { key: 'done', label: COMMON.done, icon: 'check', onPress: onDone },
        ]} />
      </View>
      {onLabel ? <ValueRow title="Label for testing" opens="page" onPress={onLabel} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  text: { paddingHorizontal: 20 },
  before: { paddingTop: 8, paddingBottom: 14 },
  beforeTitle: { lineHeight: 21, marginBottom: 2 },
  actions: { paddingHorizontal: S.side, paddingTop: 4 },
  body: { paddingHorizontal: S.side, gap: 12, paddingBottom: 14 },
  wide: { height: 196, borderRadius: 24, backgroundColor: '#0C0D0E' },
  verdict: { flexDirection: 'row', gap: 10, paddingHorizontal: 4 },
  verdictText: { flex: 1 },
});
