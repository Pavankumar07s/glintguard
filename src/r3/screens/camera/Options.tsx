import { StyleSheet, View } from 'react-native';

import { settings, useSettings } from '@/lib/settings';

import { CAMERA, OPTIONS } from '../../data/copy';
import { Icon, LARGE_OPTIONS, Press, SwitchDisc, Txt, useTextScale } from '../../parts';

const LEVELS = ['low', 'standard', 'high'] as const;
/** From quiet in two steps, back to quiet in one. */
const LOUD = ['never', 'headphones', 'always'] as const;

/**
 * 26, inside the pill. Only what works: there is no torch strength (the scan sets the torch itself, so a slider would do
 * nothing for it), and the torch has its own button below.
 */
export function Options({ onClose }: { onClose: () => void }) {
  const st = useSettings();
  const level = OPTIONS.levels[st.sensitivity];
  const large = useTextScale() > LARGE_OPTIONS;
  // "headphones" is wider than a fifth of a small phone: its button is wider, and with large text there are three in a row. Text
  // here grows to 140% and no further; TalkBack has all of it
  const cell = large ? styles.third : styles.fifth;
  return (
    <View style={styles.all}>
      <View style={styles.top}>
        <Txt t="barTitle" heading style={styles.title}>{CAMERA.options}</Txt>
        <Press label={OPTIONS.close} sound="tick" onPress={onClose} style={styles.close}>
          <View style={styles.disc}><Icon name="close" size={19} stroke={2.2} /></View>
        </Press>
      </View>
      <View style={[styles.row, large && styles.rows]}>
        <View style={[cell, styles.across]}><SwitchDisc icon="voice" label={OPTIONS.voice} on={st.voice} onChange={(voice) => settings.set({ voice })} size={52} /></View>
        <View style={[cell, styles.across]}><SwitchDisc icon="sound" label={OPTIONS.sounds} on={st.sounds} onChange={(sounds) => settings.set({ sounds })} size={52} /></View>
        <Press
          label={`${OPTIONS.finds}, ${OPTIONS.sayFinds[st.sayFinds]}`} sound="detent" style={[cell, !large && styles.wide, styles.closely]}
          onPress={() => settings.set({ sayFinds: LOUD[(LOUD.indexOf(st.sayFinds) + 1) % LOUD.length] })}
        >
          <View style={[styles.level, st.sayFinds === 'always' && styles.levelOn]}><Icon name="layer-glint" size={25} stroke={1.75} color={st.sayFinds === 'always' ? '#0B120F' : '#FFFFFF'} /></View>
          <Txt t="hint" center style={styles.levelText} maxFontSizeMultiplier={large ? 1.4 : 1.05}>{OPTIONS.sayFinds[st.sayFinds]}</Txt>
        </Press>
        <View style={[cell, styles.across]}><SwitchDisc icon="grid" label={OPTIONS.grid} offLabel={OPTIONS.noGrid} on={st.grid} onChange={(grid) => settings.set({ grid })} size={52} /></View>
        <Press
          label={OPTIONS.closely(level)} sound="detent" style={[cell, styles.closely]}
          onPress={() => settings.set({ sensitivity: LEVELS[(LEVELS.indexOf(st.sensitivity) + 1) % LEVELS.length] })}
        >
          <View style={styles.level}><Icon name="eye-sensitivity" size={25} stroke={1.75} /></View>
          <Txt t="hint" center style={styles.levelText} maxFontSizeMultiplier={1.4}>{level}</Txt>
        </Press>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  all: { paddingHorizontal: 4, paddingTop: 10 },
  top: { flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 4, minHeight: 48, marginBottom: 14 },
  title: { flex: 1 },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  disc: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.13)' },
  row: { flexDirection: 'row' },
  rows: { flexWrap: 'wrap', rowGap: 8 },
  fifth: { flex: 1 },
  wide: { flex: 1.35 },
  third: { width: '33.3%' },
  across: { flexDirection: 'row' }, // the disc takes a share of a row
  closely: { alignItems: 'center', gap: 6 },
  level: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.11)' },
  levelOn: { backgroundColor: '#FFFFFF' },
  levelText: { lineHeight: 16 },
});
