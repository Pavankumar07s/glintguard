import { StyleSheet, View } from 'react-native';

import { GAP, HISTORY, RESULT, ROOM, STATUS } from '../data/copy';
import { historyWhen, isComparable } from '../data';
import { canFinish, type Gap } from '../data/gaps';
import { type Compared, compareScans, scanLines } from '../data/history';
import { findView } from '../data/records';
import type { Find, PlaceRecord, Room } from '../data/types';
import { foundNothing } from '../data/verdict';
import { type Action, ActionTiles, Group, PanelHeader, Txt, useTextScale } from '../parts';
import { K, R, S } from '../tokens';
import { PhotoThumb, TONE } from './common';

/** "yesterday", "tonight", "12 Dec": the day of historyWhen() inside a sentence. */
export function dayWords(when: string): string {
  const day = when.split(',')[0];
  return /^\d/.test(day) ? day : day.toLowerCase();
}

type Card = { title: string; text: string; tone: 'orange' | 'grey'; find: Find | null };

/** What may be said about the newest two scans. Several things can be true at once; what was only marked now comes first. */
function cardsOf(c: Compared): Card[] {
  if (!c.matched) return [{ title: HISTORY.noMatch, text: HISTORY.noMatchText, tone: 'grey', find: null }];
  const { onlyNow, onlyBefore, both, unclear } = c;
  const cards: Card[] = [];
  if (onlyNow.length > 0) {
    cards.push({
      title: HISTORY.onlyNow, text: onlyNow.length === 1 ? HISTORY.onlyNowOne(onlyNow[0].label) : HISTORY.onlyNowMany(onlyNow.length),
      tone: 'orange', find: onlyNow[0],
    });
  }
  if (onlyBefore.length > 0) {
    cards.push({
      title: HISTORY.onlyBefore, text: onlyBefore.length === 1 ? HISTORY.onlyBeforeOne(onlyBefore[0].label) : HISTORY.onlyBeforeMany(onlyBefore.length),
      tone: 'grey', find: null,
    });
  }
  if (both > 0) cards.push({ title: HISTORY.both(both), text: HISTORY.bothText, tone: 'grey', find: null });
  if (unclear > 0) {
    const text = HISTORY.unclear(unclear);
    const last = cards.at(-1);
    if (last) last.text += ` ${text}`;
    else cards.push({ title: HISTORY.noMatch, text, tone: 'grey', find: null });
  }
  return cards;
}

/** 023. Every scan of the room with what it found, and what can be said about the newest two. */
export function HistoryPanel({ rec, room, now, onSee, onScan, onBack }: {
  rec: PlaceRecord; room: Room; now: number; onSee: (findId: string) => void;
  /** left out: an earlier stay, which is over */
  onScan?: () => void;
  onBack: () => void;
}) {
  const compared = compareScans(rec, room.id);
  const cards = compared ? cardsOf(compared) : [];
  const lines = scanLines(rec, room.id);
  const first = cards.find((c) => c.find)?.find ?? null;
  const items: Action[] = [
    ...(first ? [{ key: 'see', label: RESULT.see, spoken: `${RESULT.see}, ${first.label}`, icon: 'eye-sensitivity' as const, onPress: () => onSee(first.id) }] : []),
    ...(onScan ? [{ key: 'scan', label: ROOM.scanAgain, icon: 'scan' as const, onPress: onScan }] : []),
  ];
  return (
    <>
      <PanelHeader title={ROOM.overTime(room.name)} onBack={onBack} />
      <View style={styles.body}>
        {cards.map((c) => <ChangeCard key={c.title} card={c} rec={rec} />)}
        <Group>
          {lines.map((s) => <ScanRow key={s.id} when={historyWhen(s.at, s.zone, now)} words={s.words} color={TONE[s.tone]} />)}
        </Group>
        {lines.some((s) => foundNothing(s.tone)) ? <Txt t="note" color={K.text2} style={styles.note}>{STATUS.nothingNote}</Txt> : null}
        {items.length > 0 ? <ActionTiles items={items} /> : null}
      </View>
    </>
  );
}

function ChangeCard({ card, rec }: { card: Card; rec: PlaceRecord }) {
  const v = card.find ? findView(rec, card.find.id) : null;
  const photo = v?.torchOn ?? v?.photos[0] ?? null;
  return (
    <View
      accessible accessibilityLabel={`${card.title}. ${card.text}`}
      style={[styles.card, { backgroundColor: card.tone === 'orange' ? 'rgba(255,107,71,0.13)' : K.group }]}
    >
      {photo ? <PhotoThumb pictureId={photo.pictureId} /> : null}
      <View style={styles.cardWords}>
        <Txt t="rowTitle">{card.title}</Txt>
        <Txt t="detail" color="rgba(255,255,255,0.78)">{card.text}</Txt>
      </View>
    </View>
  );
}

function ScanRow({ when, words, color }: { when: string; words: string; color: string }) {
  const stacked = useTextScale() > 1.3;
  return (
    <View accessible accessibilityLabel={`${when}, ${words}`} style={[styles.scan, stacked && styles.stacked]}>
      <Txt t="subtitle" style={styles.shrink}>{when}</Txt>
      <Txt t="rowText" color={color} style={[styles.shrink, !stacked && styles.right]}>{words}</Txt>
    </View>
  );
}

/** 060. One spot that the newest scan did not finish. */
export function GapPanel({ gap, now, comparable, onScan, onClose }: {
  gap: Gap; now: number;
  /** only the open part is left to do: see gapComparable */
  comparable: boolean;
  /** left out: an earlier stay */
  onScan?: () => void;
  onClose: () => void;
}) {
  const text = [
    gap.kind === 'skipped' ? (gap.why ? GAP.unseen[gap.why] : GAP.skipped) : gap.why ? GAP.partOf(gap.degrees) : GAP.part(gap.degrees),
    ...(!onScan ? [] : !canFinish(gap, now) ? [GAP.old] : gap.kind === 'part' && !comparable ? [GAP.over] : []),
  ].join(' ');
  return (
    <>
      <PanelHeader title={gap.name} sub={text} onClose={onClose} />
      {onScan ? (
        <View style={styles.actions}>
          <ActionTiles equal items={[
            { key: 'scan', label: GAP.now, icon: 'scan', onPress: onScan },
            { key: 'leave', label: GAP.leave, icon: 'check', onPress: onClose },
          ]} />
        </View>
      ) : null}
    </>
  );
}

/**
 * Can only the open part be turned past? In the middle, while the phone knows which way it started there; at the other spots
 * nobody stands in the same place twice. Read when the panel is drawn: the camera asks again when it opens.
 */
export function gapComparable(rec: PlaceRecord, gap: Gap): boolean {
  const [first] = rec.scans.find((s) => s.id === gap.scanId)?.spots ?? [];
  return first?.key === gap.spot && isComparable(first.heading);
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: S.side, gap: 12 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: R.group, padding: 16 },
  cardWords: { flex: 1, minWidth: 0, gap: 2 },
  scan: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: S.groupPad, paddingVertical: 10 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start', gap: 2 },
  shrink: { flexShrink: 1 },
  right: { textAlign: 'right' },
  note: { paddingHorizontal: 16 },
  actions: { paddingHorizontal: S.side, paddingTop: 2 },
});
