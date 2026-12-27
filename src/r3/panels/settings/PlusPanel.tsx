import { StyleSheet, View } from 'react-native';

import { PLUS, SETTINGS } from '../../data/copySettings';
import { Group, Icon, PanelHeader, Txt } from '../../parts';
import { K, S } from '../../tokens';
import { Body, Foot } from './bits';

/** 095, without prices and without a way to buy: there is no Plus yet. */
export function PlusPanel({ onBack }: { onBack: () => void }) {
  return (
    <>
      <PanelHeader title={SETTINGS.plus} sub={PLUS.sub} onBack={onBack} />
      <Body>
        <Txt t="rowText" color={K.text2} heading style={styles.label}>{PLUS.free}</Txt>
        <Group>
          {PLUS.freeList.map((x) => (
            <View key={x} accessible accessibilityLabel={`${x}, ${SETTINGS.free}`} style={styles.row}>
              <Txt t="settingsRow" style={styles.words}>{x}</Txt>
              <Icon name="check" size={20} stroke={2.4} color={K.green} />
            </View>
          ))}
        </Group>
        <Txt t="rowText" color={K.text2} heading style={styles.label}>{PLUS.would}</Txt>
        <Group>
          {PLUS.wouldList.map((x) => (
            <View key={x} accessible accessibilityLabel={`${x}, ${PLUS.notYet}`} style={styles.row}>
              <Txt t="settingsRow" style={styles.words}>{x}</Txt>
              <Txt t="subtitle" color={K.text2}>{PLUS.notYet}</Txt>
            </View>
          ))}
        </Group>
        <Foot>{PLUS.note}</Foot>
      </Body>
    </>
  );
}

const styles = StyleSheet.create({
  label: { paddingHorizontal: 8, marginBottom: -4 },
  row: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: S.groupPad, paddingVertical: 10 },
  words: { flex: 1, minWidth: 0 },
});
