import { StyleSheet, View } from 'react-native';

import { useSettings } from '@/lib/settings';

import { CONTACT, LEGAL } from '../../data/copyLegal';
import { BACKUP, DATA, EXPORT, PRIVACY, SETTINGS, WIPE } from '../../data/copySettings';
import type { KeepFor } from '../../data/types';
import { ActionTiles, Group, MainButton, PanelHeader, Txt, ValueRow } from '../../parts';
import { S } from '../../tokens';
import type { PanelMenu } from '../find/FindPanel';
import { Body, Foot, Para, Points } from './bits';
import { exportEverything, keepScansFor } from './jobs';

const KEEP: readonly KeepFor[] = [7, 30, 'always'];

export type DataPage = 'backup' | 'restore' | 'exportAll' | 'privacy' | 'deleteAll';

/** 087. */
export function DataPanel({ onPage, onMenu, onBack }: { onPage: (page: DataPage) => void; onMenu: (menu: PanelMenu) => void; onBack: () => void }) {
  const { keepFor } = useSettings();
  return (
    <>
      <PanelHeader title={SETTINGS.data} onBack={onBack} />
      <Body>
        <Group>
          <ValueRow
            title={DATA.keepFor} value={DATA.keep[keepFor]} opens="menu"
            onPress={(anchor) => onMenu({
              anchor, label: DATA.keepFor,
              items: KEEP.map((k) => ({
                key: String(k), label: DATA.keep[k], sub: k === 'always' ? undefined : DATA.keepSub, checked: k === keepFor, onPress: () => keepScansFor(k),
              })),
            })}
          />
          <ValueRow title={DATA.backup} opens="page" onPress={() => onPage('backup')} />
          <ValueRow title={DATA.restore} opens="page" onPress={() => onPage('restore')} />
          <ValueRow title={DATA.exportAll} opens="page" onPress={() => onPage('exportAll')} />
          <ValueRow title={DATA.privacy} opens="page" onPress={() => onPage('privacy')} />
          <ValueRow title={DATA.wipe} danger onPress={() => onPage('deleteAll')} />
        </Group>
        <Foot>{`${DATA.note} ${DATA.keepNote}`}</Foot>
      </Body>
    </>
  );
}

/** What is in the file, and that it isn't locked, before Android asks where to put it. */
export function ExportPanel({ onBack }: { onBack: () => void }) {
  return (
    <>
      <PanelHeader title={DATA.exportAll} onBack={onBack} />
      <View style={styles.text}>
        <Para>{EXPORT.text}</Para>
        <Para tone="warn">{EXPORT.warning}</Para>
      </View>
      <Body>
        <MainButton label={BACKUP.choose} onPress={() => { onBack(); void exportEverything(); }} />
      </Body>
    </>
  );
}

/** 089. The short version; PrivacyPagePanel is the whole one. */
export function PrivacyPanel({ onWhole, onBack }: { onWhole: () => void; onBack: () => void }) {
  return (
    <>
      <PanelHeader title={PRIVACY.title} onBack={onBack} />
      <View style={styles.text}>
        {PRIVACY.list.map((x) => (
          <Txt key={x.title} t="settingsRow" color="rgba(255,255,255,0.88)" style={styles.policy}>
            <Txt t="settingsRow" style={styles.bold}>{x.title}</Txt>{` ${x.text}`}
          </Txt>
        ))}
      </View>
      <Body><Group><ValueRow title={PRIVACY.whole} opens="page" onPress={onWhole} /></Group></Body>
    </>
  );
}

/** The whole privacy page and the terms: titles with a text, the date below. Who to write to only when there is an address. */
export function LegalPanel({ title, list, onBack }: { title: string; list: readonly { title: string; text: string }[]; onBack: () => void }) {
  return (
    <>
      <PanelHeader title={title} onBack={onBack} />
      <Points list={list} />
      <Body><Foot>{[LEGAL.changed, CONTACT && `${LEGAL.contact}: ${CONTACT}`].filter(Boolean).join('. ')}</Foot></Body>
    </>
  );
}

/** 090. The one thing that is asked twice, and can't be taken back. */
export function WipePanel({ onKeep, onDelete }: { onKeep: () => void; onDelete: () => void }) {
  return (
    <>
      <PanelHeader title={WIPE.title} sub={WIPE.text} onClose={onKeep} />
      <View style={styles.tiles}>
        <ActionTiles equal items={[
          { key: 'keep', label: WIPE.keep, icon: 'check', onPress: onKeep },
          { key: 'all', label: WIPE.all, icon: 'trash', danger: true, onPress: onDelete },
        ]} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  text: { paddingHorizontal: 24, gap: 12, paddingBottom: 18 },
  policy: { lineHeight: 22, fontFamily: 'RedHatText-Regular' },
  bold: { fontFamily: 'RedHatText-Bold', lineHeight: 22 },
  tiles: { paddingHorizontal: S.side, paddingTop: 4 },
});
