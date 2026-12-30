import { type ReactNode, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { settings, useSettings } from '@/lib/settings';

import { AI_SETTINGS, ROOM_3D, SETTINGS } from '../../data/copySettings';
import { ActionTiles, Group, MainButton, PanelHeader, Txt, ValueRow } from '../../parts';
import { ToggleRow } from '../../shell/ToggleRow';
import { useBack } from '../../shell/useBack';
import { K, S } from '../../tokens';
import type { PanelMenu } from '../find/FindPanel';
import { Body, Foot, WorkBar } from './bits';
import { actionWords, leftOf, sizeOf } from './states';
import { type AiModel, useAiModel } from './useAiModel';
import { useDepthModel } from './useDepthModel';

type Ask = 'metered' | 'remove' | 'discard';

/** The AI on the phone: on or off, and its file, which is downloaded only from here. */
export function AiPanel({ onMenu, onBack }: { onMenu: (menu: PanelMenu) => void; onBack: () => void }) {
  const st = useSettings();
  const ai = useAiModel();
  const { model } = ai.view;
  return (
    <ModelPanel
      title={SETTINGS.ai} sub={AI_SETTINGS.sub} name={AI_SETTINGS.model} note={AI_SETTINGS.note} removeAsk={AI_SETTINGS.removeAsk} file={ai} onBack={onBack}
      top={<Group><ToggleRow title={AI_SETTINGS.explain} on={st.aiExplain} onChange={(aiExplain) => settings.set({ aiExplain })} /></Group>}
      choose={model && ai.view.canChoose ? (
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
    />
  );
}

/** The depth model: a room's shape and its distances. There is nothing to switch: it is used when it is here. */
export function Room3dPanel({ onBack }: { onBack: () => void }) {
  const file = useDepthModel();
  return (
    <ModelPanel
      title={SETTINGS.room3d} sub={ROOM_3D.sub} name={AI_SETTINGS.model} note={file.view.model?.installed ? ROOM_3D.note : `${ROOM_3D.without} ${ROOM_3D.note}`}
      removeAsk={ROOM_3D.removeAsk} file={file} onBack={onBack}
    />
  );
}

/** A file that is downloaded once: how it stands, and what can be done with it. Mobile data and deleting are asked about first. */
function ModelPanel({ title, sub, name, note, removeAsk, file, top, choose, onBack }: {
  title: string; sub: string; /** until the model is known */ name: string; note: string;
  removeAsk: { title: string; text: string; yes: string; no: string };
  file: Pick<AiModel, 'view' | 'metered' | 'download' | 'cancel' | 'remove'>;
  top?: ReactNode; choose?: ReactNode; onBack: () => void;
}) {
  const [ask, setAsk] = useState<Ask | null>(null);
  useBack('panel', ask !== null, () => setAsk(null)); // before the panel itself goes back
  const { view } = file;
  const { model } = view;

  if (ask && model) {
    const words = ask === 'metered' ? { ...AI_SETTINGS.metered, text: AI_SETTINGS.metered.text(leftOf(model)) } : ask === 'remove' ? removeAsk : AI_SETTINGS.discardAsk;
    const yes = () => {
      setAsk(null);
      if (ask === 'metered') file.download();
      else file.remove(ask === 'discard');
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
    if (view.action === 'cancel') file.cancel();
    else if (view.action === 'remove') setAsk('remove');
    else if (file.metered()) setAsk('metered');
    else file.download();
  };
  return (
    <>
      <PanelHeader title={title} sub={sub} onBack={onBack} />
      <Body>
        {top}
        <Group>
          <View accessible accessibilityLiveRegion="polite" style={styles.model}>
            <Txt t="settingsRow">{model ? model.name : name}</Txt>
            <Txt t="rowText" color={view.bad ? K.amberText : K.text2}>{view.line}</Txt>
            {view.percent === null ? null : <View style={styles.bar}><WorkBar part={view.percent / 100} label={view.line} /></View>}
          </View>
          {choose}
        </Group>
        {view.action ? (
          <MainButton label={actionWords(view)} tone={view.action === 'download' || view.action === 'resume' ? 'green' : 'tile'} onPress={act} />
        ) : null}
        {view.canDiscard ? <MainButton label={AI_SETTINGS.discard} tone="tile" onPress={() => setAsk('discard')} /> : null}
        <Foot>{view.percent === null ? note : AI_SETTINGS.keepOpen}</Foot>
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
