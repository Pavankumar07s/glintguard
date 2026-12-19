import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { GlintCameraView, type DarkEvent, type GlintCameraViewRef } from '@glint';
import {
  DT, REASONS, abort, analyze, darkThr, darkWindows, guardsFor, liveSites, startRun, step, windowLog,
  type Action, type EndReason, type Phase, type Run, type StepInput, type Verdict,
} from '@/lib/darkTrigger';
import { feedback } from '@/lib/feedback';
import { settings, useSettings } from '@/lib/settings';
import { store } from '@/lib/store';
import { useCameraPermission } from '@/lib/useCameraPermission';
import { CameraStage } from '@/ui/CameraStage';
import { IconButton, PrimaryButton, ProgressDots, Tabs, Tag, TextButton, TopBar, Txt } from '@/ui/controls';
import { C, T } from '@/ui/theme';

type Ui =
  | { kind: 'intro' }
  | { kind: 'run'; phase: Phase }
  | { kind: 'result'; v: Verdict; mode: 'torch' | 'screen' }
  | { kind: 'stopped'; line: string };

const DOT: Partial<Record<Phase, number>> = { D1: 0, S1: 1, D2: 2, S2: 3, D3: 4 };
const log = (kind: string, o: object) => { try { Glint.darkLog(`${kind} ${JSON.stringify(o)}`); } catch {} };

/**
 * Lights-off test (docs/DARK_TRIGGER.md): the phone rests aimed at a spot, the user turns the room lights off, and our
 * light (rear torch, or a white screen with the front camera) goes on and off twice. A night-vision camera's infrared
 * follows that schedule; remotes and lamps don't. The schedule and the verdict are pure (src/lib/darkTrigger); this
 * screen only wires native events into them and runs their actions.
 */
export default function DarkTrigger() {
  const granted = useCameraPermission();
  const insets = useSafeAreaInsets();
  const st = useSettings();
  const cam = useRef<GlintCameraViewRef>(null);
  const [focused, setFocused] = useState(true);
  const [ui, setUi] = useState<Ui>({ kind: 'intro' });
  const [rings, setRings] = useState<{ x: number; y: number }[]>([]);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const run = useRef<Run | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopMsg = useRef<string | null>(null);
  const asked = useRef<{ k: number; on: boolean; t: number } | null>(null);
  const mode: 'torch' | 'screen' = st.irCamera === 'back' ? 'torch' : 'screen';
  const running = ui.kind === 'run';

  /** Stop the native side. Every exit goes here; it is safe to call twice. */
  const cleanup = useCallback((m: 'torch' | 'screen') => {
    if (timer.current) { clearInterval(timer.current); timer.current = null; }
    cam.current?.darkStop().catch(() => {});
    if (m === 'torch') { try { Glint.darkWindow(null, false); } catch {} }
    setRings([]);
  }, []);

  const finished = useCallback((r: Run, reason: EndReason) => {
    const m = r.trace.mode;
    cleanup(m);
    if (reason === 'done') {
      const v = analyze(r.trace);
      const wins = darkWindows(r.trace);
      const wl = windowLog(r.trace, wins);
      log('verdict', {
        band: v.band, reason: v.reason, followed: v.transitions.filter((t) => t.result === 'followed').length,
        contradicted: v.contradicted, echoes: v.echoes, delays: v.delaysMs, spread: v.delaySpreadMs, stimRise: v.stimRise, weak: v.weakLight,
        site: v.site && { x: v.site.x, y: v.site.y, hits: v.site.hits, wins: v.site.wins.map((w, i) => w && { n: `D${i + 1}`, st: w.state, on: w.onsetMs, endOn: w.endOn, frac: +w.frac.toFixed(2) }) },
        wins: wins.map((w, i) => ({ n: w.name, t0: Math.round(w.t0), t1: Math.round(w.t1), valid: w.valid, why: w.why, exFrac: wl[i].exFrac })),
        params: DT, seed: r.seed, mode: m, exposure: r.trace.exposure,
      });
      store.setLight(v); // the report's Lights-off row (DARK_TRIGGER §9 step 9)
      setUi({ kind: 'result', v, mode: m });
      feedback.say(`Test done. You can turn the lights on. ${v.title}`);
      return;
    }
    if (reason === 'blur' || reason === 'background') feedback.stop();
    log('end', { reason, phase: r.phase, message: stopMsg.current });
    const line = reason === 'no_dark' ? REASONS.no_dark : reason === 'error' ? stopMsg.current ?? 'Camera not ready' : '';
    setUi({ kind: 'stopped', line });
  }, [cleanup]);

  /** Run the schedule's actions in order (the last two are always our light off, then finish). */
  const exec = useCallback((r: Run, actions: Action[], before: Phase) => {
    for (const a of actions) {
      if (a.a === 'say') feedback.say(a.text);
      else if (a.a === 'haptic') feedback[a.kind]();
      else if (a.a === 'stim') {
        asked.current = { k: a.k, on: a.on, t: Glint.clockMs() };
        const c = cam.current;
        (r.trace.mode === 'torch' ? c?.darkStimulus(a.on) : c?.darkScreen(a.on))?.catch(() => {});
      } else if (a.a === 'finish') { finished(r, a.reason); return; }
    }
    if (r.phase !== before) {
      log('phase', { p: r.phase, t: Math.round(r.phaseAt), jitter: r.phase[0] === 'S' ? r.jitter[r.phase === 'S1' ? 0 : 1] : undefined, seed: r.seed });
      setUi({ kind: 'run', phase: r.phase });
    }
  }, [finished]);

  const feed = useCallback((i: Omit<StepInput, 'now'>) => {
    const r = run.current;
    if (!r || r.phase === 'done' || r.phase === 'stopped') return;
    const before = r.phase;
    const { actions } = step(r, { now: Glint.clockMs(), ...i });
    exec(r, actions, before);
  }, [exec]);

  const stopRun = useCallback((reason: 'user' | 'blur' | 'background' | 'error') => {
    const r = run.current;
    if (!r) return;
    const before = r.phase;
    exec(r, abort(r, reason, Glint.clockMs()).actions, before); // nothing once done or stopped (per review 12)
  }, [exec]);

  const onDark = useCallback((e: { nativeEvent: DarkEvent }) => {
    const ev = e.nativeEvent;
    const r = run.current;
    if (!r) return;
    switch (ev.kind) {
      case 'ready':
        feed({ ready: { t: ev.t, exposure: ev.exposure, perFrame: ev.perFrame, exposureNs: ev.exposureNs, iso: ev.iso } });
        break;
      case 'samples': {
        feed({ samples: ev.s });
        // live ring: torch mode, dark windows only, outside the guards (per review 15)
        if (r.trace.mode !== 'torch') break;
        const dark = (r.phase === 'D1' || r.phase === 'D2' || r.phase === 'D3') && !r.pendingStim && r.winChange !== null;
        let next: { x: number; y: number }[] = [];
        if (dark) {
          const last = r.phase === 'D1' ? undefined : [...r.trace.events].reverse().find((x) => x.kind === 'stim');
          next = liveSites(r.trace.samples.slice(-30), r.winChange! + guardsFor(last).after);
        }
        setRings((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        break;
      }
      case 'lux':
        feed({ lux: ev.s });
        break;
      case 'torch':
      case 'screen': {
        const a = asked.current;
        log('stim', { k: a?.k, on: ev.on, asked: a && Math.round(a.t), ack: Math.round(ev.t), lagMs: a ? Math.round(ev.t - a.t) : null, src: ev.kind, flashState: ev.kind === 'torch' ? ev.flashState : undefined });
        feed({ ack: { on: ev.on, t: ev.t } });
        break;
      }
      case 'stopped':
        stopMsg.current = ev.message ?? null;
        feed({ stopped: { reason: ev.reason, message: ev.message } });
        break;
    }
  }, [feed]);

  const start = async () => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    stopMsg.current = null;
    const r = startRun({ mode, exposure: 'manual', perFrame: true, seed, now: Glint.clockMs() });
    run.current = r;
    setUi({ kind: 'run', phase: 'arming' });
    log('phase', { p: 'arming', t: Math.round(r.startedAt), seed, mode });
    // torch mode: a dim screen barely lights the room; screen mode's window belongs to the native ScreenLight
    if (mode === 'torch') { try { Glint.darkWindow(0.1, true); } catch {} }
    timer.current = setInterval(() => feed({}), 100);
    try {
      await cam.current?.darkStart({ stimulus: mode, exposureNs: DT.EXPOSURE_NS, iso: DT.ISO, afLock: true });
    } catch (e) {
      stopMsg.current = String(e).includes('E_NOT_READY') ? 'Camera is still starting. Try again.' : String(e);
      feed({ stopped: { reason: 'error', message: stopMsg.current } });
    }
  };

  // lightsOff log line, once per run
  const loggedLo = useRef<Run | null>(null);
  useEffect(() => {
    const r = run.current;
    if (!r || loggedLo.current === r || ui.kind !== 'run' || ui.phase !== 'D1') return;
    loggedLo.current = r;
    const lo = r.trace.events.find((x) => x.kind === 'lightsOff');
    if (lo && r.base) log('lightsOff', { t: Math.round(lo.t), src: lo.source, meanOn: Math.round(r.base.meanOn), thr: Math.round(darkThr(r.base.meanOn)), luxOn: r.base.luxOn });
  }, [ui]);

  // blur (incl. pushing /guide from the result, where abort does nothing) and background both stop a run
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => { stopRun('blur'); setFocused(false); };
  }, [stopRun]));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s === 'background') stopRun('background'); });
    return () => { sub.remove(); if (timer.current) clearInterval(timer.current); };
  }, [stopRun]);
  // system Back during a run stops it first (in screen mode it is the only way out: nothing is drawn on the panel)
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!running) return false;
      stopRun('user');
      return true;
    });
    return () => sub.remove();
  }, [running, stopRun]);

  const r = run.current;
  const alreadyDark = !!r?.trace.events.find((x) => x.kind === 'baseline' && x.alreadyDark);
  const phase = ui.kind === 'run' ? ui.phase : null;
  const lit = phase === 'S1' || phase === 'S2';
  const site = ui.kind === 'result' ? ui.v.site : null;
  const place = (p: { x: number; y: number }) => ({ x: p.x * stage.w, y: p.y * stage.h });

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <TopBar
        left={<IconButton icon="back" label="Back to Infrared" onPress={() => { if (running) stopRun('user'); router.back(); }} />}
        title="Lights-off test"
        right={<Tag text={mode === 'torch' ? 'REAR CAMERA' : 'FRONT CAMERA'} style={{ marginRight: 12 }} />}
      />
      <CameraStage>
        {granted ? (
          <GlintCameraView
            ref={cam}
            style={StyleSheet.absoluteFill}
            active={focused}
            facing={mode === 'torch' ? 'back' : 'front'}
            previewTorch={false}
            irDetect={false}
            onDarkTrigger={onDark}
            onCameraError={(e) => { stopMsg.current = e.nativeEvent.message; }}
          />
        ) : null}
        <View pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={(e) => setStage({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
          {stage.w ? rings.map((p, i) => { const q = place(p); return <View key={i} style={[styles.ring, { left: q.x - 22, top: q.y - 22 }]} />; }) : null}
          {stage.w && site ? (() => { const q = place(site); return <View style={[styles.ring, { left: q.x - 22, top: q.y - 22 }]} />; })() : null}
          {mode === 'torch' && phase && DOT[phase] !== undefined ? (
            <Tag text={lit ? 'OUR LIGHT ON' : 'DARK'} style={{ position: 'absolute', left: 20, top: 12 }} />
          ) : null}
        </View>
      </CameraStage>

      {ui.kind === 'intro' ? (
        <Intro mode={mode} voice={st.voice} bottom={insets.bottom} onStart={start} disabled={!granted} />
      ) : ui.kind === 'run' ? (
        <View style={styles.rail}>
          {DOT[ui.phase] !== undefined ? <ProgressDots total={5} saved={DOT[ui.phase]!} /> : null}
          <Txt v="bodyStrong" style={{ textAlign: 'center', marginTop: 8 }}>
            {ui.phase === 'arming' ? 'Getting ready. Hold still.'
              : ui.phase === 'waitDark' ? 'Turn the room lights off now.'
              : ui.phase === 'D1' ? 'Lights off seen. Keep away from the phone.'
              : lit ? 'Our light is on.' : 'Our light is off.'}
          </Txt>
          {ui.phase === 'waitDark' ? (
            <Txt v="caption" style={styles.center}>
              {mode === 'torch' ? 'Waiting for the room to go dark… The picture is very bright until then.' : 'Waiting for the room to go dark…'}
            </Txt>
          ) : null}
          {alreadyDark && DOT[ui.phase] !== undefined ? (
            <Txt v="caption" style={styles.center}>The room is already dark. Starting with our light. For the full test, start with the lights on.</Txt>
          ) : null}
          {mode === 'torch' && rings.length && !lit ? <Txt v="caption" style={[styles.center, { color: C.danger }]}>Infrared seen</Txt> : null}
        </View>
      ) : ui.kind === 'result' ? (
        <Result v={ui.v} bottom={insets.bottom} onAgain={() => setUi({ kind: 'intro' })} />
      ) : (
        <View style={[styles.rail, { paddingBottom: insets.bottom + 20 }]}>
          <Txt v="heading" style={{ textAlign: 'center' }}>Test stopped.</Txt>
          {ui.line ? <Txt v="body" style={[styles.center, { color: C.muted }]}>{ui.line}</Txt> : null}
          <PrimaryButton label="Run again" onPress={() => setUi({ kind: 'intro' })} style={{ alignSelf: 'stretch', marginTop: 20 }} />
        </View>
      )}
    </View>
  );
}

function Intro({ mode, voice, bottom, onStart, disabled }: {
  mode: 'torch' | 'screen'; voice: boolean; bottom: number; onStart: () => void; disabled: boolean;
}) {
  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12 }}>
        <Txt v="heading">Make it show itself</Txt>
        <Txt v="body" style={{ color: C.muted, marginTop: 8 }}>
          Night-vision cameras switch on infrared lights when the room goes dark, and switch them off when light hits them. We switch our light on and off and watch for that.
        </Txt>
        <View style={{ gap: 6, marginTop: 12 }}>
          <Txt v="caption">1. Lean the phone on something so it points at the spot. Start with the room lights on.</Txt>
          <Txt v="caption">2. Tap Start, then turn the room lights off and stay out of the way.</Txt>
          <Txt v="caption">3. Wait about a minute. We'll say when it's done.</Txt>
          {!voice ? <Txt v="caption" style={{ color: C.focus }}>Voice is off: come back after about a minute.</Txt> : null}
        </View>
        <View style={{ marginTop: 8 }}>
          <Tabs
            gap={20}
            value={mode === 'torch' ? 'back' : 'front'}
            onChange={(k) => settings.set({ irCamera: k as 'back' | 'front' })}
            items={[{ key: 'back', label: 'Torch' }, { key: 'front', label: 'Screen' }]}
          />
          <Txt v="caption">
            {mode === 'torch'
              ? 'Rear camera and torch. Put the phone about 1 m from the spot.'
              : 'Front camera and a white screen. Put the screen 30 to 50 cm from the spot, facing it.'}
          </Txt>
        </View>
      </ScrollView>
      <View style={{ paddingHorizontal: 20, paddingBottom: bottom + 16, paddingTop: 8 }}>
        <PrimaryButton label="Start" onPress={onStart} disabled={disabled} />
      </View>
    </View>
  );
}

function Result({ v, bottom, onAgain }: { v: Verdict; bottom: number; onAgain: () => void }) {
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: bottom + 24 }}>
      <Tag text={v.tag} />
      <Txt v="heading" style={{ marginTop: 10 }}>{v.title}</Txt>
      <Txt v="body" style={{ color: C.muted, marginTop: 8 }}>{v.body}</Txt>
      {v.facts.length ? (
        <View style={styles.facts}>
          {v.facts.map((f) => <Fact key={f.k} k={f.k} v={f.v} />)}
        </View>
      ) : null}
      {v.facts.some((f) => f.k === 'OUR LIGHT ON THE SCENE') ? (
        <Txt v="caption" style={{ marginBottom: 8 }}>Our light on the scene: the median brightness this phone saw, dark vs lit. It is not the light at the camera’s own sensor.</Txt>
      ) : null}
      <Txt v="caption">{v.caption}</Txt>
      <PrimaryButton label="Run again" onPress={onAgain} style={{ marginTop: 20 }} />
      <TextButton label="What to do if it looks like a camera" icon="privacy" tone="focus" onPress={() => router.push('/guide')} style={{ marginLeft: -12, marginTop: 8 }} />
      <TextButton label="Back to Infrared" onPress={() => router.back()} style={{ marginLeft: -12 }} />
    </ScrollView>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <View style={{ width: '50%', paddingVertical: 6, paddingRight: 8 }}>
      <Text style={T.label}>{k}</Text>
      <Text style={[T.mono, { color: C.ink }]}>{v}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.base },
  rail: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 6, paddingHorizontal: 20 },
  center: { textAlign: 'center', paddingHorizontal: 4 },
  ring: { position: 'absolute', width: 44, height: 44, borderRadius: 22, borderWidth: 3, borderColor: C.danger },
  facts: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 16, marginBottom: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: C.rule, paddingVertical: 8 },
});
