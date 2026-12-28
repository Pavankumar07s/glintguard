import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { settings, useSettings } from '@/lib/settings';

import { AI_SETTINGS, SETTINGS, UPDATES } from '../../data/copySettings';
import { ActionTiles, Group, MainButton, PanelHeader, Txt, ValueRow } from '../../parts';
import { ToggleRow } from '../../shell/ToggleRow';
import { useBack } from '../../shell/useBack';
import { K, S } from '../../tokens';
import { updater, useUpdates, useUpdateView } from '../../update';
import { leftToGet } from '../../update/rules';
import { Body, Foot, WorkBar } from './bits';

/** New versions of the app: how it stands, the one next step, what is new, and what it does by itself. */
export function UpdatesPanel({ onBack }: { onBack: () => void }) {
  const st = useSettings();
  const s = useUpdates();
  const [ask, setAsk] = useState(false);
  useBack('panel', ask, () => setAsk(false)); // before the panel itself goes back
  const view = useUpdateView();

  if (ask && view.action === 'download') {
    const words = AI_SETTINGS.metered;
    return (
      <>
        <PanelHeader title={words.title} sub={words.text(leftToGet(s))} onClose={() => setAsk(false)} />
        <View style={styles.tiles}>
          <ActionTiles equal items={[
            { key: 'no', label: words.no, icon: 'close', onPress: () => setAsk(false) },
            { key: 'yes', label: words.yes, icon: 'check', onPress: () => { setAsk(false); void updater.download(true); } },
          ]} />
        </View>
      </>
    );
  }

  const act = () => {
    if (view.action === 'look') void updater.look();
    else if (view.action === 'pause') updater.pause();
    else if (view.action === 'install') void updater.install();
    else if (view.action === 'setting') updater.openSetting();
    else if (updater.metered()) setAsk(true);
    else void updater.download(false);
  };
  const works = s.kind === 'release';
  const { notes } = view;
  return (
    <>
      <PanelHeader title={SETTINGS.updates} onBack={onBack} />
      <Body>
        <Group>
          <View accessible accessibilityLiveRegion="polite" style={styles.state}>
            <Txt t="settingsRow" color={view.bad ? K.amberText : K.text}>{view.line}</Txt>
            {view.percent === null ? null : <View style={styles.bar}><WorkBar part={view.percent / 100} label={view.line} /></View>}
          </View>
          {s.versionName ? <ValueRow title={UPDATES.version} value={s.versionName} /> : null}
        </Group>
        {view.action ? <MainButton label={view.button} tone={view.action === 'pause' || view.action === 'look' ? 'tile' : 'green'} onPress={act} /> : null}
        {s.offer && notes.length > 0 ? (
          <Group>
            <View accessible style={styles.notes}>
              <Txt t="settingsRow">{UPDATES.notes(s.offer.versionName)}</Txt>
              {notes.map((n, i) => <Txt key={i} t="rowText" color={K.text2}>{n}</Txt>)}
            </View>
          </Group>
        ) : null}
        {works ? (
          <>
            <Group>
              <ToggleRow title={UPDATES.auto.title} sub={UPDATES.auto.sub} on={st.updateLook} onChange={(updateLook) => { settings.set({ updateLook }); updater.switched(); }} />
              {s.canAlone ? <ToggleRow title={UPDATES.alone.title} sub={UPDATES.alone.sub} on={st.updateInstall} onChange={(updateInstall) => settings.set({ updateInstall })} /> : null}
            </Group>
            {s.canAlone && st.updateInstall && !s.allowed && !s.needsSetting ? (
              <>
                <Foot>{UPDATES.alone.allow}</Foot>
                <MainButton label={UPDATES.setting} tone="tile" onPress={updater.openSetting} />
              </>
            ) : null}
            {view.canLook ? <MainButton label={UPDATES.look} tone="tile" onPress={() => void updater.look()} /> : null}
            <Foot>{UPDATES.privacy}</Foot>
          </>
        ) : null}
      </Body>
    </>
  );
}

const styles = StyleSheet.create({
  tiles: { paddingHorizontal: S.side, paddingTop: 4 },
  state: { paddingHorizontal: S.groupPad, paddingVertical: 14 },
  bar: { paddingTop: 10 },
  notes: { gap: 4, paddingHorizontal: S.groupPad, paddingVertical: 12 },
});
