import { type ReactNode, useEffect, useState } from 'react';
import { Linking, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import Glint from '@glint';

import { CAMERA, WIFI } from '../../data/copy';
import { CameraPill, Glass, Press, Shutter, Txt } from '../../parts';
import { type WifiState, wifiNote, wifiPill } from '../../scan/wifi';
import { usePermission } from '../../shell';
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

  const start = async () => {
    if (!allowed && (await permission.ask()) !== 'granted') return wifi.refused();
    await wifi.start();
  };
  const pill = wifiPill(state);
  const hints = state.phase === 'done' ? (state.answer?.hints ?? []) : [];

  return (
    <>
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
  noTabs: { height: Z.minTouch + 20 },
});
