import { useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { settings, useSettings } from '@/lib/settings';

import { AI_SETTINGS, ROOM_3D } from '../../data/copySettings';
import { leftOf, useDepthModel } from '../../panels/settings';
import { Chip, Chips, Glass, Txt } from '../../parts';
import { offersDepth } from '../../scan/depth';
import { depthNow } from '../../scan/depthNow';
import { K, S } from '../../tokens';

const O = ROOM_3D.offer;

/**
 * Offers the depth model once, before a scan. It never stands in the way: the shutter works beside it, and a download goes on when
 * the page has gone. After that it is only in Settings.
 */
export function DepthCard({ idle }: { idle: boolean }) {
  const { askedDepth } = useSettings();
  const [why] = useState(depthNow);
  /** Download was pressed here: the card stays, to say how it goes */
  const [open, setOpen] = useState(false);
  if (!idle || !(open || offersDepth({ asked: askedDepth, idle, why }))) return null;
  return <Card onYes={() => { setOpen(true); settings.set({ askedDepth: true }); }} onHide={() => { setOpen(false); settings.set({ askedDepth: true }); }} />;
}

function Card({ onYes, onHide }: { onYes: () => void; onHide: () => void }) {
  const { view, metered, download } = useDepthModel();
  const [asking, setAsking] = useState(false);
  const { height } = useWindowDimensions();
  const { model } = view;
  if (!model) return null;
  const running = view.short === AI_SETTINGS.short.downloading;
  const here = model.installed;
  const start = () => {
    setAsking(false);
    onYes();
    download();
  };
  const [title, text] = here ? [O.here, ''] : running ? [view.line, O.onWay] : asking ? [AI_SETTINGS.metered.title, AI_SETTINGS.metered.text(leftOf(model))]
    : [O.title, view.bad ? view.line : `${O.text(leftOf(model))} ${ROOM_3D.without}`];
  return (
    <Glass look="card" radius={24} style={styles.card}>
      {/* Large words scroll, or the card would go over the pill at the top */}
      <ScrollView style={{ maxHeight: height * 0.26, flexGrow: 0 }} overScrollMode="never">
        <View accessible accessibilityLiveRegion="polite" style={styles.words}>
          <Txt t="rowTitle">{title}</Txt>
          {text ? <Txt t="detail" color={view.bad && !asking && !running ? K.amberText : 'rgba(255,255,255,0.8)'}>{text}</Txt> : null}
        </View>
      </ScrollView>
      <Chips style={styles.chips}>
        {here || running ? null : <Chip camera label={view.bad && !asking ? O.again : O.yes} sound="tap" onPress={() => (!asking && metered() ? setAsking(true) : start())} />}
        <Chip camera label={here || running ? O.hide : O.no} sound="tap" onPress={onHide} />
      </Chips>
    </Glass>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: S.side, marginBottom: 16, padding: 16, gap: 12 },
  words: { gap: 4 },
  chips: { justifyContent: 'flex-start' },
});
