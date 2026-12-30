import Constants from 'expo-constants';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { type AiDownloadEvent, type AiModelId, type AiModelInfo, type AiStatus } from '@glint';
import { aiActions, aiAvailable, DEV_SIDELOAD_PORT, errorText, formatMB, useAiStatus } from '@/lib/explain';
import { settings, useSettings } from '@/lib/settings';
import { store } from '@/lib/store';
import { db } from '@/r3/data';
import { sweepsAsk } from '@/r3/screens/dev/sweeps';
import { CACHE, FLOOR_LAP, SHARP, SPHERE } from '@/r3/shell/roomLook';
import { Icon } from '@/ui/Icon';
import { Divider, IconButton, Row, SectionHead, Switch, TextButton, TopBar, Txt } from '@/ui/controls';
import { C, T } from '@/ui/theme';

const cycle = <V,>(list: V[], v: V) => list[(list.indexOf(v) + 1) % list.length];

/** Back to the first screen of the app the switch chose, with nothing of the other one left behind it. */
function openApp(round3: boolean) {
  settings.set({ round3 });
  if (router.canDismiss()) router.dismissAll();
  router.replace('/');
}

type Ask = { title: string; body: string; action: string; /** left out = Cancel */ no?: string; tone: 'danger' | 'focus'; run: () => void };

const codeOf = (e: unknown): string | null => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : null;
};
const mb = (b: number) => Math.round(b / 1e6);
const pctOf = (bytes: number, total: number) => (total > 0 ? Math.min(100, Math.floor((bytes / total) * 100)) : 0);
const secs = (ms: number) => (ms >= 0 ? (ms / 1000).toFixed(1) : '–');
const sizeName = (m: AiModelInfo) => (m.id === 'lfm25-350m-q8' ? 'Fast' : 'Detailed');

/** Selected model: the stored id when the catalog still has it, else the recommended one, else the first. */
function pickModel(s: AiStatus, id: AiModelId | null): AiModelInfo | null {
  return s.models.find((x) => x.id === id) ?? s.models.find((x) => x.recommended) ?? s.models[0] ?? null;
}

/** Metered right now, read at tap time: the hook's status can be older than a Wi-Fi to mobile-data switch. */
function meteredNow(fallback: boolean): boolean {
  if (!aiAvailable()) return fallback;
  try { return Glint.aiStatus().metered; } catch { return fallback; }
}

/** The two switches of the room picture and the room scan are prefs of the native side (docs/ROOMVIEW.md, 5.8). */
function prefOf(key: string): string | null {
  try { return Glint.getPref(key); } catch { return null; }
}
function setPref(key: string, value: string): string | null {
  try { Glint.setPref(key, value); } catch { /* it shows what is kept */ }
  return prefOf(key);
}

/** The raw room sweeps on this phone. An older native part keeps none. */
function keptSweeps(): number {
  try { return Glint.roomRawList().length; } catch { return 0; }
}

/** 12 Settings: only switches that change something real. */
export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const { at } = useLocalSearchParams<{ at?: string }>(); // 'developer' from the Round 3 home
  const list = useRef<ScrollViewInstance>(null);
  const jump = useRef(at === 'developer'); // until the user scrolls: rows above it still come in
  const ai = useAiStatus();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [replay, setReplay] = useState<string | null>(null);
  const [replayIdx, setReplayIdx] = useState(0);
  const [starting, setStarting] = useState<AiModelId | null>(null); // tapped Download, no progress event yet
  const [aiErr, setAiErr] = useState<{ modelId: AiModelId; e: unknown } | null>(null);
  const [selfTest, setSelfTest] = useState<string | null>(null);
  const [sharp, setSharp] = useState(() => prefOf(SHARP));
  const [cache, setCache] = useState(() => prefOf(CACHE));
  const [floor, setFloor] = useState(() => prefOf(FLOOR_LAP));
  const [sphere, setSphere] = useState(() => prefOf(SPHERE));
  const testing = useRef(false);
  const startingRef = useRef(false); // guards a fast double tap before `starting` re-renders
  const value = (v: string) => <Text style={[T.body, { color: C.muted, marginLeft: 16 }]}>{v}</Text>;
  const sens = { low: 'Low', standard: 'Standard', high: 'High' }[st.sensitivity];

  // ---- On-device AI state ----
  const status: AiStatus | null = ai.status;
  const refresh = useRef(ai.refresh);
  refresh.current = ai.refresh;
  const prog = ai.progress;
  const progRef = useRef(prog);
  progRef.current = prog;
  // The last download event the user moved past (Discard, Delete, Download, Retry): its error is no longer shown.
  const [seenProg, setSeenProg] = useState<AiDownloadEvent | null>(null);
  useEffect(() => {
    if (prog && (prog.state === 'done' || prog.state === 'paused' || prog.state === 'error')) refresh.current();
  }, [prog?.state, prog?.modelId]);
  // A stored id the catalog no longer has falls back to the recommended model (critique minor 21).
  useEffect(() => {
    if (status && st.aiModel !== null && !status.models.some((x) => x.id === st.aiModel)) settings.set({ aiModel: null });
  }, [status, st.aiModel]);

  // Trust a progress event only while a download is known to run, so a stale event never shows a ghost download.
  const running = starting !== null || !!status?.downloading;
  const live = running && prog && (prog.state === 'downloading' || prog.state === 'verifying') ? prog : null;
  const dlId: AiModelId | null = live?.modelId ?? status?.downloading?.modelId ?? starting;
  const m = status ? (status.models.find((x) => x.id === dlId) ?? pickModel(status, st.aiModel)) : null;
  const downloading = !!m && dlId === m.id;
  const verifying = downloading && live?.state === 'verifying';
  const dlBytes = live?.bytes ?? status?.downloading?.bytes ?? m?.partialBytes ?? 0;
  const dlTotal = live?.total ?? status?.downloading?.total ?? m?.bytes ?? 0;
  const dlPct = pctOf(dlBytes, dlTotal);
  const progErr = prog?.state === 'error' && prog !== seenProg && m && prog.modelId === m.id && !m.installed
    ? { code: prog.code, message: prog.error }
    : null;
  const err = aiErr && m && aiErr.modelId === m.id ? aiErr.e : progErr;

  const download = async (id: AiModelId, sourceUrl?: string) => {
    if (startingRef.current) return;
    startingRef.current = true;
    setAiErr(null);
    setSeenProg(progRef.current);
    setStarting(id);
    try {
      await aiActions.download(id, sourceUrl);
    } catch (e) {
      if (codeOf(e) !== 'E_AI_CANCELLED') setAiErr({ modelId: id, e }); // cancel is a pause, not an error
    } finally {
      startingRef.current = false;
      setStarting(null);
      refresh.current();
    }
  };
  const askDownload = (x: AiModelInfo) => {
    if (!meteredNow(!!status?.metered)) { void download(x.id); return; }
    setAsk({
      title: 'Download on mobile data?',
      body: `The model needs about ${formatMB(x.bytes - x.partialBytes)} more. You’re on a metered connection, so this may use your data allowance. Wi-Fi is better if you have it.`,
      action: 'Download',
      tone: 'focus',
      run: () => void download(x.id),
    });
  };
  const remove = (x: AiModelInfo, partial: boolean) => setAsk({
    title: partial ? 'Discard the partial download?' : 'Delete the AI model?',
    body: partial
      ? `This frees ${formatMB(x.partialBytes)}. The download starts again from the beginning next time.`
      : 'Explanations go back to the standard summary. You can download it again.',
    action: partial ? 'Discard' : 'Delete',
    tone: 'danger',
    run: async () => {
      setAiErr(null);
      setSeenProg(progRef.current);
      try {
        // A partial file changes no installed model, so running explanations and their cache stay as they are.
        if (partial) await Glint.aiDelete(x.id);
        else await aiActions.remove(x.id);
      } catch (e) {
        setAiErr({ modelId: x.id, e });
      }
      refresh.current();
    },
  });

  let statusLine: string;
  let action: ReactNode = null;
  if (!aiAvailable()) statusLine = 'Not available in this build';
  else if (!status || !m) statusLine = 'Checking…';
  else if (!status.supported || status.state === 'unsupported') statusLine = 'Not available on this phone';
  else if (verifying) statusLine = 'Checking the download…';
  else if (downloading) {
    statusLine = live || status.downloading
      ? `Downloading ${dlPct}% · ${mb(dlBytes)} of ${formatMB(dlTotal)}`
      : 'Starting the download…';
    action = <TextButton label="Cancel" tone="muted" onPress={() => aiActions.cancelDownload()} />;
  } else if (m.installed) {
    const loaded = (status.state === 'ready' || status.state === 'busy') && status.modelId === m.id && status.backend;
    statusLine = status.stuck
      ? 'Stuck. Restart GlintGuard to use the on-device model again.'
      : `Ready · ${formatMB(status.storageBytes)} on this phone${loaded ? ` · loaded on ${status.backend}` : ''}`;
    action = <TextButton label="Delete" tone="danger" onPress={() => remove(m, false)} />;
  } else if (err) {
    statusLine = errorText(err);
    action = <TextButton label={m.partialBytes > 0 ? 'Resume' : 'Retry'} tone="focus" onPress={() => askDownload(m)} />;
  } else if (m.partialBytes > 0) {
    statusLine = `Paused at ${pctOf(m.partialBytes, m.bytes)}% · ${mb(m.partialBytes)} of ${formatMB(m.bytes)}`;
    action = <TextButton label="Resume" tone="focus" onPress={() => askDownload(m)} />;
  } else {
    statusLine = `${formatMB(m.bytes)} download · not on this phone yet`;
    action = <TextButton label="Download" tone="focus" onPress={() => askDownload(m)} />;
  }
  const usable = !!status && !!m && status.supported && status.state !== 'unsupported';

  /** Off keeps nothing new. What is kept already are photos of rooms, so it asks once whether they go too. */
  const saveScans = (on: boolean) => {
    settings.set({ saveScans: on });
    const words = on ? null : sweepsAsk(keptSweeps());
    if (words) setAsk({ ...words, action: 'Delete', no: 'Keep', tone: 'danger', run: () => void Glint.roomRawDelete().catch(() => undefined) });
  };

  const runSelfTest = async () => {
    if (testing.current) return;
    testing.current = true;
    const core = aiActions.coreCheck(); // logs GLINT_AI_CORECHECK and the trace line itself
    const coreLine = `core ${core.pass}/${core.total}${core.failed.length ? ` (failed: ${core.failed.join(', ')})` : ''}`;
    // aiActions.selfTest uses the selected model when installed, else any installed one, like the cards do
    if (!usable || !status?.models.some((x) => x.installed) || status.downloading) {
      setSelfTest(`${coreLine} · no model ready for the generation test`);
      testing.current = false;
      return;
    }
    setSelfTest(`${coreLine} · running the model…`);
    try {
      const { result: r, verdict: v } = await aiActions.selfTest();
      const tps = r.decodeTokPerSec >= 0 ? r.decodeTokPerSec.toFixed(1) : '–';
      setSelfTest(`load ${secs(r.loadMs)} s · first word ${secs(r.firstTokenMs)} s · ${tps} tok/s · ${r.backend} · ${v.ok ? 'passed' : `fallback: ${v.reason}`} · ${coreLine}`);
    } catch (e) {
      setSelfTest(`${errorText(e)}${codeOf(e) ? ` (${codeOf(e)})` : ''} · ${coreLine}`);
    } finally {
      testing.current = false;
      refresh.current();
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar left={<IconButton icon="back" label="Back" onPress={() => router.back()} />} />
      <ScrollView ref={list} onScrollBeginDrag={() => { jump.current = false; }} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 32 }}>
        <Txt v="title" style={{ marginTop: 12, marginBottom: 20 }}>Settings</Txt>

        <SectionHead title="General" />
        <Divider />
        <Row icon="privacy" title="Save scans on this phone" subtitle="Raw scans for testing. Not encrypted, up to about 1.1 GB. Nothing is uploaded." trailing={<Switch label="Save scans on this phone" value={st.saveScans} onChange={saveScans} />} />
        <Divider />
        <Row icon="vibrate" title="Vibrate on capture" trailing={<Switch label="Vibrate on capture" value={st.vibration} onChange={(v) => settings.set({ vibration: v })} />} />
        <Divider />
        <Row icon="sound" title="Voice prompts" subtitle="Spoken guidance while you scan" trailing={<Switch label="Voice prompts" value={st.voice} onChange={(v) => settings.set({ voice: v })} />} />
        <Divider />
        {/* The first minute can set it, so it must be possible to take it back; also in the camera options */}
        <Row
          icon="sound" title="Say finds out loud" subtitle="A hidden camera may be able to hear too"
          onPress={() => settings.set({ sayFinds: cycle(['never', 'headphones', 'always'] as const, st.sayFinds) })}
          trailing={value({ never: 'Never', headphones: 'In headphones', always: 'Always' }[st.sayFinds])}
        />
        <Divider />
        {/* The Round 3 one while Round 3 is on (r3/shell/instead). Both come back here */}
        <Row icon="help" title="Show intro again" subtitle="How GlintGuard finds a lens, in 20 seconds" onPress={() => router.push('/intro')} trailing={<Icon name="open" color={C.muted} />} />
        <Divider />

        <View style={{ height: 24 }} />
        <SectionHead title="Detection" />
        <Divider />
        <Row icon="sensitivity" title="Sensitivity" onPress={() => settings.set({ sensitivity: cycle(['standard', 'high', 'low'] as const, st.sensitivity) })} trailing={value(sens)} />
        <Divider />
        <Row icon="views" title="Views per scan" onPress={() => settings.set({ views: cycle([5, 3, 4], st.views) })} trailing={value(String(st.views))} />
        <Divider />
        <Row icon="infrared" title="Infrared camera" onPress={() => settings.set({ irCamera: st.irCamera === 'front' ? 'back' : 'front' })} trailing={value(st.irCamera === 'front' ? 'Front' : 'Rear')} />
        <Divider />

        <View style={{ height: 24 }} />
        <SectionHead title="On-device AI" />
        <Divider />
        <Row icon="spark" title="AI explanations" subtitle="Plain-language summaries written on this phone" trailing={<Switch label="AI explanations" value={st.aiExplain} onChange={(v) => settings.set({ aiExplain: v })} />} />
        <Divider />
        <Row icon="download" title={m ? `Model · ${m.name}` : 'Model'} subtitle={statusLine} trailing={usable ? action : null} />
        {downloading ? (
          <View style={{ paddingBottom: 12 }}>
            <View style={styles.bar}><View style={[styles.barFill, { width: `${verifying ? 100 : dlPct}%` }]} /></View>
            <Txt v="caption" style={{ marginTop: 8 }}>Keep GlintGuard open while it downloads; it resumes if interrupted.</Txt>
          </View>
        ) : null}
        {usable && m && !m.installed && !downloading && m.partialBytes > 0 ? (
          <TextButton label="Discard partial download" tone="muted" onPress={() => remove(m, true)} style={{ marginLeft: -12 }} />
        ) : null}
        <Divider />
        {usable && m && status ? (
          <>
            <Row
              icon="sensitivity"
              title="Model size"
              subtitle={[m.recommended ? 'Recommended for this phone' : null, m.installed ? 'On this phone' : null].filter(Boolean).join(' · ') || undefined}
              onPress={downloading || status.models.length < 2 ? undefined : () => settings.set({ aiModel: cycle(status.models.map((x) => x.id), m.id) })}
              trailing={value(`${sizeName(m)} · ${formatMB(m.bytes)}`)}
            />
            <Divider />
          </>
        ) : null}
        <Txt v="caption" style={{ marginTop: 8 }}>
          Downloaded once from Hugging Face, then it works offline. Your scans and results never leave this phone. The AI only puts the measurements into words; it doesn’t decide what gets flagged.
        </Txt>
        {m ? (
          <TextButton label={`Model licence · ${m.license}`} tone="muted" onPress={() => void Linking.openURL(m.licenseUrl).catch(() => {})} style={{ marginLeft: -12 }} />
        ) : null}

        <View style={{ height: 24 }} />
        <Divider />
        <Row icon="delete" danger title={deleted ? 'All scan data deleted' : 'Delete all scan data'} onPress={() => setAsk({
          title: 'Delete all scan data?',
          body: 'Every scan, photo and report on this phone will be removed. This can’t be undone.',
          action: 'Delete',
          tone: 'danger',
          run: () => {
            // Through the Round 3 store, which would otherwise write back what it still has in memory
            void db.wipe().then(setDeleted);
            store.clear();
          },
        })} />
        <Divider />

        <View style={{ height: 24 }} />
        <View onLayout={(e) => { if (jump.current) list.current?.scrollTo({ y: e.nativeEvent.layout.y, animated: false }); }}>
          <SectionHead title="Developer" />
        </View>
        <Divider />
        <Row title="Round 3 app" subtitle={st.round3 ? 'On. Switch off to open the Round 2 app' : 'Off. Switch on to open the new app'} trailing={<Switch label="Round 3 app" value={st.round3} onChange={openApp} />} />
        <Divider />
        <Row
          title="Replay a saved scan"
          subtitle={replay ?? 'Re-analyse a scan saved on this phone'}
          onPress={async () => {
            const ids = Glint.listSavedScans();
            if (!ids.length) { setReplay('No saved scans on this phone'); return; }
            const id = ids[replayIdx % ids.length];
            setReplayIdx(replayIdx + 1);
            setReplay(`Analysing ${id}…`);
            try {
              const result = await Glint.analyzeSavedScan(id, { sensitivity: st.sensitivity });
              store.setCurrent({ scanId: result.scanId, name: `Replay ${id.slice(-6)}`, at: Date.now(), result });
              setReplay(`${id} (tap again for the next one)`);
              router.push('/result');
            } catch (e) {
              setReplay(`Failed: ${String(e).slice(0, 80)}`);
            }
          }}
          trailing={<Icon name="rescan" color={C.muted} />}
        />
        <Divider />
        <Row
          title="Kept room sweeps" subtitle="Make the picture and the distances of one again"
          onPress={() => router.push('/r3/sweeps')} trailing={<Icon name="open" color={C.muted} />}
        />
        <Divider />
        <Row
          title="Two-light test (experimental)" subtitle="Never tried on a real camera. On: it is offered in Dark and on a find"
          trailing={<Switch label="Two-light test" value={st.twoLight} onChange={(v) => settings.set({ twoLight: v })} />}
        />
        <Divider />
        <Row
          title="Sharp room pictures" subtitle="Off: rooms are scanned and shown the old way. Open the room again after a change"
          trailing={<Switch label="Sharp room pictures" value={sharp !== 'off'} onChange={(v) => setSharp(setPref(SHARP, v ? 'on' : 'off'))} />}
        />
        <Divider />
        <Row
          title="Room scan cache (experimental)" subtitle="Analyses each view once. Off unless Pipeline parity finds every number equal"
          trailing={<Switch label="Room scan cache" value={cache === 'on'} onChange={(v) => setCache(setPref(CACHE, v ? 'on' : 'off'))} />}
        />
        <Divider />
        <Row
          title="Floor lap"
          subtitle={`After a whole first turn it asks you to tilt the phone down and turn once more. The real floor comes a while after the scan, if you keep the app open and its pictures fit together. If they don’t, the floor stays plain. It needs “Sharp room pictures”, the 3D room and a phone that isn’t hot. Off: every room has the plain floor. Open the room again after a change.${
            floor !== 'on' ? '' : st.saveScans ? ' The 5 newest whole ones are kept, with their scans up to about 1.8 GB.' : ' To keep it, switch on “Save scans on this phone”.'}`}
          trailing={<Switch label="Floor lap" value={floor === 'on'} onChange={(v) => setFloor(setPref(FLOOR_LAP, v ? 'on' : 'off'))} />}
        />
        <Divider />
        <Row
          title="Inside view from the photos" subtitle="From inside you see only what the camera saw. With a floor lap you can look down to your feet. Off: the photos lie on the shape of the room, as before. Open the room again after a change"
          trailing={<Switch label="Inside view from the photos" value={sphere !== 'off'} onChange={(v) => setSphere(setPref(SPHERE, v ? 'on' : 'off'))} />}
        />
        <Divider />
        {[['Round 3 parts', '/r3-parts'], ['Camera probe', '/probe'], ['Torch sync test', '/sync'], ['Pipeline parity', '/parity']].map(([t, href]) => (
          <View key={href}>
            <Row title={t} onPress={() => router.push(href as any)} trailing={<Icon name="open" color={C.muted} />} />
            <Divider />
          </View>
        ))}
        {usable && m?.gpu ? (
          <>
            <Row
              title="Try GPU for AI (experimental)"
              subtitle="Developer only. Falls back to the CPU, and the screen can freeze for about 2 s while the GPU starts."
              trailing={<Switch label="Try GPU for AI" value={st.aiGpu} onChange={(v) => settings.set({ aiGpu: v })} />}
            />
            <Divider />
          </>
        ) : null}
        <Row
          title="AI self-test"
          subtitle={selfTest ?? 'Checks the text rules, then runs the on-device model once'}
          onPress={() => void runSelfTest()}
          trailing={<Icon name="spark" color={C.muted} />}
        />
        <Divider />
        {/* Not behind __DEV__: the APK under test is a release build; native allows plain http only for 127.0.0.1. */}
        {usable && m ? (
          <>
            <Row
              title="Download model from laptop"
              subtitle={m.installed ? `${m.name} is already on this phone` : `adb reverse tcp:${DEV_SIDELOAD_PORT} tcp:${DEV_SIDELOAD_PORT}, then serve ${m.file}`}
              onPress={m.installed || downloading ? undefined : () => void download(m.id, `http://127.0.0.1:${DEV_SIDELOAD_PORT}/${m.file}`)}
              trailing={<Icon name="download" color={C.muted} />}
            />
            <Divider />
          </>
        ) : null}
        <Txt v="mono" style={{ marginTop: 24, textAlign: 'center' }}>GlintGuard {Constants.expoConfig?.version ?? '1.0'}</Txt>
      </ScrollView>

      {ask ? (
        <View style={StyleSheet.absoluteFill}>
          <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: C.scrim }]} onPress={() => setAsk(null)} />
          <View style={styles.dialog} accessibilityRole="alert" accessibilityViewIsModal>
            <Txt v="heading">{ask.title}</Txt>
            <Txt v="body" style={{ color: C.muted, marginTop: 8 }}>{ask.body}</Txt>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 16 }}>
              <TextButton label={ask.no ?? 'Cancel'} tone="muted" onPress={() => setAsk(null)} />
              <TextButton
                label={ask.action}
                tone={ask.tone}
                onPress={() => {
                  const run = ask.run;
                  setAsk(null);
                  run();
                }}
              />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  dialog: { position: 'absolute', left: 20, right: 20, top: '35%', backgroundColor: C.raised, borderRadius: 24, padding: 24 },
  bar: { height: 2, backgroundColor: C.rule, marginTop: 10, borderRadius: 1 },
  barFill: { height: 2, backgroundColor: C.focus, borderRadius: 1 },
});
