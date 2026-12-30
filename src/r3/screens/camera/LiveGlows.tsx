import { useEffect, useState, useSyncExternalStore } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { Icon } from '../../parts';
import { type DarkScan, type LiveGlow, onStage } from '../../scan/dark';
import { useReducedMotion } from '../../springs';
import { K } from '../../tokens';

/**
 * A ring on everything that glows, on the live picture. White while it makes sure (the ring closes with each look that saw
 * it), amber with a "?" once it is steady: a glow is never more than "Not sure". One of many white points
 * keeps a thin plain ring: those are reflections. It has its own store, so ten updates a second redraw the rings and not the page.
 */
export function LiveGlows({ scan, frame, stage }: { scan: DarkScan; frame: { w: number; h: number }; stage: { w: number; h: number } }) {
  const glows = useSyncExternalStore(scan.live.subscribe, scan.live.get);
  if (!stage.w) return null;
  const k = Math.max(stage.w / frame.w, stage.h / frame.h);
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      {glows.map((g) => (
        <GlowRing key={g.id} glow={g} at={onStage(g, frame, stage)} radius={Math.min(46, Math.max(26, g.r * frame.w * k * 1.3))} />
      ))}
    </View>
  );
}

const BOX = 112;

function GlowRing({ glow, at, radius }: { glow: LiveGlow; at: { x: number; y: number }; radius: number }) {
  const still = useReducedMotion();
  const [pos] = useState(() => new Animated.ValueXY(at));
  const [scale] = useState(() => new Animated.Value(radius / 46));
  useEffect(() => {
    // The detector looks about ten times a second: the spring fills the steps between
    if (still) {
      pos.setValue({ x: at.x, y: at.y });
      return scale.setValue(radius / 46);
    }
    Animated.parallel([
      Animated.spring(pos, { toValue: { x: at.x, y: at.y }, stiffness: 700, damping: 50, mass: 1, useNativeDriver: true }),
      Animated.spring(scale, { toValue: radius / 46, stiffness: 160, damping: 24, mass: 1, useNativeDriver: true }),
    ]).start();
  }, [at.x, at.y, radius, still, pos, scale]);
  const sure = glow.sure >= 1;
  const round = 2 * Math.PI * 46;
  return (
    <Animated.View style={[styles.box, { opacity: glow.there ? 1 : 0.45, transform: [{ translateX: pos.x }, { translateY: pos.y }, { scale }] }]}>
      <Svg width={BOX} height={BOX} viewBox="-56 -56 112 112" fill="none">
        <Circle r={46} stroke="rgba(0,0,0,0.45)" strokeWidth={8} />
        <Circle r={46} stroke={sure ? K.amber : 'rgba(255,255,255,0.4)'} strokeWidth={4} />
        {!sure && glow.sure > 0 ? <Circle r={46} stroke="#FFFFFF" strokeWidth={5} strokeLinecap="round" transform="rotate(-90)" strokeDasharray={[round * glow.sure, round]} /> : null}
      </Svg>
      {sure ? <View style={styles.badge}><Icon name="sign-unsure" size={20} color="#2B1C00" /></View> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  box: { position: 'absolute', left: -BOX / 2, top: -BOX / 2, width: BOX, height: BOX },
  badge: { position: 'absolute', right: 6, top: 6, width: 30, height: 30, borderRadius: 15, backgroundColor: K.amber, alignItems: 'center', justifyContent: 'center' },
});
