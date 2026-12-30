import { type ReactNode, useEffect, useState } from 'react';
import { AccessibilityInfo, Linking, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import Glint from '@glint';

import { settings } from '@/lib/settings';

import { CAMERA, WIFI } from '../../data/copy';
import { WIFI_ASK } from '../../data/copyLegal';
import { ActionTiles, CameraPill, Glass, Panel, PanelHeader, Press, Shutter, Txt } from '../../parts';
import { beforeWifi } from '../../scan/gate';
import { type WifiState, wifiNote, wifiPill } from '../../scan/wifi';
import { useBack, usePermission } from '../../shell';
import { K, S, Z } from '../../tokens';
import { sayNotSaved } from '../common';
import { CameraBottom, CameraTop, type ModeOptions } from './Frame';
import type { Session } from './session';

/** Asked once: it depends on the Android version and on how the app was built. An older build can't tell, and needs none. */
const asksAndroid = () => typeof Glint.localNetworkPermissionNeeded === 'function' && Glint.localNetworkPermissionNeeded();

/** 081 to 083. Nothing is asked of the network before the button is pressed. It works without the camera too. */
export function WifiMode({ session, state, tabs, options, torch, onBack, onRoom }: {
  session: Session; state: WifiState; tabs: ReactNode; options: ModeOptions; torch: ReactNode; onBack: () => void;
  /** "Look for it": the way to find it is to scan the room */
  onRoom: () => void;
}) {
  const { wifi } = session;
  const [needed] = useState(asksAndroid);
  const permission = usePermission('network');
  const running = state.phase === 'running';
  const allowed = !needed || permission.status === 'granted';

  // Allowed in Android's settings since
  useEffect(() => {
    if (allowed && state.phase === 'off') wifi.reset();
  }, [allowed, state.phase, wifi]);
  const lost = state.answer?.saved === false;
  useEffect(() => {
    if (lost) sayNotSaved();
  }, [lost]);

  // Before the first check, once: what it asks, and where it may be used. Nothing is sent before that
  const [asking, setAsking] = useState(false);
  const notNow = () => setAsking(false);
  useBack('panel', asking, notNow);
  useEffect(() => {
    if (asking) AccessibilityInfo.announceForAccessibility(WIFI_ASK.title);
  }, [asking]);
  const start = async () => {
    if (beforeWifi(settings.get().wifiRead) === 'ask') return setAsking(true);
    if (!allowed && (await permission.ask()) !== 'granted') return wifi.refused();
    await wifi.start();
  };
  const pill = wifiPill(state);
  const hints = state.phase === 'done' ? (state.answer?.hints ?? []) : [];

  return (
    <>
      <View pointerEvents="box-none" importantForAccessibility={asking ? 'no-hide-descendants' : 'auto'} style={StyleSheet.absoluteFill}>
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim]} />
        <CameraTop onBack={options.open ? null : onBack} right={running ? null : options.button}>
          <CameraPill text={pill.text} warn={pill.warn} options={options.open} />
        </CameraTop>
        <CameraBottom
          above={
            <View>
              {state.phase === 'off' ? (
                <Card
                  title={WIFI.off} text={WIFI.offText} action={WIFI.turnOn}
                  onAction={permission.status === 'blocked' ? permission.openSettings : () => void start()}
                />
              ) : state.phase === 'noNetwork' ? (
                <Card title={WIFI.noNetwork} text={WIFI.noNetworkText} action={WIFI.openWifi} onAction={() => void Linking.sendIntent('android.settings.WIFI_SETTINGS').catch(() => {})} />
              ) : hints.length > 0 ? (
                <Hints>
                  {hints.map((h) => <Card key={h.ip} title={h.name} text={h.why} spoken={WIFI.spoken(h.name, h.why)} action={WIFI.look} onAction={onRoom} />)}
                </Hints>
              ) : null}
              <Txt t="pill" center color={K.textOnCamera} style={styles.note} accessibilityLiveRegion="polite">{wifiNote(state)}</Txt>
              {running ? <View style={styles.noTabs} /> : tabs}
            </View>
          }
          button={running
            ? <Shutter mode="stop" label={WIFI.stop} progress={state.part ?? undefined} onPress={wifi.stop} />
            : <Shutter mode="ready" label={CAMERA.check} onPress={() => void start()} />}
          right={torch}
          hint=""
        />
      </View>
      <Panel open={asking} id="wifiAsk" label={WIFI_ASK.title} dim onClose={asking ? notNow : undefined}>
        <PanelHeader title={WIFI_ASK.title} onClose={notNow} />
        <Txt t="detail" color={K.text2} style={styles.ask}>{WIFI_ASK.text}</Txt>
        <ActionTiles
          style={styles.tiles}
          items={[
            { key: 'yes', label: WIFI_ASK.yes, icon: 'wifi', onPress: () => { settings.set({ wifiRead: WIFI_ASK.version }); setAsking(false); void start(); } },
            { key: 'no', label: WIFI_ASK.no, icon: 'close', onPress: notNow },
          ]}
        />
      </Panel>
    </>
  );
}

/** More than two are scrolled: the button must stay where it is. */
function Hints({ children }: { children: ReactNode }) {
  const { height } = useWindowDimensions();
  return <ScrollView style={{ flexGrow: 0, maxHeight: height * 0.36 }} contentContainerStyle={styles.hints} showsVerticalScrollIndicator={false}>{children}</ScrollView>;
}

/** A glass card with an amber dot: it is something to look into, not something that was found. */
function Card({ title, text, spoken, action, onAction }: { title: string; text: string; spoken?: string; action: string; onAction: () => void }) {
  return (
    <Glass look="card" radius={33} style={styles.card}>
      <View style={styles.dot} />
      <View style={styles.words} accessible accessibilityLabel={spoken ?? `${title}. ${text}`}>
        <Txt t="rowTitle">{title}</Txt>
        <Txt t="pill" color={K.amberText} style={styles.why}>{text}</Txt>
      </View>
      <Press label={spoken ? `${action}, ${title}` : action} onPress={onAction} style={styles.white}><Txt t="rowTitle" center color="#15181A">{action}</Txt></Press>
    </Glass>
  );
}

const styles = StyleSheet.create({
  dim: { backgroundColor: 'rgba(0,0,0,0.35)' },
  hints: { gap: 8 },
  card: { marginHorizontal: S.side, minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 13, paddingLeft: 22, paddingRight: 6, paddingVertical: 6 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: K.amber },
  words: { flex: 1, minWidth: 0 },
  why: { fontFamily: 'RedHatText-Medium' },
  white: { minHeight: 54, maxWidth: '50%', borderRadius: 27, paddingHorizontal: 21, paddingVertical: 8, justifyContent: 'center', backgroundColor: '#FFFFFF' },
  note: { fontFamily: 'RedHatText-Medium', marginHorizontal: 32, marginTop: 10, marginBottom: 10 },
  ask: { paddingHorizontal: 24, lineHeight: 20 },
  tiles: { paddingHorizontal: S.side, paddingTop: 16 },
  noTabs: { height: Z.minTouch + 20 },
});
