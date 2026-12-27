import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { settings, useSettings } from '@/lib/settings';

import { AI_SETTINGS, SETTINGS } from '../../data/copySettings';
import { ActionTiles, Group, MainButton, PanelHeader, Txt, ValueRow } from '../../parts';
import { ToggleRow } from '../../shell/ToggleRow';
import { useBack } from '../../shell/useBack';
import { K, S } from '../../tokens';
import type { PanelMenu } from '../find/FindPanel';
import { Body, Foot, WorkBar } from './bits';
import { actionWords, leftOf, sizeOf } from './states';
import { useAiModel } from './useAiModel';

type Ask = 'metered' | 'remove' | 'discard';

/** The AI on the phone: on or off, and its file, which is downloaded only from here. */
export function AiPanel({ onMenu, onBack }: { onMenu: (menu: PanelMenu) => void; onBack: () => void }) {
  const st = useSettings();
  const ai = useAiModel();
  const [ask, setAsk] = useState<Ask | null>(null);
  useBack('panel', ask !== null, () => setAsk(null)); // before the panel itself goes back
  const { view } = ai;
  const { model } = view;

  if (ask && model) {
    const words = ask === 'metered' ? { ...AI_SETTINGS.metered, text: AI_SETTINGS.metered.text(leftOf(model)) } : ask === 'remove' ? AI_SETTINGS.removeAsk : AI_SETTINGS.discardAsk;
    const yes = () => {
      setAsk(null);
      if (ask === 'metered') ai.download();
      else ai.remove(ask === 'discard');
    };
    return (
      <>
        <PanelHeader title={words.title} sub={words.text} onClose={() => setAsk(null)} />
        <View style={styles.tiles}>
          <ActionTiles equal items={[
            { key: 'no', label: words.no, icon: 'close', onPress: () => setAsk(null) },
            { key: 'yes', label: words.yes, icon: ask === 'metered' ? 'check' : 'trash', danger: ask !== 'metered', onPress: yes },
          ]} />
        </View>
      </>
    );
  }

  const act = () => {
    if (view.action === 'cancel') ai.cancel();
    else if (view.action === 'remove') setAsk('remove');
    else if (ai.metered()) setAsk('metered');
    else ai.download();
  };
  return (
    <>
      <PanelHeader title={SETTINGS.ai} sub={AI_SETTINGS.sub} onBack={onBack} />
      <Body>
        <Group><ToggleRow title={AI_SETTINGS.explain} on={st.aiExplain} onChange={(aiExplain) => settings.set({ aiExplain })} /></Group>
        <Group>
          <View accessible accessibilityLiveRegion="polite" style={styles.model}>
            <Txt t="settingsRow">{model ? model.name : AI_SETTINGS.model}</Txt>
            <Txt t="rowText" color={view.bad ? K.amberText : K.text2}>{view.line}</Txt>
            {view.percent === null ? null : <View style={styles.bar}><WorkBar part={view.percent / 100} label={view.line} /></View>}
          </View>
          {model && view.canChoose ? (
            <ValueRow
              title={AI_SETTINGS.size} value={sizeOf(model)} opens="menu"
              onPress={(anchor) => onMenu({
                anchor, label: AI_SETTINGS.size,
                items: ai.models.map((m) => ({
                  key: m.id, label: sizeOf(m), checked: m.id === model.id, onPress: () => settings.set({ aiModel: m.id }),
                  sub: [m.recommended ? AI_SETTINGS.recommended : '', m.installed ? AI_SETTINGS.here : ''].filter(Boolean).join('. ') || undefined,
                })),
              })}
            />
          ) : null}
        </Group>
        {view.action ? (
          <MainButton label={actionWords(view)} tone={view.action === 'download' || view.action === 'resume' ? 'green' : 'tile'} onPress={act} />
        ) : null}
        {view.canDiscard ? <MainButton label={AI_SETTINGS.discard} tone="tile" onPress={() => setAsk('discard')} /> : null}
        <Foot>{view.percent === null ? AI_SETTINGS.note : AI_SETTINGS.keepOpen}</Foot>
        {model ? (
          <Group>
            <ValueRow title={AI_SETTINGS.licence(model.license)} opens="page" onPress={() => void Linking.openURL(model.licenseUrl).catch(() => {})} />
          </Group>
        ) : null}
      </Body>
    </>
  );
}

const styles = StyleSheet.create({
  tiles: { paddingHorizontal: S.side, paddingTop: 4 },
  model: { gap: 2, paddingHorizontal: S.groupPad, paddingVertical: 12 },
  bar: { paddingTop: 8 },
});
