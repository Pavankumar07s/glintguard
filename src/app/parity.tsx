import { useEffect, useState } from 'react';
import { ScrollView, Text } from 'react-native';

import Glint from '@glint';

const IDS = [...[0, 1, 2, 3].flatMap((s) => [`synth_s${s}_lens`, `synth_s${s}_nolens`]), 'real1'];

/** Dev: runs the Kotlin pipeline on synthetic scans pushed by tools/ and logs results for comparison. */
export default function Parity() {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    (async () => {
      const root = Glint.scansDir().replace(/\/scans$/, '/synth');
      for (const id of IDS) {
        try {
          const r = await Glint.analyzeFolder(`${root}/${id}`);
          const flagged = r.spots.filter((s) => s.band === 'look_closer').map((s) => `(${s.x},${s.y}) ${s.score}`);
          console.log('GLINT_PARITY ' + JSON.stringify({ id, ms: r.analysisMs, aligned: r.alignedViews, spots: r.spots.map((s) => ({ x: s.x, y: s.y, score: s.score, band: s.band, dropped: s.dropped })) }));
          setLines((l) => [...l, `${id}: ${r.analysisMs} ms, aligned ${r.alignedViews}, flagged ${flagged.join(' ') || 'none'}`]);
        } catch (e) {
          console.log('GLINT_PARITY ' + JSON.stringify({ id, error: String(e) }));
          setLines((l) => [...l, `${id}: ERROR ${String(e)}`]);
        }
      }
      console.log('GLINT_PARITY_DONE');
    })();
  }, []);
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
      {lines.map((l) => (
        <Text key={l}>{l}</Text>
      ))}
    </ScrollView>
  );
}
