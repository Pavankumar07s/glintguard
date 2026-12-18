import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import Glint from '@glint';
import { DevCard, DevScreen, DEV, KV, LogLine } from '@/ui/Dev';
import { SectionHead } from '@/ui/controls';
import { C, T } from '@/ui/theme';

type Item = { id: string; ms?: number; aligned?: number; flagged: string[]; spots?: number; error?: string };

/**
 * Dev: runs the Kotlin pipeline on the synthetic scans pushed by tools/export_synth.py and logs
 * GLINT_PARITY lines, which tools/ compares with the Python reference on the same scans.
 */
export default function Parity() {
  const [items, setItems] = useState<Item[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [done, setDone] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    (async () => {
      const root = Glint.scansDir().replace(/\/scans$/, '/synth');
      const ids = Glint.listSynth();
      setTotal(ids.length);
      for (const id of ids) {
        if (!alive.current) return;
        try {
          const r = await Glint.analyzeFolder(`${root}/${id}`);
          const flagged = r.spots.filter((s) => s.band === 'look_closer').map((s) => `(${s.x},${s.y}) ${s.score}`);
          console.log('GLINT_PARITY ' + JSON.stringify({ id, ms: r.analysisMs, aligned: r.alignedViews, spots: r.spots.map((s) => ({ x: s.x, y: s.y, score: s.score, band: s.band, dropped: s.dropped })) }));
          if (alive.current) setItems((l) => [...l, { id, ms: r.analysisMs, aligned: r.alignedViews, flagged, spots: r.spots.length }]);
        } catch (e) {
          console.log('GLINT_PARITY ' + JSON.stringify({ id, error: String(e) }));
          if (alive.current) setItems((l) => [...l, { id, flagged: [], error: String(e) }]);
        }
      }
      console.log('GLINT_PARITY_DONE');
      if (alive.current) setDone(true);
    })();
    return () => { alive.current = false; };
  }, []);

  const ok = items.filter((i) => !i.error);
  const avgMs = ok.length ? Math.round(ok.reduce((a, i) => a + (i.ms ?? 0), 0) / ok.length) : 0;
  const maxMs = ok.length ? Math.max(...ok.map((i) => i.ms ?? 0)) : 0;
  const log = () => items.map((i) => (i.error ? `${i.id}: ERROR ${i.error}` : `${i.id}: ${i.ms} ms, aligned ${i.aligned}, flagged ${i.flagged.join(' ') || 'none'}`)).join('\n');

  return (
    <DevScreen title="Pipeline parity" tag="DEV" log={items.length ? log : undefined}>
      <DevCard title={done ? 'Finished' : 'Running the Kotlin pipeline…'}>
        <KV k="Scans" v={total === null ? '…' : `${items.length} / ${total}`} />
        <KV k="Errors" v={String(items.length - ok.length)} />
        <KV k="Analysis time" v={ok.length ? `avg ${avgMs} ms · max ${maxMs} ms` : '—'} />
        {!done ? <ActivityIndicator color={C.muted} style={{ alignSelf: 'flex-start', marginTop: 8 }} /> : null}
      </DevCard>
      {total === 0 ? (
        <Text style={T.caption}>No synthetic scans on this phone. Push them with tools/export_synth.py first.</Text>
      ) : null}
      {items.length ? <SectionHead title="Per scan" count={items.length} /> : null}
      {items.map((i) => (
        <View key={i.id} style={{ paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.rule }}>
          <Text style={[T.mono, { color: C.ink }]}>{i.id}</Text>
          {i.error ? (
            <LogLine text={i.error} level="bad" />
          ) : (
            <>
              <LogLine text={`${i.ms} ms · aligned ${i.aligned} · ${i.spots} spots`} level={(i.ms ?? 0) > 1000 ? 'warn' : 'info'} />
              <LogLine text={i.flagged.length ? `look closer ${i.flagged.join('  ')}` : 'look closer: none'} level={i.flagged.length ? 'ok' : 'info'} />
            </>
          )}
        </View>
      ))}
      {done ? <Text style={[T.caption, { color: DEV.unknown }]}>Compare with Python: tools/ reads the GLINT_PARITY lines from logcat.</Text> : null}
    </DevScreen>
  );
}
