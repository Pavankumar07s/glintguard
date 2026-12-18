import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { ScrollView, Share, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton, TextButton, TopBar } from '@/ui/controls';
import { C, F, MARGIN, T } from '@/ui/theme';

/** Pass/fail colours for developer pages only (the product UI never shows a "pass"). */
export const DEV = { ok: '#7FD6A0', bad: C.danger, unknown: C.muted, warn: '#F2C46D' };

/** Shell for developer pages: dark top bar with back, a title tag, optional "Share log", scrolling body. */
export function DevScreen({ title, tag, log, scroll = true, children }: {
  title: string; tag?: string; log?: () => string; scroll?: boolean; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const body = scroll ? (
    <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 24 }]}>{children}</ScrollView>
  ) : (
    <View style={[styles.body, { flex: 1, paddingBottom: insets.bottom + 16 }]}>{children}</View>
  );
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={<IconButton icon="back" label="Back" onPress={() => router.back()} />}
        title={title}
        right={
          <>
            {tag ? <Text style={[T.label, { marginRight: log ? 0 : 16 }]}>{tag}</Text> : null}
            {log ? <TextButton label="Share log" onPress={() => Share.share({ message: log() })} /> : null}
          </>
        }
      />
      {body}
    </View>
  );
}

export function DevCard({ title, meta, children, style }: { title?: string; meta?: string; children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.card, style]}>
      {title ? <Text style={T.bodyStrong}>{title}</Text> : null}
      {meta ? <Text style={[T.mono, { marginBottom: 6 }]}>{meta}</Text> : null}
      {children}
    </View>
  );
}

/** ✓ / ✗ / ? line with an optional mono note. */
export function Check({ label, ok, note }: { label: string; ok: boolean | undefined; note?: string }) {
  const color = ok === undefined ? DEV.unknown : ok ? DEV.ok : DEV.bad;
  return (
    <View style={styles.check}>
      <Text style={[styles.mark, { color }]}>{ok === undefined ? '?' : ok ? '✓' : '✗'}</Text>
      <Text style={[T.body, { flex: 1 }]}>{label}</Text>
      {note ? <Text style={[T.mono, { maxWidth: '50%', textAlign: 'right' }]} numberOfLines={2}>{note}</Text> : null}
    </View>
  );
}

/** Key / value pair in two columns. */
export function KV({ k, v }: { k: string; v: string }) {
  return (
    <View style={styles.check}>
      <Text style={[T.caption, { width: 120 }]}>{k}</Text>
      <Text style={[T.mono, { flex: 1, color: C.ink }]}>{v}</Text>
    </View>
  );
}

/** Monospace log line, coloured by level. */
export function LogLine({ text, level = 'info' }: { text: string; level?: 'info' | 'ok' | 'bad' | 'warn' }) {
  const color = level === 'ok' ? DEV.ok : level === 'bad' ? DEV.bad : level === 'warn' ? DEV.warn : C.ink;
  return <Text style={[styles.log, { color }]} selectable>{text}</Text>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  body: { paddingHorizontal: MARGIN, gap: 12, paddingTop: 4 },
  card: { backgroundColor: C.raised, borderRadius: 16, padding: 16, gap: 2 },
  check: { flexDirection: 'row', alignItems: 'center', minHeight: 30, gap: 10 },
  mark: { fontFamily: F.monoMedium, fontSize: 15, width: 16, textAlign: 'center' },
  log: { fontFamily: F.mono, fontSize: 12, lineHeight: 18 },
});
