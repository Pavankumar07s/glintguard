import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, SectionList, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { LEGAL, LICENCES } from '../data/copyLegal';
import { licenceGroups, type LicencePart, licenceText } from '../data/licences';
import { Row, Txt } from '../parts';
import { TopBar, useBack } from '../shell';
import { K } from '../tokens';
import { links } from './links';

const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));
const sub = (p: LicencePart) => [p.version, p.licence].filter(Boolean).join(', ');

/** /r3/licences, from Settings: what others made, and one of them with its text. The list stays under the text, so back finds its place. */
export function LicencesScreen() {
  const insets = useSafeAreaInsets();
  const [sections] = useState(licenceGroups); // read here, when the page is opened
  const [open, setOpen] = useState<LicencePart | null>(null);
  const close = () => setOpen(null);
  useBack('panel', open !== null, close);
  const n = sections.reduce((all, s) => all + s.data.length, 0);
  const pad = { paddingBottom: insets.bottom + 28 };
  return (
    <View style={[styles.root, { paddingTop: insets.top + 12 }]}>
      <View style={styles.fill} importantForAccessibility={open ? 'no-hide-descendants' : 'auto'}>
        <TopBar title={LEGAL.licences} sub={LICENCES.count(n)} onBack={leave} />
        <SectionList
          sections={sections} keyExtractor={(p) => `${p.group} ${p.name} ${p.version}`} contentContainerStyle={pad} stickySectionHeadersEnabled={false}
          initialNumToRender={12} windowSize={7} overScrollMode="never"
          renderSectionHeader={({ section }) => <Txt t="section" heading style={styles.head}>{LICENCES.groups[section.key]}</Txt>}
          renderItem={({ item, index }) => <Row first={index === 0} title={item.name} sub={sub(item) || undefined} onPress={() => setOpen(item)} />}
        />
      </View>
      {open ? <LicenceText part={open} top={insets.top + 12} pad={pad} onBack={close} /> : null}
    </View>
  );
}

function LicenceText({ part, top, pad, onBack }: { part: LicencePart; top: number; pad: { paddingBottom: number }; onBack: () => void }) {
  const lines = useMemo(() => licenceText(part), [part]);
  return (
    <View style={[StyleSheet.absoluteFill, styles.over, { paddingTop: top }]}>
      <TopBar title={part.name} sub={sub(part) || undefined} onBack={onBack} backTo={LICENCES.back} />
      <FlatList
        data={lines} keyExtractor={(_, i) => String(i)} contentContainerStyle={[styles.text, pad]} initialNumToRender={8} windowSize={7} overScrollMode="never"
        renderItem={({ item }) => <Txt t="detail" color={K.text2}>{item}</Txt>}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.night },
  fill: { flex: 1 },
  over: { backgroundColor: K.night },
  head: { paddingHorizontal: 20, paddingTop: 24, paddingBottom: 6 },
  text: { paddingHorizontal: 20, paddingTop: 14, gap: 12 },
});
