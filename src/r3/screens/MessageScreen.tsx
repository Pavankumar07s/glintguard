import { router, useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint from '@glint';

import { COMMON, MESSAGES, SHOW } from '../data/copy';
import { Icon, Press, Txt } from '../parts';
import { useBack } from '../shell';
import { links } from './links';

/** The bright page's own colours (screens/specs/068): it is not the paper of a report. */
const PAGE = '#F3F6F2';
const INK = '#10201A';
const INK_SOFT = '#4A5A53';
const KEY = 'rgba(16,32,26,0.08)';

const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

/** As bright as the phone can, and it stays on, for as long as this page is in front. */
function useBright(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const light = (brightness: number | null) => {
      try {
        Glint.darkWindow(brightness, brightness !== null);
      } catch {
        // it can still be read at the phone's own brightness
      }
    };
    light(1);
    // Going to the background lets go of it
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') light(1); });
    return () => {
      sub.remove();
      light(null);
    };
  }, [on]);
}

/** /r3/message: 068. To hold up to someone. Every language is in the app, so it needs no network. */
export function MessageScreen() {
  const insets = useSafeAreaInsets();
  const inFront = useIsFocused();
  const [tag, setTag] = useState(MESSAGES[0].tag);
  const now = MESSAGES.find((m) => m.tag === tag) ?? MESSAGES[0];
  useBright(inFront);
  useBack('showMessage', true, leave);
  return (
    <View style={[styles.root, { paddingTop: insets.top + 11, paddingBottom: Math.max(insets.bottom, 16) + 16 }]}>
      {inFront ? <StatusBar style="dark" /> : null}
      <Press label={COMMON.close} sound="close" onPress={leave} style={styles.close}>
        <View style={styles.disc}><Icon name="back" stroke={2.1} color={INK} /></View>
      </Press>
      <ScrollView style={styles.fill} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {/* Already very large: with more than 130% on top, long words would no longer fit on a line */}
        <Txt
          t="pageTitle" color={INK} heading accessibilityLiveRegion="polite" maxFontSizeMultiplier={1.3}
          style={[styles.text, now.tag === 'hi' && styles.tall]}
        >
          {now.text}
        </Txt>
      </ScrollView>
      <Txt t="subtitle" color={INK_SOFT} style={styles.hint}>{SHOW.hint}</Txt>
      <ScrollView
        horizontal style={styles.row} contentContainerStyle={styles.languages} showsHorizontalScrollIndicator={false}
        accessibilityRole="radiogroup" accessibilityLabel={SHOW.language}
      >
        {MESSAGES.map((m) => {
          const on = m.tag === tag;
          return (
            <Press key={m.tag} label={m.language} role="radio" state={{ checked: on }} sound="detent" onPress={() => setTag(m.tag)} style={[styles.language, on && styles.on]}>
              <Txt t="chip" color={on ? '#FFFFFF' : INK}>{m.language}</Txt>
            </Press>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PAGE },
  close: { width: 48, height: 48, marginLeft: 15, alignItems: 'center', justifyContent: 'center' },
  disc: { width: 46, height: 46, borderRadius: 23, backgroundColor: KEY, alignItems: 'center', justifyContent: 'center' },
  fill: { flex: 1 },
  body: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 26, paddingVertical: 16 },
  text: { fontSize: 41, lineHeight: 49, letterSpacing: -1 },
  tall: { lineHeight: 60, letterSpacing: 0 }, // Devanagari has marks above and below the line
  hint: { paddingHorizontal: 26, paddingTop: 12, paddingBottom: 26 },
  row: { flexGrow: 0 },
  languages: { paddingHorizontal: 20, gap: 8 },
  language: { minHeight: 48, borderRadius: 24, paddingHorizontal: 18, justifyContent: 'center', backgroundColor: KEY },
  on: { backgroundColor: INK },
});
