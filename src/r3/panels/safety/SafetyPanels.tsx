import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { CALL, COMMON, CORRECT, FIND, REPORT, SAFE, SHOW, STEPS, TELL } from '../../data/copy';
import { db, NAME_MAX, useFind, usePlaces } from '../../data';
import type { Case, CloseWhy } from '../../data/types';
import { fx } from '../../fx';
import { ActionTiles, Field, Group, Hairline, MainButton, message, PanelHeader, StepList, Txt, ValueRow } from '../../parts';
import { sayNotSaved } from '../../screens/common';
import { links } from '../../screens/links';
import { K, S } from '../../tokens';
import type { PanelMenu } from '../find/FindPanel';
import { currentStep } from './emergency';
import { dial, useEmergency } from './useEmergency';

const showMessage = () => router.navigate(links.message);
const openReport = (placeId: string, findId: string) => router.navigate(links.report({ kind: 'find', placeId, findId }));

/** The case of a confirmed camera that is still open. */
function useOpenCase(placeId: string, findId: string): Case | null {
  const { view } = useFind(placeId, findId);
  return view?.case && view.case.closedAt === null ? view.case : null;
}

/** 064. Always the first thing after "It's a camera". It says that everything is saved only when it is. */
export function SafePanel({ placeId, findId, onSafe, onLeaving, onClose }: {
  placeId: string; findId: string; onSafe: () => void; onLeaving: () => void; onClose: () => void;
}) {
  const kept = useOpenCase(placeId, findId) !== null;
  const { saveError } = usePlaces();
  return (
    <>
      <PanelHeader title={SAFE.title} sub={kept && !saveError ? SAFE.text : SAFE.textOnly} onClose={onClose} />
      <View style={styles.tiles}>
        <ActionTiles items={[
          { key: 'yes', label: SAFE.yes, icon: 'check', onPress: onSafe },
          { key: 'go', label: SAFE.leaving, icon: 'exit', onPress: onLeaving },
        ]} />
      </View>
    </>
  );
}

/** 065. One tap each: the dialler, the message, or on to the steps. */
export function LeaveFirstPanel({ onOut, onNoDialler, onClose }: { onOut: () => void; onNoDialler: () => void; onClose: () => void }) {
  const { now } = useEmergency();
  return (
    <>
      <PanelHeader title={SAFE.go.title} sub={SAFE.go.text} onClose={onClose} />
      <Txt t="detail" color={K.text2} style={styles.text}>{SAFE.go.waits}</Txt>
      <View style={styles.tiles}>
        <ActionTiles items={[
          { key: 'call', label: CALL.button(now.number), icon: 'call', onPress: () => { if (!dial(now.number)) onNoDialler(); } },
          { key: 'show', label: SHOW.open, icon: 'message', onPress: showMessage },
          { key: 'out', label: SAFE.go.out, icon: 'check', onPress: onOut },
        ]} />
      </View>
    </>
  );
}

/** 066. Ticked in any order, and kept at once. */
export function StepsPanel({ placeId, findId, onCall, onTell, onPoliceRef, onFinish, onClose }: {
  placeId: string; findId: string; onCall: () => void; onTell: () => void; onPoliceRef: () => void; onFinish: () => void; onClose: () => void;
}) {
  const open = useOpenCase(placeId, findId);
  const { now } = useEmergency();
  // Without a case the steps still help: then the ticks last as long as this panel
  const [loose, setLoose] = useState<boolean[]>(() => STEPS.list.map(() => false));
  const done = open?.steps ?? loose;
  const at = currentStep(done);
  const tick = (key: string, on: boolean) => {
    const i = Number(key) as 0 | 1 | 2 | 3 | 4;
    if (!open) setLoose(loose.map((x, k) => (k === i ? on : x)));
    else if (!db.setStep(placeId, open.id, i, on)) sayNotSaved();
  };
  const police = open !== null && (done[2] || open.policeRef !== '');
  const tell = at === 4;
  return (
    <>
      <PanelHeader title={STEPS.title} sub={at === null ? STEPS.allDone : STEPS.sub(at)} onClose={onClose} />
      <StepList steps={STEPS.list.map((s, i) => ({ key: String(i), title: s.title, sub: s.text, done: done[i] }))} onToggle={tick} />
      {police || tell ? (
        <Group style={styles.rows}>
          {police ? <ValueRow title={REPORT.policeRef} value={open.policeRef || undefined} opens="page" onPress={onPoliceRef} /> : null}
          {tell ? <ValueRow title={TELL.title} opens="page" onPress={onTell} /> : null}
        </Group>
      ) : null}
      <View style={[styles.tiles, styles.after]}>
        <ActionTiles equal items={[
          { key: 'report', label: STEPS.openReport, icon: 'doc', onPress: () => openReport(placeId, findId) },
          { key: 'call', label: CALL.button(now.number), icon: 'call', onPress: onCall },
          { key: 'finish', label: STEPS.finish, icon: 'check', sound: null, onPress: () => { fx('done'); onFinish(); } },
        ]} />
      </View>
    </>
  );
}

/** The number the police gave: it goes into the report. */
export function PoliceRefPanel({ placeId, findId, onBack }: { placeId: string; findId: string; onBack: () => void }) {
  const open = useOpenCase(placeId, findId);
  const [text, setText] = useState(open?.policeRef ?? '');
  const save = () => {
    if (!open || !db.setPoliceRef(placeId, open.id, text)) return sayNotSaved();
    fx('done');
    onBack();
  };
  return (
    <>
      <PanelHeader title={REPORT.policeRef} onBack={onBack} />
      <View style={styles.form}>
        <Field label={REPORT.policeRef} placeholder={REPORT.policeRef} value={text} onChange={setText} max={NAME_MAX} autoCapitalize="characters" returnKeyType="done" onSubmitEditing={save} />
        <MainButton label={COMMON.save} onPress={save} />
      </View>
    </>
  );
}

/** 067. The country is a guess from the network or the SIM, and a choice. `noDialler`: this phone already failed to open one. */
export function CallPanel({ noDialler, onMenu, onNotNow, onClose }: {
  noDialler: boolean; onMenu: (menu: PanelMenu) => void; onNotNow: () => void; onClose: () => void;
}) {
  const { now, choices, choose } = useEmergency();
  const { number, country } = now;
  const [failed, setFailed] = useState<string | null>(noDialler ? number : null);
  const call = (n: string) => setFailed(dial(n) ? null : n);
  return (
    <>
      <PanelHeader title={CALL.title(number)} sub={country ? CALL.sub(country.name) : CALL.subUnknown} onClose={onClose} />
      <View style={styles.form}>
        <Group>
          <ValueRow
            title={CALL.country} value={country?.name ?? CALL.otherCountry} opens="menu"
            onPress={(anchor) => onMenu({
              anchor, label: CALL.country,
              items: choices.map((c) => ({ key: c.code, label: c.name, sub: c.number, checked: c.on, onPress: () => { setFailed(null); choose(c.code); } })),
            })}
          />
          {country?.helpline ? <ValueRow title={CALL.helpline} value={country.helpline} opens="page" onPress={() => call(country.helpline ?? '')} /> : null}
        </Group>
        {failed ? (
          <View accessible accessibilityLiveRegion="assertive" style={styles.failed}>
            <Txt t="cardTitle" center selectable>{failed}</Txt>
            <Txt t="detail" center color={K.amberText}>{CALL.noDialler}</Txt>
          </View>
        ) : null}
        <ActionTiles items={[
          { key: 'call', label: CALL.button(number), icon: 'call', onPress: () => call(number) },
          { key: 'show', label: SHOW.open, icon: 'message', onPress: showMessage },
          { key: 'no', label: CALL.notNow, icon: 'close', onPress: onNotNow },
        ]} />
      </View>
    </>
  );
}

/** 069. */
export function TellPanel({ placeId, findId, onDone, onBack }: { placeId: string; findId: string; onDone: () => void; onBack: () => void }) {
  const open = useOpenCase(placeId, findId);
  const done = () => {
    if (open && !db.setStep(placeId, open.id, 3, true)) sayNotSaved();
    fx('done');
    onDone();
  };
  return (
    <>
      <PanelHeader title={TELL.title} onBack={onBack} />
      <View style={styles.list}>
        {TELL.list.map((x, i) => (
          <View key={x.title}>
            {i > 0 ? <Hairline /> : null}
            <View accessible style={styles.who}>
              <Txt t="rowTitle">{x.title}</Txt>
              <Txt t="detail" color={K.text2}>{x.text}</Txt>
            </View>
          </View>
        ))}
      </View>
      <View style={styles.tiles}>
        <ActionTiles items={[
          { key: 'report', label: STEPS.openReport, icon: 'doc', onPress: () => openReport(placeId, findId) },
          { key: 'done', label: COMMON.done, icon: 'check', sound: null, onPress: done },
        ]} />
      </View>
    </>
  );
}

/** 072. "It's fine" about a camera that was confirmed. The reason was already chosen; the report will give it. */
export function CorrectPanel({ placeId, findId, why, onClose }: { placeId: string; findId: string; why: CloseWhy; onClose: () => void }) {
  const open = useOpenCase(placeId, findId);
  const close = () => {
    const ok = open ? db.closeCase(placeId, open.id, why) : (db.decide(placeId, findId, why), true);
    const rec = db.getPlace(placeId).rec;
    if (!ok || rec?.finds.find((f) => f.id === findId)?.userVerdict !== why) return sayNotSaved();
    fx('done');
    // Whoever got the first report should get the corrected one too
    const sent = rec.reports.some((r) => r.kind === 'find' && r.findId === findId);
    message.show({
      text: FIND.fineWhy[why].toast, icon: 'ok', ...(sent ? { action: STEPS.openReport, onAction: () => openReport(placeId, findId) } : {}),
    });
    onClose();
  };
  return (
    <>
      <PanelHeader title={CORRECT.title} sub={CORRECT.text} onClose={onClose} />
      <View style={styles.tiles}>
        <ActionTiles items={[
          { key: 'close', label: CORRECT.close, icon: 'check', sound: null, onPress: close },
          { key: 'keep', label: CORRECT.keep, icon: 'flag', onPress: onClose },
        ]} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  tiles: { paddingHorizontal: S.side, paddingTop: 4 },
  after: { paddingTop: 14 },
  text: { paddingHorizontal: 24, paddingBottom: 14 },
  rows: { marginHorizontal: S.side, marginTop: 8 },
  form: { paddingHorizontal: S.side, gap: 14 },
  failed: { gap: 2, paddingHorizontal: 12 },
  list: { paddingHorizontal: 24, paddingBottom: 6 },
  who: { gap: 2, paddingTop: 12, paddingBottom: 14 },
});
