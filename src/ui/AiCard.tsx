import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';

import Glint, { type AiDownloadEvent } from '@glint';
import { aiActions, aiAvailable, errorText, useAiStatus, useExplanation } from '@/lib/explain';
import type { ExplainState, ExplainStatus, Explained } from '@/lib/explain/types';
import { Icon } from './Icon';
import { TextButton } from './controls';
import { C, T } from './theme';

const STANDARD = 'Standard summary from the measurements.';
/** Only the final text is announced (a polite region on the streamed draft would re-announce every token). */
const FINAL: ExplainStatus[] = ['done', 'cached', 'fallback'];

/**
 * "What this means": the code-built summary appears at once; the on-device model may replace it with
 * plain-language prose. The model never decides anything; the measurements above it do.
 */
export function AiCardView({ title = 'WHAT THIS MEANS', state, compact, onGetAi, onModelReady, style }: {
  title?: string; state: ExplainState; compact?: boolean; onGetAi?: () => void;
  /** Called when a model lands while the card shows "no model"; the owner then asks again. */
  onModelReady?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const s = state.status;
  const draft = state.source === 'draft';
  const getAi = onGetAi ?? (() => router.push('/settings'));
  return (
    <View style={[styles.card, { padding: compact ? 16 : 20, marginTop: compact ? 8 : 16 }, style]}>
      <View style={styles.head}>
        <Icon name="spark" size={16} color={C.focus} />
        <Text style={[T.label, { marginLeft: 8 }]}>{title}</Text>
      </View>
      <Text style={[T.body, { marginTop: 8 }, draft && { color: C.muted }]} accessibilityLiveRegion={FINAL.includes(s) ? 'polite' : 'none'}>
        {state.text}
      </Text>
      {state.source === 'model' ? (
        <Foot text={`Written on this phone by ${state.modelName ?? 'the on-device model'}. It explains the measurements; it doesn’t decide.`} />
      ) : s === 'loading' ? (
        <Foot text="Starting the on-device model…" busy />
      ) : s === 'queued' || s === 'writing' ? (
        <Foot text="Writing a plain-language version on this phone…" busy />
      ) : s === 'skipped' ? (
        <Foot text={`${STANDARD} ${state.detail ? `${state.detail}, so the on-device model is paused.` : 'The on-device model is paused for now.'}`} />
      ) : s === 'paused' ? (
        <Foot text={`${STANDARD} The on-device model was paused. It tries again when you come back to this screen.`} />
      ) : s === 'error' ? (
        <Foot text={`${STANDARD} ${errorText(codedError(state))}`} />
      ) : s === 'no-model' || s === 'downloading' ? (
        <>
          <Foot text={STANDARD} />
          <GetAi onGetAi={getAi} onModelReady={onModelReady} />
        </>
      ) : (
        // off · unsupported · fallback
        <Foot text={STANDARD} />
      )}
    </View>
  );
}

type AiCardProps = {
  title?: string; scope?: string; make: () => Explained | null; compact?: boolean; onGetAi?: () => void; style?: StyleProp<ViewStyle>;
};

/**
 * Computes the explanation (template first, then the model) and renders the card. When a download finishes while
 * the card is on screen, the body remounts so useExplanation asks again (its key has no model availability in it).
 */
export function AiCard(props: AiCardProps) {
  const [round, setRound] = useState(0);
  return <AiCardBody key={round} {...props} onModelReady={() => setRound((n) => n + 1)} />;
}

function AiCardBody({ title, scope, make, compact, onGetAi, onModelReady, style }: AiCardProps & { onModelReady: () => void }) {
  const state = useExplanation(make, scope);
  if (!state.text) return null;
  return <AiCardView title={title} state={state} compact={compact} onGetAi={onGetAi} onModelReady={onModelReady} style={style} />;
}

function Foot({ text, busy }: { text: string; busy?: boolean }) {
  return (
    <View style={styles.foot}>
      {busy ? <ActivityIndicator size="small" color={C.muted} style={{ marginRight: 8 }} /> : null}
      <Text style={[T.caption, { flex: 1 }]}>{text}</Text>
    </View>
  );
}

/**
 * No model yet: "Get on-device AI" (opens Settings), or the download's progress, or "Resume download" when a
 * partial file is waiting. Its own component so useAiStatus only listens while this state is on screen.
 */
function GetAi({ onGetAi, onModelReady }: { onGetAi: () => void; onModelReady?: () => void }) {
  const { status, progress, refresh } = useAiStatus();
  const [err, setErr] = useState<string | null>(null);
  // the last download event before the user tapped Resume: its error is no longer shown
  const [seen, setSeen] = useState<AiDownloadEvent | null>(null);
  const m = status && status.models.length ? aiActions.selectedModel(status) : null;
  // any installed model ends "no model": the service falls back to it like it does for the selected one
  const anyInstalled = !!status?.models.some((x) => x.installed);
  const told = useRef(false);
  useEffect(() => {
    if (anyInstalled && onModelReady && !told.current) { told.current = true; onModelReady(); }
  }, [anyInstalled, onModelReady]);

  const live = progress && progress !== seen && progress.modelId === m?.id ? progress : null;
  const ended = !!live && (live.state === 'paused' || live.state === 'error' || live.state === 'done');
  const verifying = live?.state === 'verifying';
  const dl = ended ? null : live ? { bytes: live.bytes, total: live.total } : status?.downloading ?? null;
  const failed = live?.state === 'error' ? errorText(Object.assign(new Error(live.error ?? ''), { code: live.code })) : err;

  if (dl) {
    const pct = dl.total > 0 ? Math.min(100, Math.floor((dl.bytes / dl.total) * 100)) : 0;
    return (
      <View style={{ marginTop: 8 }}>
        <Foot text={verifying ? 'Checking the download…' : `Downloading the on-device model… ${pct}%`} busy />
        <View style={styles.bar}><View style={[styles.barFill, { width: `${verifying ? 100 : pct}%` }]} /></View>
      </View>
    );
  }
  if (anyInstalled || live?.state === 'done') {
    return <Foot text={onModelReady ? 'The on-device model is ready.' : 'The on-device model is ready. It’s used the next time you open this.'} />;
  }

  const partial = !!m && !m.installed && (m.partialBytes > 0 || live?.state === 'paused');
  const resume = () => {
    if (!m || meteredNow(!!status?.metered)) { onGetAi(); return; } // on mobile data, let Settings show the size first
    setErr(null);
    setSeen(progress);
    aiActions.download(m.id).then(refresh, (e: unknown) => { setErr(errorText(e)); refresh(); });
  };
  return (
    <>
      {failed ? <Text style={[T.caption, { marginTop: 6 }]}>{failed}</Text> : null}
      <TextButton
        label={partial ? 'Resume download' : 'Get on-device AI'}
        tone="focus"
        icon={partial ? 'download' : 'spark'}
        onPress={partial ? resume : onGetAi}
        style={{ marginLeft: -12, marginBottom: -8 }}
      />
    </>
  );
}

/** Read at tap time: the hook's status can be older than a Wi-Fi to mobile-data switch (critique minor 4). */
function meteredNow(fallback: boolean): boolean {
  if (!aiAvailable()) return fallback;
  try { return Glint.aiStatus().metered; } catch { return fallback; }
}

/** errorText reads `code` like a native CodedException. */
function codedError(s: ExplainState) {
  return Object.assign(new Error(s.detail ?? s.errorCode ?? ''), { code: s.errorCode ?? undefined });
}

const styles = StyleSheet.create({
  card: { backgroundColor: C.raised, borderRadius: 16 },
  head: { flexDirection: 'row', alignItems: 'center' },
  foot: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  bar: { height: 2, backgroundColor: C.rule, marginTop: 10, borderRadius: 1 },
  barFill: { height: 2, backgroundColor: C.focus, borderRadius: 1 },
});
