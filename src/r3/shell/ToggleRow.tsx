import { Animated, StyleSheet, View } from 'react-native';

import { Press } from '../parts/Press';
import { Txt } from '../parts/Txt';
import { useSpringTo } from '../springs';
import { K, Z } from '../tokens';

/** A line with a switch, such as "Hide my room number". The whole line can be tapped. */
export function ToggleRow({ title, sub, on, onChange, disabled }: {
  title: string; sub?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean;
}) {
  const s = useSpringTo(on ? 1 : 0, 'w_voice');
  return (
    <Press
      label={sub ? `${title}. ${sub}` : title} role="switch" state={{ checked: on }} sound={on ? 'off' : 'on'} inList small={1}
      onPress={() => onChange(!on)} disabled={disabled} style={styles.row}
    >
      <View style={styles.words}>
        <Txt t="settingsRow">{title}</Txt>
        {sub ? <Txt t="rowText" color={K.text2}>{sub}</Txt> : null}
      </View>
      <View style={styles.track}>
        <Animated.View style={[styles.on, { opacity: s.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }) }]} />
        <Animated.View style={[styles.knob, { transform: [{ translateX: s.value.interpolate({ inputRange: [0, 1], outputRange: [2, 22] }) }] }]} />
      </View>
    </Press>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 54, minWidth: Z.minTouch, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 24, paddingRight: 20, paddingVertical: 8 },
  words: { flex: 1, minWidth: 0 },
  track: { width: 51, height: 31, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.22)', overflow: 'hidden' },
  on: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#2BC77A' }, // the design's switch green
  knob: { position: 'absolute', left: 0, top: 2, width: 27, height: 27, borderRadius: 14, backgroundColor: '#FFFFFF' },
});
