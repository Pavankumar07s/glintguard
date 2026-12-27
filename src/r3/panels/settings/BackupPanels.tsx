import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import Glint, { type BackupProgress, type ChosenFile } from '@glint';
import { useSettings } from '@/lib/settings';

import { BACKUP, DATA, RESTORE } from '../../data/copySettings';
import { fx } from '../../fx';
import { Field, Group, MainButton, message, PanelHeader, Txt, ValueRow } from '../../parts';
import { ToggleRow } from '../../shell/ToggleRow';
import { K } from '../../tokens';
import { Body, Foot, Para, WorkBar } from './bits';
import { backUp, bringBack, sayBack, sayFailed } from './jobs';
import { canStop, codeOf, jobError, partDone, passwordProblem } from './states';

const LONGEST = 200;

/**
 * Work that belongs to a panel: it stops when the panel closes. A new file that is half written is deleted then, an older one that was
 * chosen is as it was (or, once it is being replaced, is finished), and one that is half read has changed nothing.
 */
function createWork() {
  let [here, running] = [true, false];
  return {
    here: () => here,
    running: () => running,
    run: (on: boolean) => { running = on; },
    open: () => { here = true; },
    close: () => {
      here = false;
      if (running) Glint.cancelBackup();
    },
  };
}
function useWork() {
  const [work] = useState(createWork);
  useEffect(() => {
    work.open();
    return work.close;
  }, [work]);
  return work;
}

function Working({ title, progress, onStop }: { title: string; progress: BackupProgress | null; onStop?: () => void }) {
  const counted = progress && 'total' in progress ? BACKUP.progress(progress.done, progress.total) : '';
  return (
    <Body>
      <View style={styles.working} accessibilityLiveRegion="polite">
        <Txt t="settingsRow">{title}</Txt>
        {counted ? <Txt t="rowText" color={K.text2}>{counted}</Txt> : null}
      </View>
      <WorkBar part={partDone(progress)} label={title} />
      {onStop ? <MainButton label={BACKUP.cancel} tone="tile" sound="off" onPress={onStop} style={styles.stop} /> : null}
    </Body>
  );
}

/** One file, locked with a password. The warning comes first: nobody can open it without. */
export function BackupPanel({ onBack }: { onBack: () => void }) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BackupProgress | null>(null);
  const [without, setWithout] = useState(0); // saved, but not all of it could be opened
  const work = useWork();
  const problem = passwordProblem(password, again);

  const start = async () => {
    if (work.running() || problem !== null) return;
    work.run(true);
    setProgress(null);
    setRunning(true);
    const r = await backUp(password, setProgress);
    work.run(false);
    if (!work.here()) return;
    setRunning(false);
    if (r.end === 'failed') return sayFailed(r.text, () => { if (work.here()) void start(); });
    if (r.end !== 'saved') return;
    fx('done');
    message.show({ text: BACKUP.saved, icon: 'ok' });
    if (r.skipped > 0) setWithout(r.skipped);
    else onBack();
  };

  if (running) {
    return (
      <>
        <PanelHeader title={DATA.backup} onBack={onBack} />
        <Working title={progress?.phase === 'key' ? BACKUP.key : progress?.phase === 'save' ? BACKUP.saving : BACKUP.doing} progress={progress} onStop={canStop(progress) ? () => Glint.cancelBackup() : undefined} />
      </>
    );
  }
  if (without > 0) {
    return (
      <>
        <PanelHeader title={BACKUP.saved} onBack={onBack} />
        <View style={styles.text}><Para tone="warn">{BACKUP.skipped(without)}</Para></View>
      </>
    );
  }
  return (
    <>
      <PanelHeader title={DATA.backup} onBack={onBack} />
      <View style={styles.text}>
        <Para>{BACKUP.text}</Para>
        <Para tone="warn">{BACKUP.warning}</Para>
      </View>
      <Body>
        <Field label={BACKUP.password} placeholder={BACKUP.password} value={password} onChange={setPassword} max={LONGEST} secureTextEntry={!show} autoCapitalize="none" returnKeyType="next" />
        <Field label={BACKUP.again} placeholder={BACKUP.again} value={again} onChange={setAgain} max={LONGEST} secureTextEntry={!show} autoCapitalize="none" returnKeyType="done" onSubmitEditing={() => void start()} />
        <Txt t="note" color={problem === BACKUP.differ ? K.amberText : K.text2} accessibilityLiveRegion="polite" style={styles.hint}>{problem || ' '}</Txt>
        <Group><ToggleRow title={BACKUP.show} on={show} onChange={setShow} /></Group>
        <MainButton label={BACKUP.choose} disabled={problem !== null} onPress={() => void start()} />
      </Body>
    </>
  );
}

/** The file, its password, and then its places are added to the ones that are here. */
export function RestorePanel({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const { keepFor } = useSettings();
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [phase, setPhase] = useState<'ask' | 'reading' | 'adding'>('ask');
  const [progress, setProgress] = useState<BackupProgress | null>(null);
  const work = useWork();
  const choosing = useRef(false);

  const choose = async () => {
    if (choosing.current) return;
    choosing.current = true;
    try {
      const f = await Glint.openFile('*/*'); // file apps don't know this kind
      if (!f || !work.here()) return;
      setFile(f);
      setPassword('');
      setWrong(false);
    } catch (e) {
      sayFailed(jobError(codeOf(e)) ?? RESTORE.notBackup);
    } finally {
      choosing.current = false;
    }
  };
  const start = async () => {
    if (!file || !password || work.running()) return;
    work.run(true);
    setWrong(false);
    setProgress(null);
    setPhase('reading');
    const r = await bringBack(file.uri, password, {
      progress: setProgress,
      adding: () => {
        work.run(false); // it can't be stopped any more, only finished
        setPhase('adding');
      },
      stopped: () => !work.here(),
    });
    work.run(false);
    // Said on whichever page is there now
    if (r.end === 'back') {
      sayBack(r);
      if (work.here()) onDone();
      return;
    }
    if (!work.here()) return;
    setPhase('ask');
    if (r.end !== 'failed') return;
    if (r.wrong) {
      fx('no');
      setWrong(true);
    } else sayFailed(r.text);
  };

  if (phase !== 'ask') {
    const adding = phase === 'adding';
    return (
      <>
        <PanelHeader title={DATA.restore} onBack={onBack} />
        <Working title={adding ? RESTORE.adding : RESTORE.doing} progress={adding ? null : progress} onStop={adding ? undefined : () => Glint.cancelBackup()} />
      </>
    );
  }
  return (
    <>
      <PanelHeader title={DATA.restore} onBack={onBack} />
      <View style={styles.text}><Para>{RESTORE.text}</Para></View>
      <Body>
        {file ? (
          <>
            <Group><ValueRow title={RESTORE.file} value={file.name || RESTORE.other} opens="page" onPress={() => void choose()} /></Group>
            <Field label={RESTORE.password} placeholder={RESTORE.password} value={password} onChange={(t) => { setPassword(t); setWrong(false); }} max={LONGEST} secureTextEntry={!show} autoCapitalize="none" returnKeyType="done" onSubmitEditing={() => void start()} />
            {wrong ? <Txt t="note" color={K.amberText} accessibilityLiveRegion="assertive" style={styles.hint}>{RESTORE.wrong}</Txt> : null}
            <Group><ToggleRow title={BACKUP.show} on={show} onChange={setShow} /></Group>
            <MainButton label={RESTORE.open} disabled={!password} onPress={() => void start()} />
          </>
        ) : <MainButton label={RESTORE.choose} onPress={() => void choose()} />}
        {keepFor === 'always' ? null : <Foot>{RESTORE.keepNote(DATA.keep[keepFor])}</Foot>}
      </Body>
    </>
  );
}

const styles = StyleSheet.create({
  text: { paddingHorizontal: 24, gap: 12, paddingBottom: 18 },
  hint: { paddingHorizontal: 18, marginTop: -4 },
  working: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: 12, paddingHorizontal: 8 },
  stop: { marginTop: 8 },
});
