import { StyleSheet, View } from 'react-native';

import { explainService } from '@/lib/explain';

import { COMMON } from '../../data/copy';
import { Press, Txt } from '../../parts';
import { K } from '../../tokens';
import type { AiNote } from './about';

/** The quiet line under words the AI on the phone may write: that it did, is busy, or rests, with a way to ask again. */
export function AiLine({ note }: { note: AiNote | null }) {
  if (!note) return null;
  return (
    <View style={styles.line}>
      <Txt t="hint" color={K.text2} style={styles.words}>{note.text}</Txt>
      {note.retry ? (
        <Press label={COMMON.tryAgain} sound="tick" onPress={() => explainService.retry()} style={styles.again}>
          <Txt t="tileLabel" color={K.mint}>{COMMON.tryAgain}</Txt>
        </Press>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12 },
  words: { flexShrink: 1, opacity: 0.85 },
  again: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
});
