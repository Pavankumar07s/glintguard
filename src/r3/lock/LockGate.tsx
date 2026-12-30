import { type Href, router } from 'expo-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { BackHandler, Linking, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CALL } from '../data/copy';
import { LOCK } from '../data/copyDevice';
import { dial, useEmergency } from '../panels/safety/useEmergency';
import { Logo, MainButton, Txt } from '../parts';
import { K } from '../tokens';
import { pageOf } from './lateLink';
import { lock, useLock } from './lock';

/**
 * Round the whole app. Until it is unlocked for the first time no page is made at all, so a link from outside can't start the
 * camera behind the lock. After that the pages stay as they were, hidden and without a camera (useInFront), and with them a scan
 * that is paused.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const { on, locked, away } = useLock();
  const [opened, setOpened] = useState(!locked);
  if (!locked && !opened) setOpened(true);
  useLateLink(opened);
  const covered = locked || (on && away);
  return (
    <View style={styles.fill}>
      {opened ? (
        <View style={styles.fill} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'} pointerEvents={covered ? 'none' : 'auto'}>
          {children}
        </View>
      ) : null}
      {covered ? <LockPage locked={locked} /> : null}
    </View>
  );
}

/** The link the app was started with is kept by the router. One that comes later, before there are pages, is kept here. */
function useLateLink(opened: boolean) {
  const page = useRef<string | null>(null);
  useEffect(() => {
    if (opened) {
      if (page.current) router.navigate(page.current as Href);
      page.current = null;
      return;
    }
    const sub = Linking.addEventListener('url', ({ url }) => { page.current = pageOf(url); });
    return () => sub.remove();
  }, [opened]);
}

/** Not designed (docs/15-open-decisions.md), so it is made of the design's own parts. While the app is away only the logo is there. */
function LockPage({ locked }: { locked: boolean }) {
  const { ask, asking, away, failed } = useLock();
  const insets = useSafeAreaInsets();
  const { now: emergency } = useEmergency();
  const [noDialler, setNoDialler] = useState(false);

  useEffect(() => {
    if (ask && !away) void lock.open();
  }, [ask, away]);
  // Back leaves the app: there is nothing to go back to
  useEffect(() => {
    if (!locked) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp();
      return true;
    });
    return () => sub.remove();
  }, [locked]);

  return (
    <View style={[StyleSheet.absoluteFill, styles.page]}>
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]} bounces={false}>
        <View style={styles.middle}>
          <Logo size={72} />
          {locked ? (
            <>
              <Txt t="cardTitle" center heading style={styles.title}>{LOCK.title}</Txt>
              <Txt t="settingsRow" center color={failed ? K.amberText : K.text2} accessibilityLiveRegion="polite" style={styles.text}>{failed ? LOCK.failed : LOCK.text}</Txt>
            </>
          ) : null}
        </View>
        {locked ? (
          <View style={styles.buttons}>
            <MainButton label={LOCK.unlock} busy={asking} onPress={() => void lock.open()} />
            {/* The way to call for help is never behind a lock */}
            <MainButton label={CALL.button(emergency.number)} tone="tile" onPress={() => setNoDialler(!dial(emergency.number))} />
            {noDialler ? <Txt t="detail" center color={K.amberText} accessibilityLiveRegion="polite">{CALL.noDialler}</Txt> : null}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: K.night },
  page: { backgroundColor: K.night },
  body: { flexGrow: 1, paddingHorizontal: 20 },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 24 },
  title: { marginTop: 28 },
  text: { marginTop: 8, paddingHorizontal: 20 },
  buttons: { gap: 10 },
});
