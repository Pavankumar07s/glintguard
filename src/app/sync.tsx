import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';

import Glint, { GlintCameraView, GlintCameraViewRef, ScanCompleteEvent, TwoLightCompleteEvent } from '@glint';
import { useCameraPermission } from '@/lib/useCameraPermission';
import { Check, DevCard, DevScreen, DEV, KV, LogLine } from '@/ui/Dev';
import { Chips, PrimaryButton } from '@/ui/controls';
import { C, T } from '@/ui/theme';

/** torch frames on / off per pulse */
const RUNS = ['2 / 2', '3 / 3', '4 / 4', '6 / 6'];
/** which timing check this screen runs */
const TESTS = ['Torch sync', 'Two-light capture'];

/**
 * Dev: checks that torch pulses line up with frames on this phone. Each bar is one frame's centre
 * brightness, coloured by the lit / unlit label the app gave it; the two groups must not overlap.
 */
export default function SyncTest() {
  const granted = useCameraPermission();
  const cam = useRef<GlintCameraViewRef>(null);
  const [focused, setFocused] = useState(true);
  const [status, setStatus] = useState('Starting camera…');
  const [hint, setHint] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ScanCompleteEvent | null>(null);
  const [run, setRun] = useState(RUNS[2]);
  const [test, setTest] = useState(TESTS[0]);
  const [tl, setTl] = useState<TwoLightCompleteEvent | null>(null);
  const tlRunning = useRef(false);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  const runLength = parseInt(run, 10);
  const twoLight = test === TESTS[1];

  // Gate A (docs/TWO_LIGHT.md §9): the screen panel covers everything while it runs, so Back is the only way out
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!tlRunning.current) return false;
      cam.current?.cancelTwoLight();
      return true;
    });
    return () => sub.remove();
  }, []);

  /** Gate A: capture + export only (front camera, the full timed sequence); analyse the pulled folder on the laptop. */
  const startTwoLight = () => {
    setTl(null);
    setRunning(true);
    tlRunning.current = true;
    setStatus('Two-light: press start, then turn the screen to the object, 20–40 cm away. Hold still.');
    cam.current?.startTwoLight({ export: true, diagnostic: true }).catch((e: Error) => {
      tlRunning.current = false;
      setRunning(false);
      setStatus('Error: ' + e.message);
    });
  };

  const start = () => {
    setResult(null);
    setRunning(true);
    cam.current?.startScan({ views: 3, stepDeg: 3, runLength, dropFirst: 1, maxSeconds: 10, diagnostic: true, export: true });
  };

  const diag = result?.diagnostics ?? [];
  const lumas = diag.map((d) => d.luma);
  const lo = Math.min(...lumas, 255);
  const hi = Math.max(...lumas, 0);
  const lit = diag.filter((d) => d.lit === true).map((d) => d.luma);
  const unlit = diag.filter((d) => d.lit === false).map((d) => d.luma);
  // clean separation: the darkest lit frame is brighter than the brightest unlit frame
  const separated = lit.length > 0 && unlit.length > 0 ? Math.min(...lit) > Math.max(...unlit) : undefined;
  const gap = separated !== undefined ? Math.min(...lit) - Math.max(...unlit) : 0;

  const log = () => JSON.stringify({ ...result, diagnostics: undefined, frames: diag }, null, 1);

  return (
    <DevScreen title="Torch sync test" tag="DEV" log={result ? log : undefined}>
      <View style={styles.preview}>
        {granted ? (
          <GlintCameraView
            ref={cam}
            style={StyleSheet.absoluteFill}
            active={focused}
            facing={twoLight ? 'front' : 'back'}
            onTwoLightComplete={(e) => {
              tlRunning.current = false;
              setRunning(false);
              const r = e.nativeEvent;
              setTl(r);
              setStatus(r.ok ? 'Two-light: done' : `Two-light stopped: ${r.reason}${r.message ? ' · ' + r.message : ''}`);
              // no data URIs in logs (review 25): drop the images
              const { overview, spots, glows, ...rest } = r;
              Glint.twoLightTrace(JSON.stringify({ gateA: true, ...rest, spots: spots.length, glows: glows.length }));
            }}
            onState={(e) => setStatus(e.nativeEvent.message)}
            onProgress={(e) => setHint(e.nativeEvent.warning ?? e.nativeEvent.hint ?? '')}
            onViewCaptured={(e) => setHint(`View ${e.nativeEvent.count}/${e.nativeEvent.target} captured`)}
            onScanComplete={(e) => {
              setRunning(false);
              setResult(e.nativeEvent);
              setStatus(`Done: ${e.nativeEvent.reason}`);
              const { diagnostics, ...rest } = e.nativeEvent;
              console.log('GLINT_SCAN ' + JSON.stringify(rest));
              console.log('GLINT_DIAG ' + JSON.stringify(diagnostics));
            }}
            onCameraError={(e) => { setRunning(false); setStatus('Error: ' + e.nativeEvent.message); }}
          />
        ) : (
          <Text style={[T.caption, { padding: 16 }]}>{granted === false ? 'Camera permission is needed.' : ''}</Text>
        )}
      </View>
      <Text style={T.bodyStrong}>{status}</Text>
      {hint ? <LogLine text={hint} level="warn" /> : null}

      <Text style={T.label}>TEST</Text>
      <Chips options={TESTS} value={test} onChange={(v) => { if (!running) { setTest(v); setResult(null); setTl(null); } }} />
      {twoLight ? (
        <>
          <PrimaryButton label={running ? 'Running…' : 'Run two-light capture'} onPress={startTwoLight} disabled={running || !granted} busy={running} />
          <Text style={T.caption}>
            Front camera and screen. Lights off, screen facing the object 20–40 cm away, hold still for about 10 seconds.
            Frames are saved to files/twolight for tools/twolight.py --folder. Back stops the run.
          </Text>
        </>
      ) : (
        <>
          <Text style={T.label}>TORCH FRAMES ON / OFF</Text>
          <Chips options={RUNS} value={run} onChange={setRun} />
          <PrimaryButton label={running ? 'Running…' : 'Run torch sync test'} onPress={start} disabled={running || !granted} busy={running} />
          <Text style={T.caption}>Point at a surface about 30 cm away and hold still for 10 seconds.</Text>
        </>
      )}

      {twoLight && tl ? (
        <DevCard title="Two-light capture" meta={tl.testId ? `files/twolight/${tl.testId}` : 'not saved'}>
          <Check label="Run finished" ok={tl.ok} note={tl.ok ? undefined : tl.reason} />
          <Check label="Latency from SYNC" ok={tl.latencySource === 'sync'} note={`${tl.latencyMs.toFixed(0)} ms · ${tl.latencySource}`} />
          <Check label="Linear tone curve echoed" ok={tl.tonemap === 'linear'} note={tl.tonemap} />
          <KV k="Cycles valid / closed" v={`${tl.validCycles} / ${tl.cycles}`} />
          <KV k="Frames" v={`${tl.frames}`} />
          <KV k="Exposure" v={`${tl.exposureMode} · ${(tl.exposureNs / 1e6).toFixed(1)} ms · ISO ${tl.iso} · boost ${tl.postRawBoost}`} />
          <KV k="Display" v={`${tl.refreshHz.toFixed(0)} Hz · cam (${tl.geometry.camX.toFixed(0)}, ${tl.geometry.camY.toFixed(0)}) · ${tl.geometry.fromCutout ? 'cutout' : 'no cutout'}`} />
          <KV k="Scene lift / far lift" v={`${tl.sceneLift.toFixed(2)} / ${tl.farLift.toFixed(2)}`} />
          <KV k="Ambient ratio" v={tl.ambientRatio.toFixed(2)} />
          <KV k="Spots / glows (native)" v={`${tl.spots.length} / ${tl.glows.length}`} />
        </DevCard>
      ) : null}

      {!twoLight && result ? (
        <DevCard title="Result" meta={result.exportedTo ? `saved ${result.exportedTo}` : 'not exported'}>
          <Check label="Torch on/off frames separate cleanly" ok={separated} note={separated !== undefined ? `gap ${gap.toFixed(0)} luma` : 'no labels'} />
          <Check label="Torch follows the frame (lag ≤ 1)" ok={result.torchLag <= 1} note={`lag ${result.torchLag}`} />
          <Check label="Manual sensor (exposure locked)" ok={result.manualSensor} />
          <KV k="Exposure" v={`${(result.exposureNs / 1e6).toFixed(1)} ms · ISO ${result.iso}`} />
          <KV k="Views / frames" v={`${result.views} / ${result.frames}`} />
          <View style={styles.bars}>
            {diag.slice(0, 120).map((d) => (
              <View
                key={d.i}
                style={{
                  width: 2,
                  height: 6 + (70 * (d.luma - lo)) / Math.max(1, hi - lo),
                  backgroundColor: d.lit === null ? C.inactive : d.lit ? DEV.warn : C.focus,
                }}
              />
            ))}
          </View>
          <View style={styles.legend}>
            <Text style={[T.mono, { color: DEV.warn }]}>■ lit</Text>
            <Text style={[T.mono, { color: C.focus }]}>■ unlit</Text>
            <Text style={T.mono}>■ dropped</Text>
          </View>
        </DevCard>
      ) : null}
    </DevScreen>
  );
}

const styles = StyleSheet.create({
  preview: { height: 360, borderRadius: 16, overflow: 'hidden', backgroundColor: C.raised },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 1, height: 80, marginTop: 10 },
  legend: { flexDirection: 'row', gap: 16, marginTop: 8 },
});
