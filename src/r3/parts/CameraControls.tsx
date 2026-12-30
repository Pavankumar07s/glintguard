import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, StyleSheet, View } from 'react-native';

import { fx } from '../fx';
import { clamp } from '../springMath';
import { useSpring, useSpringTo } from '../springs';
import { K, Z } from '../tokens';
import { Glass } from './Glass';
import { Press } from './Press';
import { Txt } from './Txt';

const MODE_SHADOW = { textShadowColor: 'rgba(0,0,0,0.45)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 };

/** What to look for: Room, Object, Dark, Wi-Fi. Swipe sideways or tap; the chosen one sits in the middle. Full width. */
export function ModeTabs({ modes, value, onChange, disabled }: {
  modes: { key: string; label: string }[]; value: string; onChange: (key: string) => void; disabled?: boolean;
}) {
  const index = Math.max(0, modes.findIndex((m) => m.key === value));
  const at = useSpring(index, 'mo');
  const [width, setWidth] = useState(0);
  const [boxes, setBoxes] = useState<Record<string, { x: number; width: number }>>({});
  const live = useRef({ modes, value, onChange, disabled });
  useEffect(() => {
    live.current = { modes, value, onChange, disabled };
  });
  useEffect(() => {
    if (at.target() !== index) at.to(index);
  }, [at, index]);

  const drag = useRef({ from: 0, near: 0 });
  const [pan] = useState(() => {
    const last = () => live.current.modes.length - 1;
    const end = (vx: number) => {
      const i = Math.round(clamp(at.now().x - (vx * 120) / 82, 0, last()));
      at.to(i, { velocity: (-vx * 1000) / 82 });
      fx('detent');
      const key = live.current.modes[i].key;
      if (key !== live.current.value) live.current.onChange(key);
    };
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) => !live.current.disabled && Math.abs(g.dx) > 7 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderGrant: () => {
        const x = at.stop();
        drag.current = { from: x, near: Math.round(x) };
      },
      onPanResponderMove: (_, g) => {
        const x = clamp(drag.current.from - g.dx / 82, -0.25, last() + 0.25);
        at.jump(x);
        if (Math.round(x) !== drag.current.near) {
          drag.current.near = Math.round(x);
          fx('tick');
        }
      },
      onPanResponderRelease: (_, g) => end(g.vx),
      onPanResponderTerminate: () => end(0),
      onPanResponderTerminationRequest: () => false,
    });
  });

  const measured = modes.length > 1 && modes.every((m) => boxes[m.key]);
  const shift = useMemo(() => {
    if (!measured) return 0;
    return at.value.interpolate({
      inputRange: modes.map((_, i) => i),
      outputRange: modes.map((m) => width / 2 - boxes[m.key].x - boxes[m.key].width / 2),
    });
  }, [at, boxes, measured, modes, width]);

  return (
    <View
      {...pan.panHandlers}
      accessibilityRole="tablist"
      aria-label="What to look for"
      style={styles.modes}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      <Animated.View style={[styles.modeRow, { opacity: measured ? 1 : 0, transform: [{ translateX: shift }] }]}>
        {modes.map((m, i) => (
          <Animated.View
            key={m.key}
            onLayout={(e) => {
              const { x, width: w } = e.nativeEvent.layout;
              setBoxes((b) => (b[m.key]?.x === x && b[m.key]?.width === w ? b : { ...b, [m.key]: { x, width: w } }));
            }}
            style={{ opacity: at.value.interpolate({ inputRange: [i - 2, i - 1, i, i + 1, i + 2], outputRange: [0.35, 0.55, 1, 0.55, 0.35], extrapolate: 'clamp' }) }}
          >
            <Press
              label={m.label}
              role="tab"
              state={{ selected: i === index }}
              sound="detent"
              disabled={disabled}
              onPress={() => {
                if (m.key !== value) onChange(m.key);
              }}
              style={styles.mode}
            >
              <Txt t={i === index ? 'chip' : 'subtitle'} color={i === index ? K.text : K.textOnCamera} style={[styles.modeText, MODE_SHADOW]}>{m.label}</Txt>
            </Press>
          </Animated.View>
        ))}
      </Animated.View>
    </View>
  );
}

/** Zoom steps in a glass bar. `zoom` is the real zoom, so pinching shows "1.7×" on the nearest step. */
export function ZoomSteps({ zoom, steps = [1, 2, 3], onStep }: { zoom: number; steps?: number[]; onStep: (zoom: number) => void }) {
  const off = (s: number) => Math.abs(Math.log2(zoom / s));
  const near = steps.reduce((best, s, i) => (off(s) < off(steps[best]) ? i : best), 0);
  if (steps.length < 2) return null; // nothing to choose
  return (
    <View accessibilityRole="radiogroup" aria-label="Zoom" style={styles.zoom}>
      <Glass look="button" radius={20} style={styles.zoomBar} />
      {steps.map((s, i) => (
        <ZoomStep
          key={s}
          text={i === near ? `${Math.abs(zoom - Math.round(zoom)) < 0.04 ? Math.round(zoom) : zoom.toFixed(1)}×` : String(s)}
          spoken={`Zoom ${s} times`}
          size={i === near ? 28 + 8 * Math.max(0.55, clamp(1 - off(s) * 2.2)) : 28}
          on={i === near}
          onPress={() => onStep(s)}
        />
      ))}
    </View>
  );
}

function ZoomStep({ text, spoken, size, on, onPress }: { text: string; spoken: string; size: number; on: boolean; onPress: () => void }) {
  const s = useSpringTo(size / 36, 'zm');
  return (
    <Press label={spoken} role="radio" state={{ checked: on }} sound="tick" onPress={onPress} style={styles.zoomStep}>
      <Animated.View style={[styles.zoomDisc, { transform: [{ scale: s.value }] }]} />
      <Txt t="tileLabel" color={on ? K.zoom : K.text} maxFontSizeMultiplier={1.4} style={styles.zoomText}>{text}</Txt>
    </Press>
  );
}

/** The next place to stand: why, and Skip. Comes and goes with `shown`. */
export function SpotCard({ title, reason, spot, total, onSkip, shown = true }: {
  title: string; reason: string;
  /** The spot to go to, 1-based, of a known number of them. Left out: nobody knows how many there will be. */
  spot?: number;
  total?: number; onSkip: () => void; shown?: boolean;
}) {
  const s = useSpring(0, 'mvc');
  useEffect(() => {
    s.to(shown ? 1 : 0);
  }, [s, shown]);
  return (
    <Animated.View
      pointerEvents={shown ? 'auto' : 'none'}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={{
        opacity: s.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
        transform: [{ translateY: s.value.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }],
      }}
    >
      <Glass look="card" radius={36} style={styles.spot}>
        <View style={styles.spotWords} accessible accessibilityLabel={`Next${spot && total ? `, spot ${spot} of ${total}` : ''}: ${title}. ${reason}`}>
          <View style={styles.spotTitle}>
            <Txt t="number" style={styles.shrink}>{title}</Txt>
            {spot && total ? <View style={styles.dots}>
              {Array.from({ length: total }, (_, i) => (
                <View
                  key={i}
                  style={[
                    styles.dot,
                    { borderColor: i < spot ? K.green : 'rgba(255,255,255,0.45)', backgroundColor: i < spot - 1 ? K.green : 'transparent' },
                  ]}
                />
              ))}
            </View> : null}
          </View>
          <Txt t="rowText" color="rgba(255,255,255,0.76)">{reason}</Txt>
        </View>
        <Press label={`Skip ${title}`} onPress={onSkip} style={styles.skip}><Txt t="chip">Skip</Txt></Press>
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  modes: { alignSelf: 'stretch', minHeight: Z.minTouch, overflow: 'hidden', justifyContent: 'center' },
  modeRow: { position: 'absolute', left: 0, flexDirection: 'row', gap: 9 },
  mode: { minHeight: Z.minTouch, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  modeText: { letterSpacing: 0 },
  zoom: { alignSelf: 'center', height: Z.minTouch, flexDirection: 'row' },
  zoomBar: { position: 'absolute', left: 0, right: 0, top: 4, bottom: 4 },
  zoomStep: { width: Z.minTouch, height: Z.minTouch, alignItems: 'center', justifyContent: 'center' },
  zoomDisc: { position: 'absolute', left: 6, top: 6, width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(0,0,0,0.34)' },
  zoomText: { letterSpacing: -0.3 },
  spot: { minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 24, paddingRight: 10, paddingVertical: 10 },
  spotWords: { flex: 1, minWidth: 0 },
  spotTitle: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  shrink: { flexShrink: 1 },
  dots: { flexDirection: 'row', gap: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
  skip: { minHeight: Z.minTouch, paddingHorizontal: 18, borderRadius: 24, justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.13)' },
});
