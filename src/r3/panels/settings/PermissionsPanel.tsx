import { Linking, StyleSheet, View } from 'react-native';

import Glint from '@glint';

import { PERMISSIONS, SETTINGS } from '../../data/copySettings';
import { Group, Icon, PanelHeader, Press, Txt } from '../../parts';
import { K, S } from '../../tokens';
import { Body, Foot } from './bits';
import { PERMISSION_ROWS, permissionWords } from './states';
import { usePermissionStates } from './usePermissionStates';

function openSettings() {
  if (!Glint.openAppSettings()) Linking.openSettings().catch(() => {});
}

/** 086. What Android says now; it looks again each time the app comes back. */
export function PermissionsPanel({ onBack }: { onBack: () => void }) {
  const states = usePermissionStates();
  return (
    <>
      <PanelHeader title={SETTINGS.permissions} onBack={onBack} />
      <Body>
        <Group>
          {PERMISSION_ROWS.map((row) => {
            const { title, sub } = PERMISSIONS[row];
            const state = states?.[row];
            const words = state ? permissionWords(state) : undefined;
            const inside = (pressed: boolean) => (
              <View style={[styles.row, pressed && styles.lit]}>
                <View style={styles.words}>
                  <Txt t="settingsRow">{title}</Txt>
                  <Txt t="rowText" color={K.text2}>{sub}</Txt>
                </View>
                {words ? <Txt t="subtitle" color={state === 'allowed' ? K.mint : K.text2} style={styles.state}>{words}</Txt> : null}
                {state === 'notNeeded' ? null : <Icon name="chevron" size={18} stroke={2.4} color="#7C8B84" />}
              </View>
            );
            const label = [title, words, sub].filter(Boolean).join('. ');
            // Android has no switch for something that needs no permission
            return state === 'notNeeded'
              ? <View key={row} accessible accessibilityLabel={label}>{inside(false)}</View>
              : <Press key={row} label={label} sound="tick" inList small={1} onPress={openSettings}>{inside}</Press>;
          })}
        </Group>
        <Foot>{PERMISSIONS.note}</Foot>
      </Body>
    </>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: S.groupPad, paddingVertical: 10 },
  lit: { backgroundColor: 'rgba(255,255,255,0.08)' },
  words: { flex: 1, minWidth: 0 },
  state: { flexShrink: 1, textAlign: 'right' },
});
