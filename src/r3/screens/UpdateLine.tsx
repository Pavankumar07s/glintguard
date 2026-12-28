import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { COMMON } from '../data/copy';
import { UPDATES } from '../data/copySettings';
import { Icon, Press, Txt } from '../parts';
import { useInFront } from '../shell/useInFront';
import { K, R, S, Z } from '../tokens';
import { updater, useUpdates } from '../update';

/** One quiet line at the top of the places: a new version is ready, or, once, what is new after an update. Never over a room or a scan. */
export function UpdateLine({ onOpen }: { onOpen: () => void }) {
  const { news, line, offer } = useUpdates();
  const inFront = useInFront();
  useEffect(() => {
    if (news && inFront) updater.newsShown();
  }, [news, inFront]);

  if (!news && !(line && offer)) return null;
  const title = news ? UPDATES.done(news.versionName) : UPDATES.line(offer?.versionName ?? '');
  const words = (
    <View style={styles.words}>
      <Txt t="settingsRow">{title}</Txt>
      {news?.notes.map((n, i) => <Txt key={i} t="rowText" color={K.text2}>{n}</Txt>)}
    </View>
  );
  return (
    <View style={styles.line}>
      {news ? <View accessible style={styles.open}>{words}</View> : (
        <Press label={title} inList small={1} sound="tick" onPress={onOpen} style={styles.open}>
          {words}
          <Icon name="chevron" size={18} stroke={2.4} color={K.text2} />
        </Press>
      )}
      <Press label={news ? COMMON.close : UPDATES.putAway} sound="tick" onPress={news ? updater.newsClosed : updater.putAway} style={styles.away}>
        <Icon name="close" size={16} stroke={2.4} color={K.text2} />
      </Press>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'flex-start', marginHorizontal: S.side, marginBottom: 20, borderRadius: R.group, backgroundColor: K.group, overflow: 'hidden' },
  open: { flex: 1, minWidth: 0, minHeight: Z.settingsRow, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: S.groupPad, paddingVertical: 12 },
  words: { flex: 1, minWidth: 0, gap: 4 },
  away: { width: Z.minTouch, height: Z.settingsRow, alignItems: 'center', justifyContent: 'center' },
});
