import { router } from 'expo-router';
import { Image, StyleSheet, View } from 'react-native';

import { CALL, SAFE, SHOW, STEPS } from '../../data/copy';
import { LIGHT, SAFETY } from '../../data/copyLegal';
import { HELP, HOW_WELL, SETTINGS } from '../../data/copySettings';
import { ActionTiles, Group, Hairline, PanelHeader, Txt, useTextScale, ValueRow } from '../../parts';
import { links } from '../../screens/links';
import { K, S } from '../../tokens';
import { dial, useEmergency } from '../safety';
import { Body, Para, Points } from './bits';

export type HelpPage = 'beforeScan' | 'cantFind' | 'falseAlarms' | 'howWell' | 'foundCamera' | 'call';

/** 091. "Write to us" is left out until there is an address. */
export function HelpPanel({ here, onPage, onBack }: {
  /** the room this was opened in: what is checked by hand is kept there */
  here?: { placeId: string; roomId: string };
  onPage: (page: HelpPage) => void; onBack: () => void;
}) {
  const { now } = useEmergency();
  return (
    <>
      <PanelHeader title={SETTINGS.help} onBack={onBack} />
      <Body>
        <Group>
          <ValueRow title={HELP.hand} opens="page" onPress={() => router.navigate(links.hand(here))} />
          <ValueRow title={LIGHT.title} opens="page" onPress={() => onPage('beforeScan')} />
          <ValueRow title={HELP.cantFind} opens="page" onPress={() => onPage('cantFind')} />
          <ValueRow title={HELP.falseAlarms} opens="page" onPress={() => onPage('falseAlarms')} />
          <ValueRow title={HELP.howWell} opens="page" onPress={() => onPage('howWell')} />
          <ValueRow title={HELP.foundCamera} opens="page" onPress={() => onPage('foundCamera')} />
          <ValueRow title={HELP.call} value={now.number} opens="page" onPress={() => onPage('call')} />
          <ValueRow title={HELP.practice} opens="page" onPress={() => router.navigate(links.practice)} />
          <ValueRow title={HELP.tour} opens="page" onPress={() => router.navigate(links.intro({ again: '1' }))} />
        </Group>
      </Body>
    </>
  );
}

/** What is asked before the first scan, to read again, and more about the light. */
export function BeforeScanPanel({ onBack }: { onBack: () => void }) {
  return (
    <>
      <PanelHeader title={LIGHT.title} onBack={onBack} />
      <Points list={[...SAFETY.points, ...LIGHT.more]} />
    </>
  );
}

/** 092. */
export function CantFindPanel({ onBack }: { onBack: () => void }) {
  return (
    <>
      <PanelHeader title={HELP.cantFind} onBack={onBack} />
      <Points list={HELP.cant} />
    </>
  );
}

const ALARMS = [
  { ...HELP.alarms.charger, image: require('../../../../assets/r3/photos/wall-charger.jpg'), real: false },
  { ...HELP.alarms.glass, image: require('../../../../assets/r3/photos/picture-frame.jpg'), real: false },
  { ...HELP.alarms.lens, image: require('../../../../assets/r3/photos/lens-close-up.jpg'), real: true },
];

/** 093. Example pictures: nothing of the user's. */
export function FalseAlarmsPanel({ onBack }: { onBack: () => void }) {
  const beside = useTextScale() <= 1.5;
  return (
    <>
      <PanelHeader title={HELP.falseAlarms} onBack={onBack} />
      <View style={styles.list}>
        {ALARMS.map((x, i) => (
          <View key={x.title}>
            {i > 0 ? <Hairline left={beside ? 88 : 0} /> : null}
            <View accessible style={[styles.alarm, !beside && styles.stacked]}>
              <Image source={x.image} style={styles.example} resizeMode="cover" />
              <View style={beside ? styles.words : undefined}>
                <Txt t="rowTitle" color={x.real ? K.orangeText : K.text}>{x.title}</Txt>
                <Txt t="detail" color={K.text2}>{x.text}</Txt>
              </View>
            </View>
          </View>
        ))}
      </View>
    </>
  );
}

/** 094. Only what was measured, with how little that was. */
export function HowWellPanel({ onBack }: { onBack: () => void }) {
  return (
    <>
      <PanelHeader title={HELP.howWell} onBack={onBack} />
      <View style={styles.text}>{HOW_WELL.text.map((x) => <Para key={x}>{x}</Para>)}</View>
      <Body>
        <Txt t="rowText" color={K.text2} heading style={styles.label}>{HOW_WELL.tested}</Txt>
        <Group>
          {HOW_WELL.facts.map((f) => (
            <View key={f.label} accessible accessibilityLabel={`${f.label}: ${f.value}`} style={styles.fact}>
              <Txt t="rowText" color={K.text} style={styles.words}>{f.label}</Txt>
              <Txt t="number">{f.value}</Txt>
            </View>
          ))}
        </Group>
        <Txt t="note" color={K.text2} style={styles.label}>{HOW_WELL.small}</Txt>
      </Body>
    </>
  );
}

/** The five steps to read, without a find to tick them for. With one, "It's a camera" on that find leads to them. */
export function FoundCameraPanel({ onNoDialler, onBack }: { onNoDialler: () => void; onBack: () => void }) {
  const { now } = useEmergency();
  return (
    <>
      <PanelHeader title={HELP.foundCamera} sub={`${SAFE.title} ${SAFE.textOnly}`} onBack={onBack} />
      <Points list={STEPS.list.map((s, i) => ({ title: `${i + 1}. ${s.title}`, text: s.text }))} />
      <View style={styles.tiles}>
        <ActionTiles equal items={[
          { key: 'call', label: CALL.button(now.number), icon: 'call', onPress: () => { if (!dial(now.number)) onNoDialler(); } },
          { key: 'show', label: SHOW.open, icon: 'message', onPress: () => router.navigate(links.message) },
        ]} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 24 },
  alarm: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 12 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start', gap: 10 },
  example: { width: 72, height: 72, borderRadius: 16 },
  words: { flex: 1, minWidth: 0 },
  text: { paddingHorizontal: 24, gap: 10, paddingBottom: 18 },
  label: { paddingHorizontal: 8 },
  fact: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: S.groupPad, paddingVertical: 10 },
  tiles: { paddingHorizontal: S.side, paddingTop: 8 },
});
