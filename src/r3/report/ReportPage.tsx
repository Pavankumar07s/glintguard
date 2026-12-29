import { Image, StyleSheet, View } from 'react-native';

import { FIND, REPORT } from '../data/copy';
import type { ReportPicture, ReportView } from '../data';
import { usePicture } from '../data';
import { Logo, Spinner, Txt, useTextScale } from '../parts';
import { K } from '../tokens';

const LINE = 'rgba(18,25,22,0.14)';
const PICTURE = '#0B1210';

/** The paper of 070, 073 and 074: the same words, pictures and order as in the PDF (ReportPdf.kt). */
export function ReportPage({ view, waiting }: { view: ReportView; /** its room picture is still being made */ waiting?: boolean }) {
  const [first, ...rest] = view.pictures;
  const pairs = rest.flatMap((_, i) => (i % 2 === 0 ? [rest.slice(i, i + 2)] : []));
  return (
    <View style={styles.paper}>
      <View style={styles.top}>
        <Logo size={26} color={K.ink} />
        {view.date ? <Txt t="hint" color={K.ink2} style={styles.date}>{view.date}</Txt> : null}
      </View>
      <Txt t="cardTitle" color={K.ink} heading style={styles.title}>{view.title}</Txt>
      {view.subtitle ? <Txt t="subtitle" color={K.ink2} style={styles.subtitle}>{view.subtitle}</Txt> : null}
      <Txt t="rowText" color={K.ink} style={styles.about}>{view.note}</Txt>
      {first ? (
        <View style={styles.pictures}>
          <Picture picture={first} large waiting={waiting} />
          {pairs.map((pair) => (
            <View key={pair[0].pictureId} style={styles.pair}>
              {pair.map((p) => <View key={p.pictureId} style={styles.half}><Picture picture={p} /></View>)}
              {pair.length === 1 ? <View style={styles.half} /> : null}
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.rows}>
        {[...view.rows, ...view.checks].map(([label, value], i) => <Line key={`${i}${label}`} label={label} value={value} />)}
      </View>
      {view.footnote ? <Txt t="note" color={K.ink2} style={styles.foot}>{view.footnote}</Txt> : null}
      {view.hashes.length > 0 ? (
        <View style={styles.hashes}>
          <Txt t="note" color={K.ink2} style={styles.small}>{REPORT.fingerprints}</Txt>
          {view.hashes.map((h) => <Txt key={h.pictureId} t="note" color={K.ink2} style={styles.small}>{`${h.label}\n${h.sha256}`}</Txt>)}
        </View>
      ) : null}
    </View>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  const stacked = useTextScale() > 1.3; // 92 dp no longer holds the longest label
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} style={[styles.line, stacked && styles.stacked]}>
      <Txt t="rowText" color={K.ink2} style={[styles.cell, !stacked && styles.label]}>{label}</Txt>
      <Txt t="rowText" color={K.ink} style={[styles.cell, !stacked && styles.value]}>{value}</Txt>
    </View>
  );
}

function Picture({ picture, large, waiting }: { picture: ReportPicture; large?: boolean; waiting?: boolean }) {
  const room = picture.what === 'room';
  const wait = room && waiting === true;
  const stored = usePicture(wait || picture.uri ? null : picture.pictureId);
  const uri = wait ? null : (picture.uri ?? stored.uri);
  const failed = !wait && stored.failed;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={failed ? FIND.photoFailed : picture.caption}>
      <View style={[styles.picture, large ? styles.large : styles.little]}>
        {uri ? <Image source={{ uri }} style={styles.fill} resizeMode={room ? 'contain' : 'cover'} fadeDuration={0} />
          : failed ? <Txt t="note" center color={K.text2} style={styles.failed}>{FIND.photoFailed}</Txt> : <Spinner />}
        {uri && room && picture.mark ? <Mark at={picture.mark} /> : null}
      </View>
      {picture.caption ? <Txt t="note" color={K.ink2} style={styles.caption}>{picture.caption}</Txt> : null}
    </View>
  );
}

/** The small room picture is square and shown whole, so it fills the height of its box. */
function Mark({ at: [x, y] }: { at: [number, number] }) {
  return (
    <View pointerEvents="none" style={styles.square}>
      <View style={[styles.mark, { left: `${x * 100}%`, top: `${y * 100}%` }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  paper: { backgroundColor: K.paper, borderRadius: 6, paddingHorizontal: 22, paddingTop: 24, paddingBottom: 22, maxWidth: 560, width: '100%', alignSelf: 'center' },
  top: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 26 },
  date: { flex: 1, textAlign: 'right' },
  title: { fontSize: 24, lineHeight: 29, letterSpacing: -0.6, marginTop: 16 },
  subtitle: { marginTop: 3 },
  about: { marginTop: 8 },
  pictures: { marginTop: 14, gap: 8 },
  pair: { flexDirection: 'row', gap: 8 },
  half: { flex: 1 },
  picture: { borderRadius: 14, overflow: 'hidden', backgroundColor: PICTURE, alignItems: 'center', justifyContent: 'center' },
  large: { aspectRatio: 301 / 214 },
  little: { aspectRatio: 147 / 96 },
  fill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  failed: { paddingHorizontal: 10 },
  square: { position: 'absolute', top: 0, bottom: 0, aspectRatio: 1, alignSelf: 'center' },
  mark: { position: 'absolute', width: 22, height: 22, marginLeft: -11, marginTop: -11, borderRadius: 11, borderWidth: 2, borderColor: K.paper, backgroundColor: K.orange },
  caption: { fontSize: 12, lineHeight: 16, marginTop: 4 },
  rows: { marginTop: 14 },
  line: { flexDirection: 'row', gap: 12, borderTopWidth: 0.75, borderTopColor: LINE, paddingVertical: 8.5 },
  stacked: { flexDirection: 'column', gap: 1 },
  cell: { lineHeight: 19 },
  label: { width: 92 },
  value: { flex: 1 },
  foot: { marginTop: 12 },
  hashes: { marginTop: 16, gap: 4 },
  small: { fontSize: 11, lineHeight: 15 },
});
