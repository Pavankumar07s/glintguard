import { router } from 'expo-router';
import { useMemo } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { useExplanation } from '@/lib/explain';
import { useSettings } from '@/lib/settings';

import { COMMON, FIND, STEPS, TESTS } from '../../data/copy';
import { db, findWords, isComparable, shownAs, useFind, usePicture } from '../../data';
import { type FindView, photoLabel } from '../../data/records';
import type { CloseWhy, UserVerdict } from '../../data/types';
import { fx } from '../../fx';
import {
  type Action, ActionTiles, type Anchor, CompareSlider, FactStrip, Group, type IconName, type MenuItem, message, PanelHeader, PanelLow, Spinner, STATES, Txt, ValueRow,
} from '../../parts';
import { thingIn } from '../../photoMath';
import { canLead, goalOf } from '../../scan/guide';
import { sayNotSaved } from '../../screens/common';
import { links, openCamera } from '../../screens/links';
import { K, R } from '../../tokens';
import { actionsOf, aiNote, explainFind, factsOf, type FindAction, laterWords, standardText } from './about';
import { AiLine } from './AiLine';

/** A menu that a panel wants to open: the page draws it, over everything. */
export type PanelMenu = { anchor: Anchor; items: MenuItem[]; label: string };

export type FindPanelProps = {
  placeId: string;
  findId: string;
  /** an earlier stay: look, don't change */
  readOnly: boolean;
  onClose: () => void;
  /** it was decided: back to the list */
  onDecided: () => void;
  onMenu: (menu: PanelMenu) => void;
  /** just confirmed: "Are you safe right now?" comes before everything else */
  onSafe: () => void;
  onSteps: () => void;
  /** "It's fine" about a confirmed camera (072) */
  onCorrect: (why: CloseWhy) => void;
};

/** 056 to 059. Its name, what it is thought to be, what to do, the two photos taken a moment apart, and why it was marked. */
export function FindPanel(p: FindPanelProps) {
  const { state, view } = useFind(p.placeId, p.findId);
  if (view) return <Find {...p} view={view} />;
  if (state === 'loading') return <View style={styles.wait}><Spinner /></View>;
  return <PanelHeader title={FIND.gone} onClose={p.onClose} />;
}

/** Changes are made at once, so this tells whether it was kept. */
const isDecided = (placeId: string, findId: string, verdict: UserVerdict) =>
  db.getPlace(placeId).rec?.finds.find((f) => f.id === findId)?.userVerdict === verdict;

const TILE: Record<FindAction, { label: string; icon: IconName }> = {
  take: { label: FIND.takeMe, icon: 'navigate' },
  side: { label: FIND.side, icon: 'again' },
  camera: { label: FIND.itsACamera, icon: 'cam' },
  fine: { label: FIND.itsFine, icon: 'check' },
  again: { label: FIND.again, icon: 'again' },
  wrong: { label: FIND.wrong, icon: 'flag' },
  what: { label: FIND.whatToDo, icon: 'flag' },
  report: { label: STEPS.openReport, icon: 'doc' },
  lightsOff: { label: TESTS.lights.title, icon: 'dark' },
  twoLight: { label: TESTS.two.title, icon: 'bright' },
};

function Find({ placeId, findId, readOnly, onClose, onDecided, onMenu, onSafe, onSteps, onCorrect, view }: FindPanelProps & { view: FindView }) {
  const { find, room, torchOn, torchOff } = view;
  const other = [...view.photos].sort((a, b) => b.at - a.at)[0]; // a close-up without a shine has only its own photo
  const later = torchOn || torchOff ? view.later : null; // a further photo, never in the place of the one it was marked in
  const wordsOf = (p: FindView['photos'][number]) => photoLabel(view, p);
  // Also with a direction that is over, when the room has a picture to know it by
  const goal = goalOf(view.observations, room);
  const way = canLead(goal, isComparable(goal?.direction.heading));
  const { twoLight } = useSettings();
  // Stable: a new pair of numbers each time would send the line of the photos back
  const shot = view.observations.find((o) => o.torchOnPhotoId !== null && o.torchOnPhotoId === torchOn?.id);
  const thing = useMemo(() => thingIn(shot?.cropAt), [shot?.cropAt]);
  const { tiles, rows } = actionsOf(view, { way, readOnly, tests: twoLight ? ['lightsOff', 'twoLight'] : ['lightsOff'] });

  const decide = (verdict: CloseWhy) => {
    const before = find.userVerdict;
    db.decide(placeId, findId, verdict);
    if (!isDecided(placeId, findId, verdict)) return sayNotSaved();
    fx('done');
    message.show({ text: FIND.fineWhy[verdict].toast, icon: 'ok', action: COMMON.undo, onAction: () => void db.decide(placeId, findId, before) });
    onDecided();
  };
  const whyFine = (anchor: Anchor) => onMenu({
    anchor, label: FIND.itsFine,
    items: (['notCamera', 'mine', 'declared'] as const).map((why) => ({
      key: why, label: FIND.fineWhy[why].title, sub: FIND.fineWhy[why].sub,
      onPress: () => (find.userVerdict === 'confirmed' ? onCorrect(why) : decide(why)),
    })),
  });
  const closer = () => openCamera({ placeId, roomId: room.id, mode: 'object', findId });
  const run: Record<Exclude<FindAction, 'fine'>, () => void> = {
    take: () => router.navigate(links.guide(placeId, findId)),
    side: closer,
    again: closer,
    camera: () => {
      db.decide(placeId, findId, 'confirmed');
      if (!isDecided(placeId, findId, 'confirmed')) sayNotSaved();
      fx('arrive', { about: 'find' });
      onSafe(); // also when it could not be saved: the person comes first
    },
    wrong: () => {
      if (!db.flagAgain(placeId, findId)) return sayNotSaved();
      message.show({ text: FIND.flagged, icon: 'ok' });
    },
    what: onSteps,
    report: () => router.navigate(links.report({ kind: 'find', placeId, findId })),
    lightsOff: () => router.navigate(links.lightsOff({ placeId, roomId: room.id, findId })),
    twoLight: () => router.navigate(links.twoLight({ placeId, roomId: room.id, findId })),
  };
  const items = tiles.map((key): Action => ({ key, ...TILE[key], disabled: key === 'take' && !way, ...(key === 'fine' ? { onMenu: whyFine } : { onPress: run[key] }) }));
  const title = <PanelHeader title={find.label} sub={findWords(find)} subColor={STATES[shownAs(find)].textColor} onClose={onClose} />;

  return (
    <>
      {items.length > 0 ? (
        <PanelLow padBottom={14}>
          {title}
          <View style={styles.body}>
            <ActionTiles items={items} />
            {tiles[0] === 'take' && !way ? <Txt t="hint" color={K.text2}>{goal ? FIND.noDirection : FIND.neverHad}</Txt> : null}
          </View>
        </PanelLow>
      ) : <PanelLow short>{title}</PanelLow>}
      <View style={styles.body}>
        {torchOn || torchOff || !other
          ? <TorchPhotos on={torchOn?.pictureId ?? null} off={torchOff?.pictureId ?? null} name={find.label} thing={thing} />
          : <OnePhoto pictureId={other.pictureId} name={find.label} words={wordsOf(other)} />}
        {laterWords(view) ? <Txt t="hint" color={K.text2} style={styles.words}>{laterWords(view)}</Txt> : null}
        {later ? <OnePhoto pictureId={later.pictureId} name={find.label} words={wordsOf(later)} /> : null}
        <FactStrip facts={factsOf(view)} />
        <Because view={view} />
        {rows.length > 0 ? (
          <Group>
            {rows.map((key) => (key === 'fine' ? null : (
              <ValueRow
                key={key} title={TILE[key].label} value={key === 'side' ? FIND.sideHow : key === 'lightsOff' || key === 'twoLight' ? TESTS.experimental : undefined} opens="page"
                onPress={run[key]}
              />
            )))}
          </Group>
        ) : null}
      </View>
    </>
  );
}

/** Why it was marked. The standard words are there at once; the AI on the phone may put them better, and then it says so. */
function Because({ view }: { view: FindView }) {
  const ai = useExplanation(() => explainFind(view), 'r3-find');
  const standard = standardText(view);
  if (!standard) return null;
  const byAi = ai.source === 'model';
  return (
    <View style={styles.because}>
      <Txt t="note" color={K.text2} accessibilityLiveRegion={byAi ? 'polite' : 'none'}>{byAi ? ai.text : standard}</Txt>
      <AiLine note={ai.template ? aiNote(ai) : null} />
    </View>
  );
}

/** Two real photos with a line to drag, or the only one there is. Never one made to look like the other. */
function TorchPhotos({ on, off, name, thing }: { on: string | null; off: string | null; name: string; thing: [number, number] }) {
  const lit = usePicture(on);
  const dark = usePicture(off);
  if (!on && !off) return <Txt t="rowText" color={K.text2} style={styles.words}>{FIND.noPhoto}</Txt>;
  if ((on && !lit.uri && !lit.failed) || (off && !dark.uri && !dark.failed)) return <View style={[styles.photo, styles.centre]}><Spinner /></View>;
  if (lit.uri && dark.uri) return <CompareSlider on={{ uri: lit.uri }} off={{ uri: dark.uri }} name={name} thing={thing} />;
  const uri = lit.uri ?? dark.uri;
  if (!uri) return <Txt t="rowText" color={K.text2} style={styles.words}>{FIND.photoFailed}</Txt>;
  const words = lit.uri ? FIND.torchOn : FIND.torchOff;
  return <Photo uri={uri} name={name} words={words} />;
}

function OnePhoto({ pictureId, name, words }: { pictureId: string; name: string; words: string }) {
  const { uri, failed } = usePicture(pictureId);
  if (failed) return <Txt t="rowText" color={K.text2} style={styles.words}>{FIND.photoFailed}</Txt>;
  return uri ? <Photo uri={uri} name={name} words={words} /> : <View style={[styles.photo, styles.centre]}><Spinner /></View>;
}

function Photo({ uri, name, words }: { uri: string; name: string; words: string }) {
  return (
    <View style={styles.photo} accessible accessibilityRole="image" accessibilityLabel={`${name}. ${words}`}>
      <Image source={{ uri }} style={styles.fill} resizeMode="cover" fadeDuration={0} />
      <Txt t="tileLabel" style={styles.label}>{words}</Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  wait: { minHeight: 120, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: 16, gap: 14 },
  photo: { height: 196, borderRadius: R.photo, overflow: 'hidden', backgroundColor: K.black },
  centre: { alignItems: 'center', justifyContent: 'center' },
  fill: { width: '100%', height: '100%' },
  label: { position: 'absolute', left: 14, top: 11, textShadowColor: 'rgba(0,0,0,0.8)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 5 },
  words: { paddingHorizontal: 12 },
  because: { paddingHorizontal: 13, gap: 2 },
});
