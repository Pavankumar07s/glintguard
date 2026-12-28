import { router } from 'expo-router';
import { Linking, StyleSheet, View } from 'react-native';

import { type Loud, settings, useSettings } from '@/lib/settings';

import { LOCK } from '../../data/copyDevice';
import { CONTACT, LEGAL } from '../../data/copyLegal';
import { SETTINGS } from '../../data/copySettings';
import { setAppLock } from '../../lock/lock';
import { type Anchor, Group, PanelHeader, SwitchDisc, ValueRow } from '../../parts';
import { links } from '../../screens/links';
import { useUpdateView } from '../../update';
import type { PanelMenu } from '../find/FindPanel';
import { Body, Foot } from './bits';
import { useAiModel } from './useAiModel';
import { useDepthModel } from './useDepthModel';

const LEVELS = ['low', 'standard', 'high'] as const;
const LOUD: readonly Loud[] = ['never', 'headphones', 'always'];

export type SettingsPage = 'permissions' | 'data' | 'help' | 'ai' | 'room3d' | 'updates' | 'plus' | 'privacyPage' | 'terms';

/**
 * 084 and 085. "Distance in" is left out, because nothing measures a distance.
 */
export function SettingsPanel({ onPage, onMenu, onClose }: {
  onPage: (page: SettingsPage) => void; onMenu: (menu: PanelMenu) => void; onClose: () => void;
}) {
  const st = useSettings();
  const ai = useAiModel();
  const depth = useDepthModel();
  const updates = useUpdateView();
  const loud = (label: string, anchor: Anchor, now: Loud, set: (l: Loud) => void) => onMenu({
    anchor, label, items: LOUD.map((l) => ({ key: l, ...SETTINGS.loud[l], checked: l === now, onPress: () => set(l) })),
  });
  return (
    <>
      <PanelHeader title={SETTINGS.title} onClose={onClose} />
      <View style={styles.switches}>
        <SwitchDisc icon="voice" label={SETTINGS.voice} on={st.voice} onChange={(voice) => settings.set({ voice })} />
        <SwitchDisc icon="sound" label={SETTINGS.sounds} on={st.sounds} onChange={(sounds) => settings.set({ sounds })} />
        <SwitchDisc icon="touch" label={SETTINGS.touch} on={st.touch} onChange={(touch) => settings.set({ touch })} />
        <SwitchDisc icon="lock" label={LOCK.setting} on={st.appLock} onChange={(on) => void setAppLock(on)} />
      </View>
      <Body>
        <Group>
          <ValueRow
            title={SETTINGS.closely} value={SETTINGS.levels[st.sensitivity].label} opens="menu"
            onPress={(anchor) => onMenu({
              anchor, label: SETTINGS.closely,
              items: LEVELS.map((l) => ({ key: l, ...SETTINGS.levels[l], checked: l === st.sensitivity, onPress: () => settings.set({ sensitivity: l }) })),
            })}
          />
          <ValueRow
            title={SETTINGS.finds} value={SETTINGS.loud[st.sayFinds].label} opens="menu"
            onPress={(a) => loud(SETTINGS.finds, a, st.sayFinds, (sayFinds) => settings.set({ sayFinds }))}
          />
          <ValueRow
            title={SETTINGS.beeps} value={SETTINGS.loud[st.beeps].label} opens="menu"
            onPress={(a) => loud(SETTINGS.beeps, a, st.beeps, (beeps) => settings.set({ beeps }))}
          />
        </Group>
        <Group>
          <ValueRow title={SETTINGS.permissions} opens="page" onPress={() => onPage('permissions')} />
          <ValueRow title={SETTINGS.data} opens="page" onPress={() => onPage('data')} />
          <ValueRow title={SETTINGS.help} opens="page" onPress={() => onPage('help')} />
          <ValueRow title={SETTINGS.ai} value={ai.view.short} opens="page" onPress={() => onPage('ai')} />
          <ValueRow title={SETTINGS.room3d} value={depth.view.short} opens="page" onPress={() => onPage('room3d')} />
          <ValueRow title={SETTINGS.updates} value={updates.short} opens="page" onPress={() => onPage('updates')} />
          <ValueRow title={SETTINGS.plus} value={SETTINGS.free} opens="page" onPress={() => onPage('plus')} />
        </Group>
        <Group>
          <ValueRow title={LEGAL.privacy} opens="page" onPress={() => onPage('privacyPage')} />
          <ValueRow title={LEGAL.terms} opens="page" onPress={() => onPage('terms')} />
          <ValueRow title={LEGAL.licences} opens="page" onPress={() => router.navigate(links.licences)} />
          {CONTACT ? <ValueRow title={LEGAL.contact} value={CONTACT} opens="page" onPress={() => void Linking.openURL(`mailto:${CONTACT}`).catch(() => {})} /> : null}
        </Group>
        <Group>
          <ValueRow title={SETTINGS.developer} opens="page" onPress={() => router.navigate('/settings?at=developer')} />
        </Group>
        <Foot>{SETTINGS.note}</Foot>
      </Body>
    </>
  );
}

const styles = StyleSheet.create({ switches: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14, paddingHorizontal: 12, paddingBottom: 22 } });
