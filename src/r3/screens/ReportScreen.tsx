import Constants from 'expo-constants';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import Glint from '@glint';
import { useExplanation } from '@/lib/explain';

import { COMMON, PLACES, REPORT } from '../data/copy';
import { db, readPicture, reportOfFind, reportOfPlace, type ReportView, toSpec, usePlace } from '../data';
import { zoneAt } from '../data/dates';
import type { Made } from '../data/report';
import type { PlaceRecord } from '../data/types';
import { fx } from '../fx';
import { ActionTiles, MainButton, message, PanelHeader, Press, Icon, Txt } from '../parts';
import { AiLine, aiNote } from '../panels/find';
import { markOf, type OwnPicture, withOwn } from '../report/mark';
import { ReportPage } from '../report/ReportPage';
import { useOwnRoom } from '../report/roomPicture';
import { summaryOfFind, summaryOfPlace, summaryText } from '../report/summary';
import { PanelScreen, ToggleRow, usePanels } from '../shell';
import { K, S } from '../tokens';
import { InSpace, PlaceProblem, useSaveError } from './common';
import { phoneModel } from './camera/session';
import { links, up } from './links';

type Params = { kind: 'find' | 'checked'; placeId: string; findId?: string };
type Panels = { report: undefined; who: undefined };

/** This app, this phone, and the time with its zone: for the end of the page. */
const madeNow = (): Made => {
  const at = Date.now();
  return { appVersion: Constants.expoConfig?.version ?? '', phoneModel: phoneModel(), at, zone: zoneAt(at) };
};

const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/**
 * /r3/report: 070, 071, 073 and 074. `kind=find` needs a findId; once its case is closed that is the corrected report.
 * `kind=checked`: every room of the place. The page shows exactly what the PDF will have in it.
 */
export function ReportScreen() {
  const { kind, placeId, findId } = useLocalSearchParams<Params>();
  const { state, rec } = usePlace(placeId ?? null);
  const about = kind === 'checked' ? null : (findId ?? '');
  if (rec && (about === null || reportOfFind(rec, about))) return <Report key={`${placeId}/${about}`} rec={rec} findId={about} />;
  return (
    <View style={[styles.root, styles.middle]}>
      <PlaceProblem
        state={state === 'ready' ? 'missing' : state} gone={rec ? REPORT.gone : PLACES.gone} onRetry={() => void db.load(placeId)} onPlaces={up.toPlaces}
      />
    </View>
  );
}

function Report({ rec, findId }: { rec: PlaceRecord; findId: string | null }) {
  const nav = usePanels<Panels>('report');
  const inFront = useIsFocused();
  useSaveError();
  const [hideUnit, setHideUnit] = useState(false);
  const [asked, setAsked] = useState(false); // "Who should get it?", once for each report
  const [made] = useState(madeNow);
  const bare = useMemo(() => (findId === null ? null : reportOfFind(rec, findId)), [rec, findId]);
  // A corrected report only says what changed
  const ai = useExplanation(() => (findId === null ? summaryOfPlace(rec) : bare?.record.kind === 'corrected' ? null : summaryOfFind(rec, findId)), 'r3-report');
  const { text: summary, byAi } = summaryText(ai);
  const view = useMemo(
    () => (findId === null ? reportOfPlace(rec, { hideUnit, summary, made }) : reportOfFind(rec, findId, { hideUnit, summary, mark: markOf(rec, findId), made })),
    [rec, findId, hideUnit, summary, made],
  );
  const note = !ai.template || (ai.source === 'model' && !byAi) ? null : aiNote(ai);
  // A corrected report has no dot. Its picture is the stored one
  const room = useOwnRoom(rec, bare && bare.record.kind !== 'corrected' ? findId : null);
  const { busy, send } = useSend(rec.place.id, view, inFront, room.ready);

  return (
    <PanelScreen<Panels>
      nav={nav}
      onBack={leave}
      top={
        <View style={styles.bar}>
          <Press label={COMMON.back} sound="tick" onPress={leave} style={styles.back}>
            <View style={styles.disc}><Icon name="back" stroke={2.1} /></View>
          </Press>
          <Txt t="barTitle" center heading style={styles.title}>{REPORT.title}</Txt>
          <View style={styles.back} />
        </View>
      }
      stage={(space) => (view ? (
        <>
          <ScrollView
            style={StyleSheet.absoluteFill} showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingTop: space.top + 14, paddingBottom: space.bottom + 24, paddingHorizontal: 24, gap: 10 }}
          >
            <ReportPage view={withOwn(view, room.own)} waiting={room.waiting} />
            <AiLine note={note} />
          </ScrollView>
          {/* The page slides away under the title */}
          <View pointerEvents="none" style={[styles.under, { height: space.top + 4 }]} />
        </>
      ) : <InSpace space={space}>{null}</InSpace>)}
      panels={{
        report: {
          label: REPORT.send, padBottom: 18, sounds: false,
          render: () => (
            <View style={styles.card}>
              <ToggleRow title={REPORT.hideUnit} on={hideUnit} onChange={setHideUnit} disabled={busy} />
              <MainButton label={REPORT.send} onPress={asked ? send : () => nav.open('who')} busy={busy} style={styles.send} />
            </View>
          ),
        },
        who: {
          label: REPORT.who.title,
          render: () => (
            <>
              <PanelHeader title={REPORT.who.title} onClose={() => void nav.back()} />
              <Txt t="detail" color={K.text2} style={styles.text}>{REPORT.who.text}</Txt>
              <ActionTiles
                style={styles.tiles}
                items={[
                  { key: 'send', label: REPORT.send, icon: 'share', sound: null, onPress: () => { setAsked(true); nav.back(); send(); } },
                  { key: 'not', label: REPORT.who.notNow, icon: 'close', onPress: () => void nav.back() },
                ]}
              />
            </>
          ),
        },
      }}
    />
  );
}

/**
 * Makes the PDF of what is on the page now, notes that it was made, and opens Android's share sheet. Nothing leaves the phone
 * before the user chooses an app there. "Try again" makes it afresh from what the page shows then, so that a room number that
 * was hidden in the meantime stays hidden.
 */
function useSend(placeId: string, view: ReportView | null, inFront: boolean, ownRoom: () => Promise<OwnPicture | null>): { busy: boolean; send: () => void } {
  const [busy, setBusy] = useState(false);
  const now = useRef({ view, inFront, busy: false, here: true });
  useEffect(() => {
    now.current.view = view;
    now.current.inFront = inFront;
  });
  useEffect(() => {
    const live = now.current;
    live.here = true;
    return () => { live.here = false; };
  }, []);

  const send = async () => {
    const live = now.current;
    if (!live.view || live.busy || !live.here) return;
    live.busy = true;
    setBusy(true);
    fx('tick');
    const doing = message.show({ text: REPORT.making, icon: 'work', stay: true });
    try {
      const own = await ownRoom();
      const page = withOwn(live.view, own);
      if (!page) return message.hide(doing);
      const images = new Map<string, string>();
      for (const { pictureId, uri: made } of page.pictures) {
        if (made) continue;
        const uri = await readPicture(pictureId).catch(() => null);
        if (uri) images.set(pictureId, uri);
      }
      const path = await Glint.makeReportPdf(JSON.stringify(toSpec(page, images)));
      // They went somewhere else: don't open a share sheet over that
      if (!live.here || !live.inFront) return message.hide(doing);
      await Glint.shareFile(path, 'application/pdf', REPORT.title);
      db.addReport(placeId, page.record);
      fx('fly');
      message.show({ text: REPORT.ready, icon: 'ok' });
    } catch {
      if (!live.here) return message.hide(doing);
      fx('no');
      message.show({ text: REPORT.failed, icon: 'bad', action: COMMON.tryAgain, onAction: () => void send() });
    } finally {
      live.busy = false;
      if (live.here) setBusy(false);
    }
  };
  return { busy, send: () => void send() };
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.night },
  middle: { alignItems: 'center', justifyContent: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: S.side - 2, marginVertical: -1 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  disc: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.12)' },
  title: { flex: 1 },
  under: { position: 'absolute', left: 0, right: 0, top: 0, backgroundColor: K.night },
  card: { paddingTop: 10 },
  text: { paddingHorizontal: 24, lineHeight: 20 },
  tiles: { paddingHorizontal: S.side, paddingTop: 16 },
  send: { marginHorizontal: S.side, marginTop: 8, minHeight: 52 },
});
