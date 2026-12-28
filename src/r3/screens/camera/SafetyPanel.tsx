import { useEffect } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';

import { SAFETY } from '../../data/copyLegal';
import { ActionTiles, PanelHeader } from '../../parts';
import { Points } from '../../panels/settings/bits';
import { S } from '../../tokens';

/** Before the torch blinks for the first time. The panel scrolls when the text is larger than the screen. */
export function SafetyPanel({ onYes, onNoLight, onClose }: { onYes: () => void; onNoLight: () => void; onClose: () => void }) {
  // It comes by itself, over what TalkBack was reading
  useEffect(() => AccessibilityInfo.announceForAccessibility(SAFETY.title), []);
  return (
    <>
      <PanelHeader title={SAFETY.title} onClose={onClose} />
      <Points list={SAFETY.points} />
      <View style={styles.tiles}>
        <ActionTiles items={[
          { key: 'yes', label: SAFETY.yes, icon: 'check', onPress: onYes },
          { key: 'eyes', label: SAFETY.noLight, icon: 'search', onPress: onNoLight },
        ]} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({ tiles: { paddingHorizontal: S.side, paddingTop: 10 } });
