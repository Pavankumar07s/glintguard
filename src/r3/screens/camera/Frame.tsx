import { type ReactNode } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, Line, LinearGradient, Rect, Stop } from 'react-native-svg';

import { COMMON } from '../../data/copy';
import { MainButton, Press, RoundButton, Txt, useTextScale } from '../../parts';
import { K, S, Z } from '../../tokens';

/** The bottom edge of the design's phone has a 24 dp gesture bar; a three-button bar is taller. */
export const useLow = () => Math.max(0, useSafeAreaInsets().bottom - 24);

/** Dark at the top and the bottom, so words can be read over any picture. */
export function Fades({ strong }: { strong?: boolean }) {
  const { height } = useWindowDimensions();
  const h = Math.min(430, height * 0.55);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Fade id="top" from={0.5} to={0} style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 170 }} />
      <Fade id="bottom" from={0} to={strong ? 0.92 : 0.78} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: h }} />
    </View>
  );
}

function Fade({ id, from, to, style }: { id: string; from: number; to: number; style: object }) {
  return (
    <View style={style}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#000000" stopOpacity={from} />
            <Stop offset="1" stopColor="#000000" stopOpacity={to} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** The camera options (26): the button that opens them, and what the pill then holds. */
export type ModeOptions = { button: ReactNode; open: ReactNode | undefined };

/** Back on the left, the pill in the middle, one button on the right. The pill may cover both when it opens. */
export function CameraTop({ onBack, right, children }: { onBack: (() => void) | null; right?: ReactNode; children: ReactNode }) {
  const top = useSafeAreaInsets().top + 12;
  return (
    <View pointerEvents="box-none" style={[styles.top, { top }]}>
      {onBack ? <View style={styles.back}><RoundButton icon="back" label={COMMON.back} size={44} sound="tick" onPress={onBack} /></View> : null}
      {right ? <View style={styles.right}>{right}</View> : null}
      <View pointerEvents="box-none" style={styles.middle}>{children}</View>
    </View>
  );
}

/**
 * Everything at the bottom, in one column that grows upwards: at 200% text the words push the card up instead of covering
 * the button. `above` ends 50 over the button.
 */
export function CameraBottom({ above, left, button, right, hint }: { above?: ReactNode; left?: ReactNode; button: ReactNode; right?: ReactNode; hint: string }) {
  const low = useLow();
  return (
    <View pointerEvents="box-none" style={[styles.bottom, { bottom: 24 + low }]}>
      {above}
      <View pointerEvents="box-none" style={styles.buttons}>
        <View style={styles.side}>{left}</View>
        {button}
        <View style={[styles.side, styles.sideRight]}>{right}</View>
      </View>
      <View style={styles.hint}>
        {/* The button says the same to TalkBack */}
        <Txt t="hint" center color={K.textOnCamera} importantForAccessibility="no" style={styles.hintText}>{hint}</Txt>
      </View>
    </View>
  );
}

/** Lines at a third and two thirds. */
export function Grid() {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%" stroke="rgba(255,255,255,0.28)" strokeWidth={0.8}>
        {['33.333%', '66.667%'].map((p) => <Line key={`v${p}`} x1={p} y1="0%" x2={p} y2="100%" />)}
        {['33.333%', '66.667%'].map((p) => <Line key={`h${p}`} x1="0%" y1={p} x2="100%" y2={p} />)}
      </Svg>
    </View>
  );
}

/** Words in the middle of the screen with one way on (45). `action` is white, as in the design; `other` is quieter. */
export function Notice({ title, text, action, onAction, other, onOther }: {
  title: string; text?: string; action?: string; onAction?: () => void; other?: string; onOther?: () => void;
}) {
  const large = useTextScale() > 1.35;
  const { height } = useWindowDimensions();
  const [top, low] = [useSafeAreaInsets().top + 104, useLow()];
  const inside = (
    <>
      <Txt t="cardTitle" center heading style={styles.noticeTitle}>{title}</Txt>
      {text ? <Txt t="settingsRow" center color="rgba(255,255,255,0.8)" style={styles.noticeText}>{text}</Txt> : null}
      {action && onAction ? (
        <Press label={action} onPress={onAction} style={styles.white}><Txt t="rowTitle" center color="#15181A">{action}</Txt></Press>
      ) : null}
      {other && onOther ? <MainButton label={other} tone="tile" onPress={onOther} style={styles.other} /> : null}
    </>
  );
  // Large words on a small phone went over the buttons and off the screen: then it scrolls between the pill and the buttons
  if (large) {
    return (
      <ScrollView
        style={[styles.noticeLarge, { top, bottom: Math.min(246 + low, height * 0.4) }]} contentContainerStyle={styles.noticeIn} accessibilityLiveRegion="polite"
        overScrollMode="never"
      >
        {inside}
      </ScrollView>
    );
  }
  return <View pointerEvents="box-none" style={styles.notice} accessibilityLiveRegion="polite">{inside}</View>;
}

const styles = StyleSheet.create({
  top: { position: 'absolute', left: 0, right: 0, minHeight: Z.minTouch },
  middle: { alignItems: 'center' },
  back: { position: 'absolute', left: S.side, top: 0 },
  right: { position: 'absolute', right: S.side, top: 0 },
  bottom: { position: 'absolute', left: 0, right: 0 },
  buttons: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 34 },
  side: { width: Z.cameraButton, height: Z.cameraButton },
  sideRight: { alignItems: 'flex-end' },
  hint: { minHeight: 18, marginTop: 26, paddingHorizontal: S.side },
  hintText: { textShadowColor: 'rgba(0,0,0,0.6)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 },
  notice: { position: 'absolute', left: 44, right: 44, top: '34%', alignItems: 'center' },
  noticeLarge: { position: 'absolute', left: S.side, right: S.side },
  noticeIn: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  noticeTitle: { fontFamily: 'RedHatText-SemiBold', fontSize: 24, lineHeight: 30, letterSpacing: -0.4 },
  noticeText: { marginTop: 8 },
  white: { marginTop: 22, minHeight: 54, borderRadius: 27, paddingHorizontal: 22, paddingVertical: 10, justifyContent: 'center', backgroundColor: '#FFFFFF' },
  other: { marginTop: 10, alignSelf: 'center' },
});
